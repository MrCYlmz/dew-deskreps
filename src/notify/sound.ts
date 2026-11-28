import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import { CHILD_TIMEOUT_MS, type Config } from '../config.js';
import type { Logger, SoundPlayer } from '../domain/ports.js';
import { describeExit, type RunProgram } from './programs.js';
import type { SoundTool } from './tools.js';

// Same depth from src/notify/ (tsx) and dist/notify/ (built).
const BUNDLED_REMINDER = resolve(
  import.meta.dirname,
  '../../assets/sounds/reminder.oga',
);
const BUNDLED_NAG = resolve(import.meta.dirname, '../../assets/sounds/nag.oga');

// paplay takes the volume in PulseAudio units: 65536 is 100 %.
const PAPLAY_FULL_VOLUME = 65_536;

export type SoundWarning = 'sound_file_unusable';

// The config keys of the configured sound files.
type SoundKey = 'file' | 'nagFile';

export interface ReminderSound extends SoundPlayer {
  warnings(): SoundWarning[];
}

export interface SoundPlayerOptions {
  // Undefined when neither pw-play nor paplay was found (SPEC §5).
  player: SoundTool | undefined;
  run: RunProgram;
  // Read at each play (FR-25).
  config: () => Config;
  logger: Logger;
  // Called when warnings() changes.
  onWarningsChanged: () => void;
}

export function createSoundPlayer({
  player,
  run,
  config,
  logger,
  onWarningsChanged,
}: SoundPlayerOptions): ReminderSound {
  // GH-8 decision: the warning stands while any configured file found
  // unusable has not played since.
  const unusableFiles = new Set<SoundKey>();

  function setFileUnusable(key: SoundKey, unusable: boolean): void {
    const before = unusableFiles.size > 0;
    if (unusable) unusableFiles.add(key);
    else unusableFiles.delete(key);
    if (unusableFiles.size > 0 !== before) onWarningsChanged();
  }

  // SR-12, A45: the configured file is checked at each play; the bundled
  // sound stands in for one that cannot be played.
  async function fileToPlay(
    key: SoundKey,
    configured: string | undefined,
    bundled: string,
  ): Promise<string> {
    if (configured === undefined) return bundled;
    const problem = await problemWith(configured);
    if (problem === undefined) {
      setFileUnusable(key, false);
      return configured;
    }
    logger.warn(
      `sound.${key} cannot be played (${problem}); playing the bundled sound`,
    );
    setFileUnusable(key, true);
    return bundled;
  }

  async function play(key: SoundKey, bundled: string): Promise<void> {
    const { sound } = config();
    if (!sound.enabled || player === undefined) return;
    const args = [
      volumeOption(player, sound.volume),
      await fileToPlay(key, sound[key], bundled),
    ];
    const { exit } = run(player.path, args, { timeoutMs: CHILD_TIMEOUT_MS });
    const ended = await exit;
    // Q5: logged only; no retry with the bundled sound. SIGINT comes only
    // from the daemon's stop, which is no failure.
    const stopped = ended.kind === 'signalled' && ended.signal === 'SIGINT';
    if (!stopped && (ended.kind !== 'exited' || ended.code !== 0)) {
      logger.warn(`${player.name} failed: ${describeExit(ended)}`);
    }
  }

  return {
    playReminder: () => play('file', BUNDLED_REMINDER),

    // SPEC §5: a nag has its own sound; sound.file never stands in for it.
    playNag: () => play('nagFile', BUNDLED_NAG),

    warnings: () => (unusableFiles.size > 0 ? ['sound_file_unusable'] : []),
  };
}

// The path is absolute by the config schema, so it is never read as an
// option and needs no `--`.
function volumeOption({ name }: SoundTool, volume: number): string {
  return name === 'pw-play'
    ? `--volume=${String(volume)}`
    : `--volume=${String(Math.round(volume * PAPLAY_FULL_VOLUME))}`;
}

async function problemWith(path: string): Promise<string | undefined> {
  try {
    if (!(await stat(path)).isFile()) return 'not a regular file';
    await access(path, constants.R_OK);
    return undefined;
  } catch (error) {
    return errorCodeOf(error);
  }
}

function errorCodeOf(error: unknown): string {
  return error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : 'unknown error';
}
