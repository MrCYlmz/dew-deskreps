import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { DEFAULT_CONFIG, type Config } from '../../src/config.js';
import { createSoundPlayer } from '../../src/notify/sound.js';
import type { SoundTool } from '../../src/notify/tools.js';
import { makeTempDir, removeTempDir } from '../helpers/data-file.js';
import {
  FakePrograms,
  onlyOne,
  type Respond,
} from '../helpers/fake-programs.js';
import { RecordingLogger } from '../helpers/recording-logger.js';

// GH-4 ACs 5, 7 and 8 (SPEC §5, SR-12): the reminder sound through pw-play or
// paplay, run by fake programs.

const BUNDLED_REMINDER = resolve(
  import.meta.dirname,
  '../../assets/sounds/reminder.oga',
);
const CHILD_TIMEOUT_MS = 5_000;

const pwPlay: SoundTool = { name: 'pw-play', path: '/opt/test-bin/pw-play' };
const paplay: SoundTool = { name: 'paplay', path: '/opt/test-bin/paplay' };

// A player that plays to the end at once.
const playsThrough: Respond = () => ({ kind: 'exited', code: 0, stdout: '' });

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await removeTempDir(root);
});

async function folder(): Promise<string> {
  const root = await makeTempDir();
  roots.push(root);
  return root;
}

async function soundFile(name = 'mine.oga'): Promise<string> {
  const path = join(await folder(), name);
  await writeFile(path, 'OggS', { mode: 0o600 });
  return path;
}

function withSound(sound: Partial<Config['sound']>): Config {
  return { ...DEFAULT_CONFIG, sound: { ...DEFAULT_CONFIG.sound, ...sound } };
}

function setUp(
  options: {
    player?: SoundTool | undefined;
    config?: Config;
    respond?: Respond;
  } = {},
) {
  const programs = new FakePrograms(options.respond ?? playsThrough);
  const logger = new RecordingLogger();
  let config = options.config ?? DEFAULT_CONFIG;
  const sound = createSoundPlayer({
    player: 'player' in options ? options.player : pwPlay,
    run: programs.run,
    config: () => config,
    logger,
    onWarningsChanged: () => undefined,
  });
  return {
    programs,
    logger,
    sound,
    setConfig: (next: Config) => {
      config = next;
    },
  };
}

function errorLines(logger: RecordingLogger): string[] {
  return [...logger.messages('warn'), ...logger.messages('error')];
}

describe('playing the reminder sound (AC 7)', () => {
  test('pw-play plays the bundled sound at sound.volume, by its absolute path, with the short-lived timeout', async () => {
    const { programs, sound } = setUp({ config: withSound({ volume: 0.8 }) });

    await sound.playReminder();

    const program = onlyOne(programs.started);
    expect(program.file).toBe(pwPlay.path);
    expect(program.args).toEqual(['--volume=0.8', BUNDLED_REMINDER]);
    expect(program.options.timeoutMs).toBe(CHILD_TIMEOUT_MS);
  });

  test.each([
    [0.25, '--volume=0.25'],
    [1, '--volume=1'],
    [0, '--volume=0'],
  ])('pw-play gets volume %d as %s', async (volume, argument) => {
    const { programs, sound } = setUp({ config: withSound({ volume }) });

    await sound.playReminder();

    expect(onlyOne(programs.started).args[0]).toBe(argument);
  });

  test.each([
    [0.8, '--volume=52429'],
    [0.5, '--volume=32768'],
    [1, '--volume=65536'],
    [0, '--volume=0'],
  ])(
    'paplay gets volume %d as round(v × 65536): %s',
    async (volume, argument) => {
      const { programs, sound } = setUp({
        player: paplay,
        config: withSound({ volume }),
      });

      await sound.playReminder();

      const program = onlyOne(programs.started);
      expect(program.file).toBe(paplay.path);
      expect(program.args).toEqual([argument, BUNDLED_REMINDER]);
    },
  );

  test('with sound.enabled false no sound plays', async () => {
    const { programs, sound } = setUp({
      config: withSound({ enabled: false }),
    });

    await sound.playReminder();

    expect(programs.started).toEqual([]);
  });

  test('without a sound player nothing is started (AC 5)', async () => {
    const { programs, sound } = setUp({ player: undefined });

    await sound.playReminder();

    expect(programs.started).toEqual([]);
  });

  test('the config is read at each play (FR-25)', async () => {
    const { programs, sound, setConfig } = setUp({
      config: withSound({ volume: 0.8 }),
    });
    await sound.playReminder();

    setConfig(withSound({ volume: 0.3 }));
    await sound.playReminder();

    expect(programs.started.map(({ args }) => args[0])).toEqual([
      '--volume=0.8',
      '--volume=0.3',
    ]);
  });
});

describe('a configured sound.file (AC 7, SR-12, A45)', () => {
  test('plays when it is a readable regular file, and nothing is logged', async () => {
    const file = await soundFile();
    const { programs, sound, logger } = setUp({
      config: withSound({ file }),
    });

    await sound.playReminder();

    expect(onlyOne(programs.started).args).toEqual(['--volume=0.8', file]);
    expect(errorLines(logger)).toEqual([]);
  });

  test('a missing file plays the bundled sound and is logged', async () => {
    const file = join(await folder(), 'gone.oga');
    const { programs, sound, logger } = setUp({
      config: withSound({ file }),
    });

    await sound.playReminder();

    expect(onlyOne(programs.started).args).toEqual([
      '--volume=0.8',
      BUNDLED_REMINDER,
    ]);
    expect(errorLines(logger)).not.toEqual([]);
  });

  test('a directory plays the bundled sound and is logged', async () => {
    const file = join(await folder(), 'folder.oga');
    await mkdir(file);
    const { programs, sound, logger } = setUp({
      config: withSound({ file }),
    });

    await sound.playReminder();

    expect(onlyOne(programs.started).args.at(-1)).toBe(BUNDLED_REMINDER);
    expect(errorLines(logger)).not.toEqual([]);
  });

  // Root reads every file, so the case exists only for other users.
  test.skipIf(process.getuid?.() === 0)(
    'an unreadable file plays the bundled sound and is logged',
    async () => {
      const file = await soundFile();
      await chmod(file, 0o000);
      const { programs, sound, logger } = setUp({
        config: withSound({ file }),
      });

      await sound.playReminder();

      expect(onlyOne(programs.started).args.at(-1)).toBe(BUNDLED_REMINDER);
      expect(errorLines(logger)).not.toEqual([]);
    },
  );

  test('is checked again at each play: a file that appears later plays', async () => {
    const dir = await folder();
    const file = join(dir, 'later.oga');
    const { programs, sound } = setUp({ config: withSound({ file }) });
    await sound.playReminder();

    await writeFile(file, 'OggS', { mode: 0o600 });
    await sound.playReminder();

    expect(programs.started.map(({ args }) => args.at(-1))).toEqual([
      BUNDLED_REMINDER,
      file,
    ]);
  });
});

describe('a sound player that fails (AC 8)', () => {
  test('a non-zero exit is logged, with no retry with the bundled sound', async () => {
    const file = await soundFile();
    const { programs, sound, logger } = setUp({
      config: withSound({ file }),
      respond: () => ({ kind: 'exited', code: 1, stdout: '' }),
    });

    await sound.playReminder();

    expect(programs.started).toHaveLength(1);
    expect(errorLines(logger).some((line) => line.includes('pw-play'))).toBe(
      true,
    );
  });

  test('a player killed at its timeout is logged, with no retry', async () => {
    const file = await soundFile();
    const { programs, sound, logger } = setUp({
      config: withSound({ file }),
      respond: () => ({ kind: 'signalled', signal: 'SIGTERM', stdout: '' }),
    });

    await sound.playReminder();

    expect(programs.started).toHaveLength(1);
    expect(errorLines(logger).some((line) => line.includes('pw-play'))).toBe(
      true,
    );
  });

  test('a player that cannot start is logged and the play still resolves', async () => {
    const { programs, sound, logger } = setUp({
      respond: () => ({ kind: 'failed', message: 'spawn ENOENT' }),
    });

    await expect(sound.playReminder()).resolves.toBeUndefined();

    expect(programs.started).toHaveLength(1);
    expect(errorLines(logger)).not.toEqual([]);
  });
});
