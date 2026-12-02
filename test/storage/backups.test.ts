import {
  chmod,
  mkdir,
  readdir,
  readFile,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import type { Repository } from '../../src/domain/ports.js';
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

// SPEC §3.5 daily backup (G17, A46, A48), GH-51 AC 4: one data.json.bak, no
// rotation. Days are local, so the times below are built from local date
// parts and hold in any time zone. They lie away from the real date, so the
// day rule can only follow the injected clock.
const today = new Date(2030, 5, 12, 12, 0, 0);
const earlierToday = new Date(2030, 5, 12, 0, 30, 0);
const yesterday = new Date(2030, 5, 11, 12, 0, 0);
const tomorrow = new Date(2030, 5, 13, 9, 0, 0);

// Files earlier versions wrote; GH-51 AC 7 leaves them alone.
const OLD_FILES = [
  'data.json.bak.1',
  'data.json.bak.2',
  'data.json.bak.7',
  'data.json.before-migration-20250101T000000Z',
  'data.json.invalid-20250101T000000Z',
];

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

function backupPath(): string {
  return join(dataDir, 'data.json.bak');
}

async function writeBackup(modified: Date): Promise<void> {
  await writeFile(backupPath(), 'earlier backup', { mode: 0o600 });
  await utimes(backupPath(), modified, modified);
}

async function backup(): Promise<string> {
  return readFile(backupPath(), 'utf8');
}

async function currentFile(): Promise<string> {
  return readFile(join(dataDir, 'data.json'), 'utf8');
}

async function backupFiles(): Promise<string[]> {
  return (await readdir(dataDir))
    .filter((name) => name.startsWith('data.json.bak'))
    .sort();
}

describe('daily backup (GH-51 AC 4)', () => {
  test('a missing data.json.bak is taken from data.json before the write', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect(await backupFiles()).toEqual(['data.json.bak']);
    expect(await backup()).toBe(beforeWrite);
  });

  test('a backup from yesterday is replaced by data.json as it was before the write', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeBackup(yesterday);
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect(await backupFiles()).toEqual(['data.json.bak']);
    expect(await backup()).toBe(beforeWrite);
  });

  test('a backup from late yesterday is replaced just after local midnight', async () => {
    clock.set(new Date(2030, 5, 12, 0, 1, 0));
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeBackup(new Date(2030, 5, 11, 23, 59, 0));
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect(await backup()).toBe(beforeWrite);
  });

  test('a backup from earlier today is kept as it is', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeBackup(earlierToday);
    const repository = await openJsonStore({ dataDir, clock });

    await repository.update(addEntry);

    expect(await backup()).toBe('earlier backup');
  });

  test('a backup dated on a later day than today (clock set back) is replaced', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeBackup(tomorrow);
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect(await backup()).toBe(beforeWrite);
  });

  test('several writes and restarts in one day take the backup only once', async () => {
    clock.set(new Date(2030, 5, 12, 9, 0, 0));
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeBackup(yesterday);
    const morning = await openJsonStore({ dataDir, clock });
    const beforeFirstWrite = await currentFile();
    await morning.update(addEntry);
    await morning.update(addEntry);

    clock.set(new Date(2030, 5, 12, 15, 0, 0));
    const afternoon = await openJsonStore({ dataDir, clock });
    await afternoon.update(addEntry);

    expect(await backup()).toBe(beforeFirstWrite);
  });

  test('the first-run seed write takes no backup; the next write takes the first one', async () => {
    const repository = await openJsonStore({ dataDir, clock });

    expect(await backupFiles()).toEqual([]);
    const seeded = await currentFile();

    await repository.update((current) => ({
      ...current,
      exercises: current.exercises.map((seed) => ({ ...seed, favorite: true })),
    }));

    expect(await backupFiles()).toEqual(['data.json.bak']);
    expect(await backup()).toBe(seeded);
  });

  test('the backup is written with mode 0600', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    const repository = await openJsonStore({ dataDir, clock });

    await repository.update(addEntry);

    expect(await modeOf(backupPath())).toBe(0o600);
  });

  test('the backup leaves no temp file behind', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeBackup(yesterday);
    const repository = await openJsonStore({ dataDir, clock });

    await repository.update(addEntry);

    expect(
      (await readdir(dataDir)).filter((name) => name.includes('.tmp')),
    ).toEqual([]);
  });

  test('there is no rotation: files from earlier versions are neither moved, changed nor added to', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    for (const name of OLD_FILES) {
      await writeFile(join(dataDir, name), name, { mode: 0o600 });
      await utimes(join(dataDir, name), yesterday, yesterday);
    }
    const repository = await openJsonStore({ dataDir, clock });
    const beforeWrite = await currentFile();

    await repository.update(addEntry);

    expect((await readdir(dataDir)).sort()).toEqual(
      ['data.json', 'data.json.bak', ...OLD_FILES].sort(),
    );
    for (const name of OLD_FILES) {
      expect(await readFile(join(dataDir, name), 'utf8')).toBe(name);
    }
    expect(await backup()).toBe(beforeWrite);
  });

  test.skipIf(process.getuid?.() === 0)(
    'a failed copy leaves the old data.json.bak and data.json as they were (A48)',
    async () => {
      await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
      await writeBackup(yesterday);
      const repository = await openJsonStore({ dataDir, clock });
      const beforeWrite = await currentFile();
      // An unreadable data.json makes the copy to data.json.bak fail.
      await chmod(join(dataDir, 'data.json'), 0o000);

      await repository.update(addEntry).catch(() => undefined);
      await chmod(join(dataDir, 'data.json'), 0o600);

      expect(await backup()).toBe('earlier backup');
      expect(await currentFile()).toBe(beforeWrite);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'after a failed copy the next write takes the backup',
    async () => {
      await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
      await writeBackup(yesterday);
      const repository = await openJsonStore({ dataDir, clock });
      const beforeWrites = await currentFile();
      await chmod(join(dataDir, 'data.json'), 0o000);
      await repository.update(addEntry).catch(() => undefined);
      await chmod(join(dataDir, 'data.json'), 0o600);

      await repository.update(addEntry);

      expect(await backup()).toBe(beforeWrites);
    },
  );
});
