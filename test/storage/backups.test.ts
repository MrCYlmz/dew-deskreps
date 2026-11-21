import {
  chmod,
  mkdir,
  readdir,
  readFile,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
} from 'vitest';

import type { Repository } from '../../src/domain/ports.js';
import { writeExtraBackup } from '../../src/storage/backups.js';
import { openJsonStore } from '../../src/storage/json-store.js';
import {
  dataFile,
  entry,
  exercise,
  makeTempDir,
  modeOf,
  removeTempDir,
  writeDataFile,
} from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';

// SPEC §3.5 daily backups (G17, A46, A48) and extra backups (A13). Days are
// local, so the times below are built from local date parts and hold in any
// time zone. They lie away from the real date, so the day rule can only follow
// the injected clock.
const today = new Date(2030, 5, 12, 12, 0, 0);
const earlierToday = new Date(2030, 5, 12, 0, 30, 0);
const yesterday = new Date(2030, 5, 11, 12, 0, 0);
const tomorrow = new Date(2030, 5, 13, 9, 0, 0);

let tempDir: string;
let dataDir: string;
let clock: FakeClock;
const pushUps = exercise();

beforeEach(async () => {
  process.umask(0o022);
  tempDir = await makeTempDir();
  dataDir = join(tempDir, 'deskreps');
  await mkdir(dataDir, { mode: 0o700 });
  clock = new FakeClock(today);
});

afterEach(async () => {
  await removeTempDir(tempDir);
});

function addEntry(
  current: ReturnType<Repository['data']>,
): ReturnType<Repository['data']> {
  return { ...current, entries: [...current.entries, entry(pushUps.id)] };
}

async function writeGenerations(count: number, modified: Date): Promise<void> {
  for (let generation = 1; generation <= count; generation++) {
    await writeFile(
      join(dataDir, `data.json.bak.${String(generation)}`),
      `generation ${String(generation)}`,
      { mode: 0o600 },
    );
  }
  await utimes(join(dataDir, 'data.json.bak.1'), modified, modified);
}

async function backupContents(): Promise<Record<string, string>> {
  const contents: Record<string, string> = {};
  for (const name of await readdir(dataDir)) {
    if (name.startsWith('data.json.bak.')) {
      contents[name] = await readFile(join(dataDir, name), 'utf8');
    }
  }
  return contents;
}

async function currentFile(): Promise<string> {
  return readFile(join(dataDir, 'data.json'), 'utf8');
}

describe('daily backups (AC 11)', () => {
  test('a backup from yesterday rotates: generations move up, .bak.7 is dropped, data.json becomes .bak.1', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeGenerations(7, yesterday);
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect(await backupContents()).toEqual({
      'data.json.bak.1': beforeWrite,
      'data.json.bak.2': 'generation 1',
      'data.json.bak.3': 'generation 2',
      'data.json.bak.4': 'generation 3',
      'data.json.bak.5': 'generation 4',
      'data.json.bak.6': 'generation 5',
      'data.json.bak.7': 'generation 6',
    });
  });

  test('a backup from late yesterday rotates just after local midnight', async () => {
    clock.set(new Date(2030, 5, 12, 0, 1, 0));
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeGenerations(1, new Date(2030, 5, 11, 23, 59, 0));
    const repository = await openJsonStore({ dataDir, clock });

    await repository.update(addEntry);

    expect(await backupContents()).toHaveProperty(
      'data.json.bak.2',
      'generation 1',
    );
  });

  test('a missing .bak.1 is taken from data.json without moving anything else', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect(await backupContents()).toEqual({ 'data.json.bak.1': beforeWrite });
  });

  test('a backup from earlier today rotates nothing', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeGenerations(3, earlierToday);
    const repository = await openJsonStore({ dataDir, clock });

    await repository.update(addEntry);

    expect(await backupContents()).toEqual({
      'data.json.bak.1': 'generation 1',
      'data.json.bak.2': 'generation 2',
      'data.json.bak.3': 'generation 3',
    });
  });

  test('a backup dated on a later day than today (clock set back) rotates', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeGenerations(2, tomorrow);
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect(await backupContents()).toEqual({
      'data.json.bak.1': beforeWrite,
      'data.json.bak.2': 'generation 1',
      'data.json.bak.3': 'generation 2',
    });
  });

  test('several writes and restarts in one day rotate only once', async () => {
    clock.set(new Date(2030, 5, 12, 9, 0, 0));
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeGenerations(1, yesterday);
    const morning = await openJsonStore({ dataDir, clock });
    await morning.update(addEntry);
    const afterFirstWrite = await backupContents();
    await morning.update(addEntry);

    clock.set(new Date(2030, 5, 12, 15, 0, 0));
    const afternoon = await openJsonStore({ dataDir, clock });
    await afternoon.update(addEntry);

    expect(await backupContents()).toEqual(afterFirstWrite);
  });

  test('the first-run seed write rotates nothing; the next write takes the first backup', async () => {
    const repository = await openJsonStore({ dataDir, clock });

    expect(await backupContents()).toEqual({});
    const seeded = await currentFile();

    await repository.update((current) => ({
      ...current,
      exercises: current.exercises.map((seed) => ({ ...seed, favorite: true })),
    }));

    expect(await backupContents()).toEqual({ 'data.json.bak.1': seeded });
  });

  test('backups are written with mode 0600', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeGenerations(2, yesterday);
    const repository = await openJsonStore({ dataDir, clock });

    await repository.update(addEntry);

    expect(await modeOf(join(dataDir, 'data.json.bak.1'))).toBe(0o600);
    expect(await modeOf(join(dataDir, 'data.json.bak.2'))).toBe(0o600);
  });
  test.skipIf(process.getuid?.() === 0)(
    'two failed writes in a row lose no backup generation',
    async () => {
      await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
      await writeGenerations(7, yesterday);
      const repository = await openJsonStore({ dataDir, clock });
      const generations = await backupContents();
      // An unreadable data.json makes the copy to .bak.1 fail.
      await chmod(join(dataDir, 'data.json'), 0o000);

      await repository.update(addEntry).catch(() => undefined);
      await chmod(join(dataDir, 'data.json'), 0o000);
      await repository.update(addEntry).catch(() => undefined);

      expect(await backupContents()).toEqual(generations);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'after failed writes the next write rotates every generation once',
    async () => {
      await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
      await writeGenerations(7, yesterday);
      const repository = await openJsonStore({ dataDir, clock });
      const beforeWrites = await currentFile();
      await chmod(join(dataDir, 'data.json'), 0o000);
      await repository.update(addEntry).catch(() => undefined);
      await chmod(join(dataDir, 'data.json'), 0o000);
      await repository.update(addEntry).catch(() => undefined);
      await chmod(join(dataDir, 'data.json'), 0o600);

      await repository.update(addEntry);

      expect(await backupContents()).toEqual({
        'data.json.bak.1': beforeWrites,
        'data.json.bak.2': 'generation 1',
        'data.json.bak.3': 'generation 2',
        'data.json.bak.4': 'generation 3',
        'data.json.bak.5': 'generation 4',
        'data.json.bak.6': 'generation 5',
        'data.json.bak.7': 'generation 6',
      });
    },
  );
});

describe('extra backups (A13)', () => {
  test('a rotation never deletes a before-migration backup', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeGenerations(7, yesterday);
    const extra = 'data.json.before-migration-20250101T000000Z';
    await writeFile(join(dataDir, extra), extra, { mode: 0o600 });
    const repository = await openJsonStore({ dataDir, clock });

    await repository.update(addEntry);

    expect(await readFile(join(dataDir, extra), 'utf8')).toBe(extra);
  });

  test('the extra backup helper copies data.json to data.json.before-migration-<ts> with mode 0600', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    const original = await currentFile();

    const written = await writeExtraBackup(
      dataDir,
      'before-migration',
      new Date('2026-11-20T09:15:30.000Z'),
    );

    const expected = join(
      dataDir,
      'data.json.before-migration-20261120T091530Z',
    );
    expect(written).toBe(expected);
    expect(await readFile(expected, 'utf8')).toBe(original);
    expect(await modeOf(expected)).toBe(0o600);
    expect(await currentFile()).toBe(original);
  });

  // GH-27 AC 12: the before-import backup is retired with FR-26; checked by
  // npm run typecheck.
  test('the migration backup is the only extra backup kind', () => {
    expectTypeOf(writeExtraBackup)
      .parameter(1)
      .toEqualTypeOf<'before-migration'>();
  });
});
