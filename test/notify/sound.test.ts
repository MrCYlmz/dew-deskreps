import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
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
const BUNDLED_NAG = resolve(import.meta.dirname, '../../assets/sounds/nag.oga');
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
  let warningChanges = 0;
  const sound = createSoundPlayer({
    player: 'player' in options ? options.player : pwPlay,
    run: programs.run,
    config: () => config,
    logger,
    onWarningsChanged: () => {
      warningChanges += 1;
    },
  });
  return {
    programs,
    logger,
    sound,
    warningChanges: () => warningChanges,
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

// GH-8 AC 2 (FR-12, SPEC §5, SR-12, A45): a nag plays the separate nag sound,
// sound.nagFile if set and usable, else the bundled nag.oga.
describe('playing the nag sound (GH-8 AC 2)', () => {
  test('pw-play plays the bundled nag sound at sound.volume, by its absolute path, with the short-lived timeout', async () => {
    const { programs, sound } = setUp({ config: withSound({ volume: 0.8 }) });

    await sound.playNag();

    const program = onlyOne(programs.started);
    expect(program.file).toBe(pwPlay.path);
    expect(program.args).toEqual(['--volume=0.8', BUNDLED_NAG]);
    expect(program.options.timeoutMs).toBe(CHILD_TIMEOUT_MS);
  });

  test('paplay gets the volume as round(v × 65536)', async () => {
    const { programs, sound } = setUp({
      player: paplay,
      config: withSound({ volume: 0.5 }),
    });

    await sound.playNag();

    const program = onlyOne(programs.started);
    expect(program.file).toBe(paplay.path);
    expect(program.args).toEqual(['--volume=32768', BUNDLED_NAG]);
  });

  test('a configured sound.file does not replace the bundled nag sound', async () => {
    const file = await soundFile();
    const { programs, sound } = setUp({ config: withSound({ file }) });

    await sound.playNag();

    expect(onlyOne(programs.started).args.at(-1)).toBe(BUNDLED_NAG);
  });

  test('a configured sound.nagFile does not replace the reminder sound', async () => {
    const nagFile = await soundFile('nag.oga');
    const { programs, sound } = setUp({ config: withSound({ nagFile }) });

    await sound.playReminder();

    expect(onlyOne(programs.started).args.at(-1)).toBe(BUNDLED_REMINDER);
  });

  test('with sound.enabled false no nag sound plays', async () => {
    const { programs, sound } = setUp({
      config: withSound({ enabled: false }),
    });

    await sound.playNag();

    expect(programs.started).toEqual([]);
  });

  test('without a sound player nothing is started', async () => {
    const { programs, sound } = setUp({ player: undefined });

    await sound.playNag();

    expect(programs.started).toEqual([]);
  });

  test('a player that fails is logged and the play still resolves', async () => {
    const { programs, sound, logger } = setUp({
      respond: () => ({ kind: 'exited', code: 1, stdout: '' }),
    });

    await expect(sound.playNag()).resolves.toBeUndefined();

    expect(programs.started).toHaveLength(1);
    expect(errorLines(logger).some((line) => line.includes('pw-play'))).toBe(
      true,
    );
  });
});

describe('a configured sound.nagFile (GH-8 AC 2, SR-12, A45)', () => {
  test('plays when it is a readable regular file, and nothing is logged', async () => {
    const nagFile = await soundFile('nag.oga');
    const { programs, sound, logger } = setUp({
      config: withSound({ nagFile }),
    });

    await sound.playNag();

    expect(onlyOne(programs.started).args).toEqual(['--volume=0.8', nagFile]);
    expect(errorLines(logger)).toEqual([]);
    expect(sound.warnings()).toEqual([]);
  });

  test('a missing file plays the bundled nag sound, is logged and adds sound_file_unusable', async () => {
    const nagFile = join(await folder(), 'gone.oga');
    const { programs, sound, logger, warningChanges } = setUp({
      config: withSound({ nagFile }),
    });

    await sound.playNag();

    expect(onlyOne(programs.started).args).toEqual([
      '--volume=0.8',
      BUNDLED_NAG,
    ]);
    expect(errorLines(logger)).not.toEqual([]);
    expect(sound.warnings()).toEqual(['sound_file_unusable']);
    expect(warningChanges()).toBe(1);
  });

  test('a directory plays the bundled nag sound and is logged', async () => {
    const nagFile = join(await folder(), 'folder.oga');
    await mkdir(nagFile);
    const { programs, sound, logger } = setUp({
      config: withSound({ nagFile }),
    });

    await sound.playNag();

    expect(onlyOne(programs.started).args.at(-1)).toBe(BUNDLED_NAG);
    expect(errorLines(logger)).not.toEqual([]);
  });

  test('is checked again at each play: a file that appears later plays and clears sound_file_unusable', async () => {
    const nagFile = join(await folder(), 'later.oga');
    const { programs, sound } = setUp({ config: withSound({ nagFile }) });
    await sound.playNag();

    await writeFile(nagFile, 'OggS', { mode: 0o600 });
    await sound.playNag();

    expect(programs.started.map(({ args }) => args.at(-1))).toEqual([
      BUNDLED_NAG,
      nagFile,
    ]);
    expect(sound.warnings()).toEqual([]);
  });
});

// GH-8 decisions.md (team lead): one sound_file_unusable for both files; it
// stays while either file found unusable has not played since, and clears
// once each file that raised it has played.
describe('sound_file_unusable with sound.file and sound.nagFile (GH-8)', () => {
  async function twoMissingFiles() {
    const dir = await folder();
    const file = join(dir, 'reminder-later.oga');
    const nagFile = join(dir, 'nag-later.oga');
    const setup = setUp({ config: withSound({ file, nagFile }) });
    await setup.sound.playReminder();
    await setup.sound.playNag();
    return { ...setup, file, nagFile };
  }

  test('both files unusable raise one warning', async () => {
    const { sound, warningChanges } = await twoMissingFiles();

    expect(sound.warnings()).toEqual(['sound_file_unusable']);
    expect(warningChanges()).toBe(1);
  });

  test('stays when sound.file plays again while sound.nagFile has not played since', async () => {
    const { programs, sound, file, warningChanges } = await twoMissingFiles();

    await writeFile(file, 'OggS', { mode: 0o600 });
    await sound.playReminder();

    expect(programs.started.at(-1)?.args.at(-1)).toBe(file);
    expect(sound.warnings()).toEqual(['sound_file_unusable']);
    expect(warningChanges()).toBe(1);
  });

  test('stays when sound.nagFile plays again while sound.file has not played since', async () => {
    const { programs, sound, nagFile, warningChanges } =
      await twoMissingFiles();

    await writeFile(nagFile, 'OggS', { mode: 0o600 });
    await sound.playNag();

    expect(programs.started.at(-1)?.args.at(-1)).toBe(nagFile);
    expect(sound.warnings()).toEqual(['sound_file_unusable']);
    expect(warningChanges()).toBe(1);
  });

  test('clears once each file has played, sound.file first', async () => {
    const { sound, file, nagFile, warningChanges } = await twoMissingFiles();

    await writeFile(file, 'OggS', { mode: 0o600 });
    await sound.playReminder();
    await writeFile(nagFile, 'OggS', { mode: 0o600 });
    await sound.playNag();

    expect(sound.warnings()).toEqual([]);
    expect(warningChanges()).toBe(2);
  });

  test('clears once each file has played, sound.nagFile first', async () => {
    const { sound, file, nagFile, warningChanges } = await twoMissingFiles();

    await writeFile(nagFile, 'OggS', { mode: 0o600 });
    await sound.playNag();
    await writeFile(file, 'OggS', { mode: 0o600 });
    await sound.playReminder();

    expect(sound.warnings()).toEqual([]);
    expect(warningChanges()).toBe(2);
  });

  test('an unusable sound.nagFile keeps the warning while a usable sound.file plays', async () => {
    const file = await soundFile();
    const nagFile = join(await folder(), 'gone.oga');
    const { sound } = setUp({ config: withSound({ file, nagFile }) });

    await sound.playNag();
    await sound.playReminder();

    expect(sound.warnings()).toEqual(['sound_file_unusable']);
  });

  test('an unusable sound.file keeps the warning while a usable sound.nagFile plays', async () => {
    const file = join(await folder(), 'gone.oga');
    const nagFile = await soundFile('nag.oga');
    const { sound } = setUp({ config: withSound({ file, nagFile }) });

    await sound.playReminder();
    await sound.playNag();

    expect(sound.warnings()).toEqual(['sound_file_unusable']);
  });

  test('a file that becomes unusable again after playing raises the warning again', async () => {
    const { sound, file, nagFile } = await twoMissingFiles();
    await writeFile(file, 'OggS', { mode: 0o600 });
    await sound.playReminder();
    await writeFile(nagFile, 'OggS', { mode: 0o600 });
    await sound.playNag();

    await rm(nagFile);
    await sound.playNag();

    expect(sound.warnings()).toEqual(['sound_file_unusable']);
  });
});
