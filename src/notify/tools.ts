import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { CHILD_TIMEOUT_MS, MIN_NOTIFY_SEND_VERSION } from '../config.js';
import type { Logger } from '../domain/ports.js';
import { describeExit, type ProgramExit, type RunProgram } from './programs.js';

export interface SoundTool {
  name: 'pw-play' | 'paplay';
  path: string;
}

export type ToolWarning =
  'notify_send_missing' | 'notify_send_too_old' | 'sound_player_missing';

export interface Tools {
  // Undefined when missing or older than 0.8.
  notifySend: string | undefined;
  soundPlayer: SoundTool | undefined;
  // Undefined when missing; that is logged only, never a state warning (A59).
  xdgOpen: string | undefined;
  warnings: ToolWarning[];
}

export interface ToolLookupOptions {
  // The PATH the daemon was started with.
  path: string | undefined;
  run: RunProgram;
  logger: Logger;
}

const NOTIFY_SEND_HINT =
  'install libnotify-bin (Debian, Ubuntu) or libnotify (Fedora, Arch) for desktop notifications; reminders show in the web UI only';

// SPEC §5, SR-10: looked up once at startup, in the absolute entries of PATH
// only, and run by absolute path from then on.
export async function lookUpTools({
  path,
  run,
  logger,
}: ToolLookupOptions): Promise<Tools> {
  const dirs = (path ?? '').split(':').filter((dir) => isAbsolute(dir));
  const warnings: ToolWarning[] = [];

  let notifySend = await find(dirs, 'notify-send');
  if (notifySend === undefined) {
    warnings.push('notify_send_missing');
    logger.warn(`notify-send was not found in PATH; ${NOTIFY_SEND_HINT}`);
  } else if (!(await usableNotifySend(notifySend, run, logger))) {
    notifySend = undefined;
    warnings.push('notify_send_too_old');
  }

  const soundPlayer = await findSoundPlayer(dirs);
  if (soundPlayer === undefined) {
    warnings.push('sound_player_missing');
    logger.warn(
      'neither pw-play nor paplay was found in PATH; install pipewire-bin or pulseaudio-utils for the reminder sound',
    );
  }

  const xdgOpen = await find(dirs, 'xdg-open');
  if (xdgOpen === undefined) {
    logger.warn(
      'xdg-open was not found in PATH; install xdg-utils so a notification click with no DeskReps tab open opens the browser',
    );
  }

  return { notifySend, soundPlayer, xdgOpen, warnings };
}

// SPEC §5: pw-play when present, else paplay.
async function findSoundPlayer(
  dirs: readonly string[],
): Promise<SoundTool | undefined> {
  for (const name of ['pw-play', 'paplay'] as const) {
    const path = await find(dirs, name);
    if (path !== undefined) return { name, path };
  }
  return undefined;
}

// Like `which`: the first entry holding an executable regular file.
async function find(
  dirs: readonly string[],
  name: string,
): Promise<string | undefined> {
  for (const dir of dirs) {
    const candidate = join(dir, name);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    // Missing, unreadable folder or not executable: not this entry.
    return false;
  }
}

// A version check that fails or prints no version counts as too old.
async function usableNotifySend(
  file: string,
  run: RunProgram,
  logger: Logger,
): Promise<boolean> {
  const exit = await run(file, ['--version'], { timeoutMs: CHILD_TIMEOUT_MS })
    .exit;
  const version = versionOf(exit);
  if (version === undefined) {
    logger.warn(
      `notify-send --version gave no version (${describeExit(exit)}); ${NOTIFY_SEND_HINT}`,
    );
    return false;
  }
  const { major, minor } = MIN_NOTIFY_SEND_VERSION;
  if (
    version.major < major ||
    (version.major === major && version.minor < minor)
  ) {
    logger.warn(
      `notify-send ${String(version.major)}.${String(version.minor)} is older than ${String(major)}.${String(minor)}; ${NOTIFY_SEND_HINT}`,
    );
    return false;
  }
  return true;
}

function versionOf(
  exit: ProgramExit,
): { major: number; minor: number } | undefined {
  if (exit.kind !== 'exited' || exit.code !== 0) return undefined;
  // GLib prints the program as it was started: run by absolute path, that is
  // "/usr/bin/notify-send 0.8.3".
  const match = /^(?:\S*\/)?notify-send (\d+)\.(\d+)(?:\.\d+)*$/.exec(
    exit.stdout.trim(),
  );
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]) };
}
