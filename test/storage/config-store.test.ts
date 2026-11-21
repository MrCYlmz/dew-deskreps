import type * as FsPromises from 'node:fs/promises';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { Config } from '../../src/config.js';
import { loadConfig, saveConfig } from '../../src/storage/config-store.js';
import {
  ConfigInvalidError,
  LoadRefusedError,
} from '../../src/storage/errors.js';
import { makeTempDir, modeOf, removeTempDir } from '../helpers/data-file.js';
import {
  clearForeignOwners,
  reportForeignOwner,
} from '../helpers/foreign-owner.js';
import { hasControlCharacter } from '../helpers/text.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const { withForeignOwners } = await import('../helpers/foreign-owner.js');
  return withForeignOwners(await importOriginal<typeof FsPromises>());
});

// SPEC §3.2 Config and §3.5 config file (A15, A44).
const specDefaults: Config = {
  intervalMinutes: 60,
  snoozeMinutes: 10,
  nagRepeatMinutes: 5,
  maxNags: 3,
  skipReasons: ['tired', 'busy', 'injury', 'meeting'],
  sound: { enabled: true, volume: 0.8 },
  meetings: {
    resumeDelayMinutes: 2,
    mic: {
      enabled: true,
      pollSeconds: 30,
      releaseMinutes: 2,
      stuckWarningMinutes: 180,
      processNames: ['chrome', 'chromium', 'firefox', 'msedge'],
    },
  },
  port: 4777,
};

let tempDir: string;
let configDir: string;

beforeEach(async () => {
  process.umask(0o022);
  tempDir = await makeTempDir();
  configDir = join(tempDir, 'deskreps');
  await mkdir(configDir, { mode: 0o700 });
});

afterEach(async () => {
  vi.restoreAllMocks();
  clearForeignOwners();
  await removeTempDir(tempDir);
});

async function writeConfigFile(contents: unknown): Promise<void> {
  await writeFile(join(configDir, 'config.json'), JSON.stringify(contents), {
    mode: 0o600,
  });
}

async function readConfigFile(): Promise<unknown> {
  return JSON.parse(await readFile(join(configDir, 'config.json'), 'utf8'));
}

// Builds `{ a: { b: value } }` from the path 'a.b'.
function nested(path: string, value: unknown): unknown {
  return path
    .split('.')
    .reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);
}

async function loadRefusal(): Promise<Error> {
  const error = await loadConfig(configDir).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(LoadRefusedError);
  if (!(error instanceof LoadRefusedError)) throw new Error('not refused');
  return error;
}

async function saveRejection(config: unknown): Promise<Error> {
  const error = await saveConfig(configDir, config).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ConfigInvalidError);
  if (!(error instanceof ConfigInvalidError)) throw new Error('not rejected');
  return error;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('defaults (AC 13, 14)', () => {
  test('a missing config.json yields the defaults of SPEC §3.2 and writes nothing', async () => {
    const loaded = await loadConfig(configDir);

    expect(loaded).toEqual({ config: specDefaults, missing: true });
    expect(await readdir(configDir)).toEqual([]);
  });

  test('a missing config folder yields the defaults too', async () => {
    const loaded = await loadConfig(join(tempDir, 'absent'));

    expect(loaded).toEqual({ config: specDefaults, missing: true });
  });

  test('the defaults can be written when the caller asks, with mode 0600, and load back', async () => {
    const { config } = await loadConfig(configDir);

    await saveConfig(configDir, config);

    expect(await modeOf(join(configDir, 'config.json'))).toBe(0o600);
    expect(await readConfigFile()).toEqual(specDefaults);
    expect(await loadConfig(configDir)).toEqual({
      config: specDefaults,
      missing: false,
    });
  });

  test('an empty object takes every default', async () => {
    await writeConfigFile({});

    expect(await loadConfig(configDir)).toEqual({
      config: specDefaults,
      missing: false,
    });
  });

  test('a missing top-level field takes its default, the given ones are kept', async () => {
    await writeConfigFile({ intervalMinutes: 30, skipReasons: [] });

    const { config } = await loadConfig(configDir);

    expect(config).toEqual({
      ...specDefaults,
      intervalMinutes: 30,
      skipReasons: [],
    });
  });

  test('a missing nested field takes its default next to given siblings', async () => {
    await writeConfigFile({
      sound: { volume: 0.5 },
      meetings: { mic: { pollSeconds: 60 } },
    });

    const { config } = await loadConfig(configDir);

    expect(config).toEqual({
      ...specDefaults,
      sound: { enabled: true, volume: 0.5 },
      meetings: {
        ...specDefaults.meetings,
        mic: { ...specDefaults.meetings.mic, pollSeconds: 60 },
      },
    });
  });

  test('sound files stay absent when not given: the bundled sounds play', async () => {
    await writeConfigFile({ sound: { enabled: false } });

    const { config } = await loadConfig(configDir);

    expect(config.sound).toEqual({ enabled: false, volume: 0.8 });
  });
});

describe('ranges and integers (AC 13, 14)', () => {
  const ranges: [string, number, number, boolean][] = [
    ['intervalMinutes', 5, 480, true],
    ['snoozeMinutes', 1, 120, true],
    ['nagRepeatMinutes', 1, 60, true],
    ['maxNags', 0, 10, true],
    ['sound.volume', 0, 1, false],
    ['meetings.resumeDelayMinutes', 0, 30, true],
    ['meetings.mic.pollSeconds', 5, 300, true],
    ['meetings.mic.releaseMinutes', 0, 30, true],
    ['meetings.mic.stuckWarningMinutes', 30, 1440, true],
    ['port', 1024, 65535, true],
  ];

  describe.each(ranges)('%s', (path, min, max, integer) => {
    const step = integer ? 1 : 0.01;

    test(`accepts ${String(min)}`, async () => {
      await writeConfigFile(nested(path, min));

      await expect(loadConfig(configDir)).resolves.toBeDefined();
    });

    test(`accepts ${String(max)}`, async () => {
      await writeConfigFile(nested(path, max));

      await expect(loadConfig(configDir)).resolves.toBeDefined();
    });

    test.each([min - step, max + step])(
      'refuses %s in one line naming the field',
      async (value) => {
        await writeConfigFile(nested(path, value));

        const error = await loadRefusal();

        expect(error.message).toMatch(
          new RegExp(`^config\\.json: ${escapeRegExp(path)}\\b`),
        );
        expect(error.message).not.toContain('\n');
      },
    );

    if (integer) {
      test('refuses a fraction', async () => {
        await writeConfigFile(nested(path, min + 0.5));

        const error = await loadRefusal();

        expect(error.message).toMatch(
          new RegExp(`^config\\.json: ${escapeRegExp(path)}\\b`),
        );
      });
    }
  });

  test.each([4, 481])(
    'intervalMinutes %s refuses with the line from SPEC §3.5',
    async (intervalMinutes) => {
      await writeConfigFile({ intervalMinutes });

      const error = await loadRefusal();

      expect(error.message).toBe(
        'config.json: intervalMinutes must be between 5 and 480',
      );
    },
  );

  test('a volume between 0 and 1 is accepted', async () => {
    await writeConfigFile({ sound: { volume: 0.55 } });

    const { config } = await loadConfig(configDir);

    expect(config.sound.volume).toBe(0.55);
  });
});

describe('lists, text and types (AC 13, 14)', () => {
  test.each([
    ['skipReasons', 'no items', []],
    [
      'skipReasons',
      '10 items',
      Array.from({ length: 10 }, (_, i) => `r${String(i)}`),
    ],
    ['skipReasons', 'an item of 40 chars', ['x'.repeat(40)]],
    ['meetings.mic.processNames', 'one item', ['x']],
    [
      'meetings.mic.processNames',
      '20 items',
      Array.from({ length: 20 }, (_, i) => `p${String(i)}`),
    ],
    ['meetings.mic.processNames', 'an item of 64 chars', ['x'.repeat(64)]],
  ])('%s accepts %s', async (path, _description, value) => {
    await writeConfigFile(nested(path, value));

    await expect(loadConfig(configDir)).resolves.toBeDefined();
  });

  test.each([
    [
      'skipReasons',
      '11 items',
      Array.from({ length: 11 }, (_, i) => `r${String(i)}`),
    ],
    ['skipReasons', 'an empty item', ['']],
    ['skipReasons', 'an item of 41 chars', ['x'.repeat(41)]],
    ['skipReasons', 'a newline', ['ti\nred']],
    ['skipReasons', 'U+009F', ['ti\u009fred']],
    ['skipReasons', 'a string instead of a list', 'tired'],
    ['meetings.mic.processNames', 'no items', []],
    [
      'meetings.mic.processNames',
      '21 items',
      Array.from({ length: 21 }, (_, i) => `p${String(i)}`),
    ],
    ['meetings.mic.processNames', 'an empty item', ['']],
    ['meetings.mic.processNames', 'an item of 65 chars', ['x'.repeat(65)]],
    ['meetings.mic.processNames', 'U+0000', ['fire\u0000fox']],
    ['sound.enabled', 'a string instead of a boolean', 'yes'],
    ['meetings.mic.enabled', 'a number instead of a boolean', 1],
    ['intervalMinutes', 'a string instead of a number', '60'],
  ])('%s refuses %s', async (path, _description, value) => {
    await writeConfigFile(nested(path, value));

    const error = await loadRefusal();

    expect(error.message).toMatch(
      new RegExp(`^config\\.json: ${escapeRegExp(path)}`),
    );
    expect(error.message).not.toContain('\n');
  });

  describe.each(['sound.file', 'sound.nagFile'])('%s', (path) => {
    test.each([
      '/home/user/sounds/bell.oga',
      '/home/user/sounds/bell.ogg',
      '/home/user/sounds/bell.wav',
      `/${'x'.repeat(4091)}.oga`,
    ])('accepts %s', async (value) => {
      await writeConfigFile(nested(path, value));

      const { config } = await loadConfig(configDir);

      expect(config).toHaveProperty(path, value);
    });

    test.each([
      ['a relative path', 'sounds/bell.oga'],
      ['another extension', '/home/user/sounds/bell.mp3'],
      ['no extension', '/home/user/sounds/bell'],
      ['4097 chars', `/${'x'.repeat(4092)}.oga`],
      ['an empty string', ''],
      ['a control character', '/home/user/so\u001bunds/bell.oga'],
    ])('refuses %s', async (_name, value) => {
      await writeConfigFile(nested(path, value));

      const error = await loadRefusal();

      expect(error.message).toMatch(
        new RegExp(`^config\\.json: ${escapeRegExp(path)}`),
      );
    });
  });

  test('the refusal names the field, never the bad value (A57)', async () => {
    await writeConfigFile({ skipReasons: ['SECRET-REASON\u0007'] });

    const error = await loadRefusal();

    expect(error.message).not.toContain('SECRET-REASON');
  });

  test('an unparsable config.json refuses in one line naming the file', async () => {
    await writeFile(join(configDir, 'config.json'), '{"port": 4777,', {
      mode: 0o600,
    });

    const error = await loadRefusal();

    expect(error.message).toContain('config.json');
    expect(error.message).not.toContain('\n');
  });
});

describe('unknown and retired keys (AC 14, A15, A44)', () => {
  test('an unknown top-level key refuses, naming the key', async () => {
    await writeConfigFile({ intervalMinute: 30 });

    const error = await loadRefusal();

    expect(error.message).toMatch(/^config\.json: /);
    expect(error.message).toContain('intervalMinute');
    expect(error.message).not.toContain('\n');
  });

  test('an unknown nested key refuses, naming it by path', async () => {
    await writeConfigFile({ meetings: { mic: { pollSecond: 30 } } });

    const error = await loadRefusal();

    expect(error.message).toContain('meetings.mic.pollSecond');
  });

  test.each([
    ['a top-level', (key: string) => ({ [key]: 1 })],
    ['a nested', (key: string) => ({ meetings: { mic: { [key]: 1 } } })],
  ])(
    '%s unknown key with control characters is named escaped, in one line',
    async (_name, withKey) => {
      await writeConfigFile(withKey('bad\u001b[31m\u0007\nkey\u007f\u009b'));

      const error = await loadRefusal();

      expect(error.message).toMatch(/^config\.json: /);
      expect(hasControlCharacter(error.message)).toBe(false);
      expect(error.message).toContain('bad');
      expect(error.message).toContain('key');
    },
  );

  test('a very long unknown key is cut short in the refusal', async () => {
    await writeConfigFile({ ['k'.repeat(200_000)]: 1 });

    const error = await loadRefusal();

    expect(error.message).toMatch(/^config\.json: kkkk/);
    expect(error.message.length).toBeLessThan(1_000);
  });

  test('a retired top-level key is dropped on load', async () => {
    await writeConfigFile({ intervalMinutes: 30, workHours: '9-17' });

    const { config } = await loadConfig(configDir, ['workHours']);

    expect(config).toEqual({ ...specDefaults, intervalMinutes: 30 });
  });

  test('a retired nested key is dropped on load', async () => {
    await writeConfigFile({ meetings: { icsUrl: 'https://example.invalid' } });

    const { config } = await loadConfig(configDir, ['meetings.icsUrl']);

    expect(config).toEqual(specDefaults);
  });

  test('without a retired-key list the same key is unknown and refuses', async () => {
    await writeConfigFile({ workHours: '9-17' });

    const error = await loadRefusal();

    expect(error.message).toContain('workHours');
  });
});

describe('streakMinReminders is a retired key (GH-27 AC 9, 10, A44)', () => {
  test('the defaults for a missing config.json do not hold streakMinReminders', async () => {
    const { config } = await loadConfig(configDir);
    await saveConfig(configDir, config);

    expect(config).not.toHaveProperty('streakMinReminders');
    expect(await readConfigFile()).not.toHaveProperty('streakMinReminders');
  });

  test.each([
    ['its old default', 3],
    ['a value outside its old range', 99],
    ['a fraction', 2.5],
    ['a string', 'three'],
    ['null', null],
    ['an object', { min: 3 }],
  ])(
    'a config.json holding it with %s loads and drops the key',
    async (_name, value) => {
      await writeConfigFile({ intervalMinutes: 30, streakMinReminders: value });

      const loaded = await loadConfig(configDir);

      expect(loaded).toEqual({
        config: { ...specDefaults, intervalMinutes: 30 },
        missing: false,
      });
      expect(loaded.config).not.toHaveProperty('streakMinReminders');
    },
  );

  test('a config.json written with the old full defaults loads to the current defaults', async () => {
    await writeConfigFile({ ...specDefaults, streakMinReminders: 3 });

    expect(await loadConfig(configDir)).toEqual({
      config: specDefaults,
      missing: false,
    });
  });

  test('another unknown key next to it still refuses, naming that key', async () => {
    await writeConfigFile({ streakMinReminders: 3, streakMinReminder: 3 });

    const error = await loadRefusal();

    expect(error.message).toMatch(/^config\.json: /);
    expect(error.message).toContain('streakMinReminder');
    expect(error.message).not.toContain('streakMinReminders');
  });

  test('the same name nested under another field is unknown and refuses', async () => {
    await writeConfigFile({ meetings: { streakMinReminders: 3 } });

    const error = await loadRefusal();

    expect(error.message).toContain('meetings.streakMinReminders');
  });

  test('saving a config that holds it is rejected as an unknown key', async () => {
    const error = await saveRejection({
      ...specDefaults,
      streakMinReminders: 3,
    });

    expect(error.message).toContain('streakMinReminders');
  });
});

describe('saving (AC 15)', () => {
  const customConfig: Config = {
    ...specDefaults,
    intervalMinutes: 45,
    skipReasons: ['tired'],
    sound: {
      enabled: true,
      file: '/home/user/sounds/bell.oga',
      nagFile: '/home/user/sounds/nag.wav',
      volume: 0.3,
    },
  };

  test('a whole valid config is written with mode 0600 and loads back unchanged', async () => {
    await saveConfig(configDir, customConfig);

    expect(await modeOf(join(configDir, 'config.json'))).toBe(0o600);
    expect(await loadConfig(configDir)).toEqual({
      config: customConfig,
      missing: false,
    });
  });

  test('saving replaces the file and leaves no temp file behind', async () => {
    await writeConfigFile({ intervalMinutes: 30 });

    await saveConfig(configDir, customConfig);

    expect(await readConfigFile()).toEqual(customConfig);
    expect(await readdir(configDir)).toEqual(['config.json']);
  });

  test('saving creates a missing config folder with mode 0700', async () => {
    const freshDir = join(tempDir, 'config', 'deskreps');
    await mkdir(join(tempDir, 'config'), { mode: 0o755 });

    await saveConfig(freshDir, customConfig);

    expect(await modeOf(freshDir)).toBe(0o700);
    expect(await modeOf(join(freshDir, 'config.json'))).toBe(0o600);
  });

  test.each([
    ['a missing top-level field', 'port', { ...specDefaults, port: undefined }],
    [
      'a missing nested field',
      'sound.volume',
      { ...specDefaults, sound: { enabled: true } },
    ],
    [
      'a value out of range',
      'intervalMinutes',
      { ...specDefaults, intervalMinutes: 4 },
    ],
    ['an unknown key', 'theme', { ...specDefaults, theme: 'dark' }],
  ])(
    '%s is rejected, naming the field, and the file stays as it was',
    async (_name, path, config) => {
      await writeConfigFile({ intervalMinutes: 30 });
      const before = await readFile(join(configDir, 'config.json'), 'utf8');

      // The JSON round trip drops a field set to undefined, as a request body would.
      const body: unknown = JSON.parse(JSON.stringify(config));
      const error = await saveRejection(body);

      expect(error.message).toContain(path);
      expect(await readFile(join(configDir, 'config.json'), 'utf8')).toBe(
        before,
      );
    },
  );
});

describe('file modes and ownership (AC 16)', () => {
  test('loading tightens a looser config.json to 0600 and its folder to 0700', async () => {
    await writeConfigFile({});
    await chmod(join(configDir, 'config.json'), 0o644);
    await chmod(configDir, 0o755);

    await loadConfig(configDir);

    expect(await modeOf(join(configDir, 'config.json'))).toBe(0o600);
    expect(await modeOf(configDir)).toBe(0o700);
  });

  test('a config folder owned by another user refuses', async () => {
    await writeConfigFile({});
    const ownUid = process.getuid?.() ?? 0;
    vi.spyOn(process, 'getuid').mockReturnValue(ownUid + 1);

    await loadRefusal();
  });

  test('a config.json owned by another user refuses', async () => {
    await writeConfigFile({});
    reportForeignOwner(join(configDir, 'config.json'));

    await loadRefusal();
  });
});
