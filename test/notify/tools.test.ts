import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import type { ProgramExit } from '../../src/notify/programs.js';
import { lookUpTools } from '../../src/notify/tools.js';
import { makeTempDir, removeTempDir } from '../helpers/data-file.js';
import {
  answersVersion,
  FakePrograms,
  type Respond,
} from '../helpers/fake-programs.js';
import { RecordingLogger } from '../helpers/recording-logger.js';

// GH-4 AC 3 and AC 5, GH-49 AC 2 (SPEC §5, SR-10): the tools are looked up
// once, in the absolute entries of PATH only. The files are never run: the version check
// goes to fake programs.

const CHILD_TIMEOUT_MS = 5_000;

const roots: string[] = [];
const startDir = process.cwd();

afterEach(async () => {
  process.chdir(startDir);
  for (const root of roots.splice(0)) await removeTempDir(root);
});

async function binDir(...tools: string[]): Promise<string> {
  const root = await makeTempDir();
  roots.push(root);
  const dir = join(root, 'bin');
  await mkdir(dir);
  for (const tool of tools) await executable(join(dir, tool));
  return dir;
}

async function executable(path: string): Promise<void> {
  await writeFile(path, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function lookUp(path: string | undefined, programs = new FakePrograms()) {
  const logger = new RecordingLogger();
  return {
    logger,
    programs,
    tools: lookUpTools({ path, run: programs.run, logger }),
  };
}

describe('finding the tools in PATH (AC 3)', () => {
  test('finds each tool in the absolute entries of PATH, by its absolute path', async () => {
    const first = await binDir('notify-send');
    const second = await binDir('pw-play', 'paplay', 'xdg-open');

    const tools = await lookUp(`${first}:${second}`).tools;

    expect(tools).toEqual({
      notifySend: join(first, 'notify-send'),
      soundPlayer: { name: 'pw-play', path: join(second, 'pw-play') },
      xdgOpen: join(second, 'xdg-open'),
      warnings: [],
    });
  });

  test('the first entry that holds a tool wins', async () => {
    const first = await binDir('notify-send');
    const second = await binDir('notify-send');

    const tools = await lookUp(`${first}:${second}`).tools;

    expect(tools.notifySend).toBe(join(first, 'notify-send'));
  });

  test('a relative entry is never searched', async () => {
    const shadow = await binDir('notify-send', 'pw-play');
    const real = await binDir('notify-send', 'pw-play');

    const tools = await lookUp(`${relative(process.cwd(), shadow)}:${real}`)
      .tools;

    expect(tools.notifySend).toBe(join(real, 'notify-send'));
    expect(tools.soundPlayer?.path).toBe(join(real, 'pw-play'));
  });

  test('a tool found only in a relative entry counts as missing', async () => {
    const shadow = await binDir('notify-send');

    const tools = await lookUp(relative(process.cwd(), shadow)).tools;

    expect(tools.notifySend).toBeUndefined();
    expect(tools.warnings).toContain('notify_send_missing');
  });

  test.each([
    ['at the start', (dir: string) => `:${dir}`],
    ['at the end', (dir: string) => `${dir}:`],
    ['in the middle', (dir: string) => `${dir}::${dir}`],
  ])(
    'an empty entry %s does not search the working directory',
    async (_where, pathOf) => {
      const workingDir = await binDir('notify-send', 'pw-play', 'paplay');
      const empty = await binDir();
      process.chdir(workingDir);

      const tools = await lookUp(pathOf(empty)).tools;

      expect(tools.notifySend).toBeUndefined();
      expect(tools.soundPlayer).toBeUndefined();
    },
  );

  test('a file that is not executable is passed over', async () => {
    const first = await binDir();
    await writeFile(join(first, 'notify-send'), '#!/bin/sh\n', {
      mode: 0o644,
    });
    const second = await binDir('notify-send');

    const tools = await lookUp(`${first}:${second}`).tools;

    expect(tools.notifySend).toBe(join(second, 'notify-send'));
  });

  test('with no PATH every tool is missing', async () => {
    const tools = await lookUp(undefined).tools;

    expect(tools.notifySend).toBeUndefined();
    expect(tools.soundPlayer).toBeUndefined();
    expect(tools.xdgOpen).toBeUndefined();
    expect([...tools.warnings].sort()).toEqual([
      'notify_send_missing',
      'sound_player_missing',
    ]);
  });
});

describe('the sound player (AC 5)', () => {
  test('pw-play is used when both players are present', async () => {
    const first = await binDir('paplay');
    const second = await binDir('pw-play');

    const tools = await lookUp(`${first}:${second}`).tools;

    expect(tools.soundPlayer).toEqual({
      name: 'pw-play',
      path: join(second, 'pw-play'),
    });
  });

  test('paplay is used when pw-play is missing', async () => {
    const dir = await binDir('notify-send', 'paplay');

    const tools = await lookUp(dir).tools;

    expect(tools.soundPlayer).toEqual({
      name: 'paplay',
      path: join(dir, 'paplay'),
    });
    expect(tools.warnings).toEqual([]);
  });

  test('missing both players adds sound_player_missing and logs a hint', async () => {
    const dir = await binDir('notify-send');

    const { tools, logger } = lookUp(dir);

    expect(await tools).toEqual({
      notifySend: join(dir, 'notify-send'),
      soundPlayer: undefined,
      warnings: ['sound_player_missing'],
    });
    expect(
      logger.messages('warn').some((line) => line.includes('pw-play')),
    ).toBe(true);
  });
});

describe('notify-send (AC 5)', () => {
  test('its version is checked by its absolute path, with the short-lived timeout', async () => {
    const dir = await binDir('notify-send', 'pw-play');

    const { tools, programs } = lookUp(dir);
    await tools;

    expect(
      programs.started.map(({ file, args, options }) => ({
        file,
        args,
        timeoutMs: options.timeoutMs,
      })),
    ).toEqual([
      {
        file: join(dir, 'notify-send'),
        args: ['--version'],
        timeoutMs: CHILD_TIMEOUT_MS,
      },
    ]);
  });

  test.each(['0.8.3', '0.8.0', '0.10.1', '1.0.0'])(
    'version %s is used',
    async (version) => {
      const dir = await binDir('notify-send', 'pw-play');

      const tools = await lookUp(dir, new FakePrograms(answersVersion(version)))
        .tools;

      expect(tools.notifySend).toBe(join(dir, 'notify-send'));
      expect(tools.warnings).toEqual([]);
    },
  );

  // The real notify-send prints the path it was started by, which is the
  // absolute one (SR-10): "/usr/bin/notify-send 0.8.3".
  function answersWithPath(version: string): Respond {
    return (file, args) =>
      args.includes('--version')
        ? { kind: 'exited', code: 0, stdout: `${file} ${version}\n` }
        : undefined;
  }

  test.each([
    ['0.8.3', true],
    ['0.7.3', false],
  ])(
    'an answer prefixed with the absolute path, version %s, is read by its version',
    async (version, used) => {
      const dir = await binDir('notify-send', 'pw-play');

      const tools = await lookUp(
        dir,
        new FakePrograms(answersWithPath(version)),
      ).tools;

      expect(tools.notifySend).toBe(
        used ? join(dir, 'notify-send') : undefined,
      );
      expect(tools.warnings).toEqual(used ? [] : ['notify_send_too_old']);
    },
  );

  test('a version-like folder name in the printed path does not count as the version', async () => {
    const dir = join(await binDir(), 'libnotify-0.7.1');
    await mkdir(dir);
    await executable(join(dir, 'notify-send'));

    const tools = await lookUp(dir, new FakePrograms(answersWithPath('0.8.3')))
      .tools;

    expect(tools.notifySend).toBe(join(dir, 'notify-send'));
    expect(tools.warnings).not.toContain('notify_send_too_old');
  });

  test.each(['0.7.10', '0.7.3'])(
    'version %s is too old: notify_send_too_old, a hint in the log, and no notify-send to use',
    async (version) => {
      const dir = await binDir('notify-send', 'pw-play');

      const { tools, logger } = lookUp(
        dir,
        new FakePrograms(answersVersion(version)),
      );

      expect(await tools).toEqual({
        notifySend: undefined,
        soundPlayer: { name: 'pw-play', path: join(dir, 'pw-play') },
        warnings: ['notify_send_too_old'],
      });
      expect(
        logger.messages('warn').some((line) => line.includes('notify-send')),
      ).toBe(true);
    },
  );

  test.each([
    ['exits non-zero', { kind: 'exited', code: 1, stdout: '' }],
    [
      'is killed at its timeout',
      { kind: 'signalled', signal: 'SIGTERM', stdout: '' },
    ],
    [
      'prints no version',
      { kind: 'exited', code: 0, stdout: 'notify-send: unknown option\n' },
    ],
  ] satisfies [string, ProgramExit][])(
    'a version check that %s counts as notify_send_too_old, with a hint in the log',
    async (_case, answer) => {
      const dir = await binDir('notify-send', 'pw-play');

      const { tools, logger } = lookUp(dir, new FakePrograms(() => answer));

      expect(await tools).toEqual({
        notifySend: undefined,
        soundPlayer: { name: 'pw-play', path: join(dir, 'pw-play') },
        warnings: ['notify_send_too_old'],
      });
      expect(
        logger.messages('warn').some((line) => line.includes('notify-send')),
      ).toBe(true);
    },
  );

  test('a missing notify-send adds notify_send_missing and logs a hint', async () => {
    const dir = await binDir('pw-play');

    const { tools, logger, programs } = lookUp(dir);

    expect(await tools).toEqual({
      notifySend: undefined,
      soundPlayer: { name: 'pw-play', path: join(dir, 'pw-play') },
      warnings: ['notify_send_missing'],
    });
    expect(
      logger.messages('warn').some((line) => line.includes('notify-send')),
    ).toBe(true);
    expect(programs.started).toEqual([]);
  });
});

describe('xdg-open (GH-49 AC 2, SPEC §5, A59)', () => {
  test('is found by its absolute path and never run at lookup', async () => {
    const dir = await binDir('notify-send', 'pw-play', 'xdg-open');

    const { tools, programs } = lookUp(dir);

    expect((await tools).xdgOpen).toBe(join(dir, 'xdg-open'));
    expect(programs.named('xdg-open')).toEqual([]);
  });

  test('the first entry that holds it wins, and a relative entry is never searched', async () => {
    const shadow = await binDir('xdg-open');
    const first = await binDir('xdg-open');
    const second = await binDir('xdg-open');

    const tools = await lookUp(
      `${relative(process.cwd(), shadow)}:${first}:${second}`,
    ).tools;

    expect(tools.xdgOpen).toBe(join(first, 'xdg-open'));
  });

  test('a missing xdg-open is logged as one warning and adds no state warning', async () => {
    const dir = await binDir('notify-send', 'pw-play');

    const { tools, logger } = lookUp(dir);

    const found = await tools;
    expect(found.xdgOpen).toBeUndefined();
    expect(found.warnings).toEqual([]);
    expect(
      logger.messages('warn').filter((line) => line.includes('xdg-open')),
    ).toHaveLength(1);
  });

  test('with xdg-open present nothing is logged about it', async () => {
    const dir = await binDir('notify-send', 'pw-play', 'xdg-open');

    const { tools, logger } = lookUp(dir);
    await tools;

    expect(
      logger.lines.filter(({ message }) => message.includes('xdg-open')),
    ).toEqual([]);
  });
});
