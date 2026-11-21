import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import {
  chmod,
  type FileHandle,
  mkdir,
  open as openFile,
  readdir,
  readFile,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { LoadRefusedError, StorageError } from '../../src/storage/errors.js';
import { openJsonStore } from '../../src/storage/json-store.js';
import type { Repository } from '../../src/domain/ports.js';
import {
  dataFile,
  entry,
  exercise,
  makeTempDir,
  modeOf,
  readDataFile,
  reminder,
  removeTempDir,
  writeDataFile,
} from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';
import {
  clearForeignOwners,
  reportForeignOwner,
} from '../helpers/foreign-owner.js';
import { hasControlCharacter } from '../helpers/text.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const { withForeignOwners } = await import('../helpers/foreign-owner.js');
  return withForeignOwners(await importOriginal<typeof FsPromises>());
});

// The data as the repository hands it out, read-only by the architect's
// decision of review round 1.
type StoredData = ReturnType<Repository['data']>;

const now = new Date('2026-11-20T09:15:30.000Z');
// `<ts>` of `now` in file names: UTC as YYYYMMDDTHHMMSSZ (SPEC §2).
const nowStamp = '20261120T091530Z';

let tempDir: string;
let dataDir: string;
let clock: FakeClock;

beforeEach(async () => {
  // File modes are checked against what the store sets, not the umask.
  process.umask(0o022);
  tempDir = await makeTempDir();
  dataDir = join(tempDir, 'deskreps');
  await mkdir(dataDir, { mode: 0o700 });
  clock = new FakeClock(now);
});

afterEach(async () => {
  vi.restoreAllMocks();
  clearForeignOwners();
  await chmod(dataDir, 0o700).catch(() => undefined);
  await removeTempDir(tempDir);
});

function open(): Promise<Repository> {
  return openJsonStore({ dataDir, clock });
}

// A current daily backup keeps the rotation out of tests about other writes.
async function writeCurrentBackup(): Promise<void> {
  const backup = join(dataDir, 'data.json.bak.1');
  await writeFile(backup, 'yesterday', { mode: 0o600 });
  await utimes(backup, clock.now(), clock.now());
}

function withEntry(
  current: StoredData,
  exerciseId: string,
  at = '2026-11-20T08:00:00.000Z',
): StoredData {
  return {
    ...current,
    entries: [...current.entries, entry(exerciseId, { at })],
  };
}

async function refusal(promise: Promise<unknown>): Promise<Error> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(LoadRefusedError);
  if (!(error instanceof LoadRefusedError)) throw new Error('not refused');
  return error;
}

async function storageFailure(
  promise: Promise<unknown>,
): Promise<StorageError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(StorageError);
  if (!(error instanceof StorageError)) throw new Error('no storage error');
  return error;
}

function isFileHandle(value: unknown): value is FileHandle {
  return typeof value === 'object' && value !== null && 'sync' in value;
}

// A real file system cannot be made to fail an fsync on demand, so every
// flush of a directory handle fails with EIO; a file is still flushed, with
// datasync.
async function failDirectoryFlushes(): Promise<void> {
  const probe = await openFile(dataDir, 'r');
  const prototype: unknown = Object.getPrototypeOf(probe);
  await probe.close();
  if (!isFileHandle(prototype)) throw new Error('no FileHandle prototype');
  vi.spyOn(prototype, 'sync').mockImplementation(async function (
    this: FileHandle,
  ) {
    if ((await this.stat()).isDirectory()) {
      throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    }
    await this.datasync();
  });
}

function isDeeplyFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(isDeeplyFrozen);
}

describe('loading (AC 6–9)', () => {
  test('a valid data file loads as it is on disk', async () => {
    const pushUps = exercise();
    const firedReminder = reminder({
      status: 'done',
      firedAt: now.toISOString(),
    });
    const file = dataFile({
      exercises: [pushUps],
      entries: [entry(pushUps.id, { reminderId: firedReminder.id, sets: 2 })],
      reminders: [firedReminder],
    });
    await writeDataFile(dataDir, file);

    const repository = await open();

    expect(repository.data()).toEqual(file);
  });

  test('a true first run writes the five seed exercises of SPEC §3.1', async () => {
    const repository = await open();

    const written = await readDataFile(dataDir);
    expect(written).toEqual(repository.data());
    const seeded = repository.data();
    expect(seeded.schemaVersion).toBe(1);
    expect(seeded.entries).toEqual([]);
    expect(seeded.reminders).toEqual([]);
    expect(seeded.exercises).toHaveLength(5);
    expect(
      seeded.exercises.map(({ name, category, unit, defaultTarget }) => ({
        name,
        category,
        unit,
        defaultTarget,
      })),
    ).toEqual(
      expect.arrayContaining([
        { name: 'Push-ups', category: 'push', unit: 'reps', defaultTarget: 15 },
        { name: 'Pull-ups', category: 'pull', unit: 'reps', defaultTarget: 5 },
        { name: 'Squats', category: 'legs', unit: 'reps', defaultTarget: 20 },
        { name: 'Plank', category: 'core', unit: 'seconds', defaultTarget: 45 },
        { name: 'Dips', category: 'push', unit: 'reps', defaultTarget: 10 },
      ]),
    );
  });

  test('seed exercises are active, not favorites, not disabled and have no daily goal', async () => {
    const repository = await open();

    for (const seed of repository.data().exercises) {
      expect(seed.active).toBe(true);
      expect(seed.favorite).toBe(false);
      expect(seed.disabled).toBe(false);
      expect(seed.dailyGoal).toBeUndefined();
    }
  });

  test('seed exercises get distinct UUIDs and the clock time as createdAt', async () => {
    const repository = await open();

    const { exercises } = repository.data();
    expect(new Set(exercises.map(({ id }) => id)).size).toBe(5);
    for (const seed of exercises) {
      expect(seed.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(new Date(seed.createdAt)).toEqual(now);
    }
  });

  test('a leftover temp file alone is no backup: the first run still seeds', async () => {
    await writeFile(join(dataDir, `data.json.tmp-${randomUUID()}`), '{', {
      mode: 0o600,
    });

    const repository = await open();

    expect(repository.data().exercises).toHaveLength(5);
  });

  // GH-27 AC 12: the before-import backup is retired (SPEC A13, §3.5).
  test('a retired before-import file alone is no backup: the first run still seeds', async () => {
    await writeFile(
      join(dataDir, 'data.json.before-import-20261101T080000Z'),
      'kept',
      { mode: 0o600 },
    );

    const repository = await open();

    expect(repository.data().exercises).toHaveLength(5);
  });

  test.each([
    'data.json.bak.1',
    'data.json.bak.4',
    'data.json.before-migration-20261101T080000Z',
    'data.json.invalid-20261101T080000Z',
  ])(
    'a missing data file while %s exists refuses with the restore line and never seeds',
    async (leftover) => {
      await writeFile(join(dataDir, leftover), 'kept', { mode: 0o600 });

      const error = await refusal(open());

      expect(error.message).toBe(
        `data.json is missing but backups exist in ${dataDir}; restore one with cp ${dataDir}/data.json.bak.1 ${dataDir}/data.json`,
      );
      expect((await readdir(dataDir)).sort()).toEqual([leftover]);
      expect(await readFile(join(dataDir, leftover), 'utf8')).toBe('kept');
    },
  );

  test('an unparsable data file is set aside as data.json.invalid-<ts> with mode 0600', async () => {
    await writeFile(join(dataDir, 'data.json'), '{"schemaVersion": 1,', {
      mode: 0o644,
    });

    await refusal(open());

    const setAside = join(dataDir, `data.json.invalid-${nowStamp}`);
    expect(await readFile(setAside, 'utf8')).toBe('{"schemaVersion": 1,');
    expect(await modeOf(setAside)).toBe(0o600);
    expect(await readdir(dataDir)).not.toContain('data.json');
  });

  test('refusing an unparsable file names the set-aside file and the restore command in one line', async () => {
    await writeFile(join(dataDir, 'data.json'), '{"note": "SECRET-NOTE"', {
      mode: 0o600,
    });

    const error = await refusal(open());

    expect(error.message).not.toContain('\n');
    expect(error.message).toContain(`data.json.invalid-${nowStamp}`);
    expect(error.message).toContain(
      `cp ${dataDir}/data.json.bak.1 ${dataDir}/data.json`,
    );
    expect(error.message).not.toContain('SECRET-NOTE');
  });

  test('a data file failing the schema is set aside, and the refusal names the first failing field by path, never its value', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, {
      ...dataFile({ exercises: [pushUps] }),
      entries: [{ ...entry(pushUps.id), note: 'SECRET-NOTE\u001b[31m' }],
    });

    const error = await refusal(open());

    expect(error.message).not.toContain('\n');
    expect(error.message).toContain(`data.json.invalid-${nowStamp}`);
    expect(error.message).toContain('entries.0.note');
    expect(error.message).toContain(
      `cp ${dataDir}/data.json.bak.1 ${dataDir}/data.json`,
    );
    expect(error.message).not.toContain('SECRET-NOTE');
    expect(await readdir(dataDir)).toContain(`data.json.invalid-${nowStamp}`);
    expect(await readdir(dataDir)).not.toContain('data.json');
  });

  test('a data file without schemaVersion is invalid and set aside', async () => {
    await writeDataFile(dataDir, { exercises: [], entries: [], reminders: [] });

    const error = await refusal(open());

    expect(error.message).toContain('schemaVersion');
    expect(await readdir(dataDir)).toContain(`data.json.invalid-${nowStamp}`);
  });

  test('only the 5 newest set-aside files are kept; backups are never deleted', async () => {
    const older = [
      'data.json.invalid-20261101T000000Z',
      'data.json.invalid-20261102T000000Z',
      'data.json.invalid-20261103T000000Z',
      'data.json.invalid-20261104T000000Z',
      'data.json.invalid-20261105T000000Z',
    ];
    const backups = [
      'data.json.bak.1',
      'data.json.before-migration-20250101T000000Z',
    ];
    for (const name of [...older, ...backups]) {
      await writeFile(join(dataDir, name), name, { mode: 0o600 });
    }
    await writeFile(join(dataDir, 'data.json'), 'not json', { mode: 0o600 });

    await refusal(open());

    expect((await readdir(dataDir)).sort()).toEqual(
      [
        ...backups,
        'data.json.invalid-20261102T000000Z',
        'data.json.invalid-20261103T000000Z',
        'data.json.invalid-20261104T000000Z',
        'data.json.invalid-20261105T000000Z',
        `data.json.invalid-${nowStamp}`,
      ].sort(),
    );
  });

  test('after the clock was set back, the file just set aside is kept although older set-aside files carry later stamps', async () => {
    const later = [
      'data.json.invalid-20271101T000000Z',
      'data.json.invalid-20271102T000000Z',
      'data.json.invalid-20271103T000000Z',
      'data.json.invalid-20271104T000000Z',
      'data.json.invalid-20271105T000000Z',
    ];
    for (const name of later) {
      await writeFile(join(dataDir, name), name, { mode: 0o600 });
    }
    await writeFile(join(dataDir, 'data.json'), 'latest data', {
      mode: 0o600,
    });

    await refusal(open());

    const setAside = (await readdir(dataDir)).filter((name) =>
      name.startsWith('data.json.invalid-'),
    );
    expect(setAside).toHaveLength(5);
    expect(
      await readFile(join(dataDir, `data.json.invalid-${nowStamp}`), 'utf8'),
    ).toBe('latest data');
  });

  test('a set-aside in the same second as an earlier one never overwrites it', async () => {
    const earlier = join(dataDir, `data.json.invalid-${nowStamp}`);
    await writeFile(earlier, 'earlier data', { mode: 0o600 });
    await writeFile(join(dataDir, 'data.json'), 'later data', { mode: 0o600 });

    await refusal(open());

    expect(await readFile(earlier, 'utf8')).toBe('earlier data');
    const kept: string[] = [];
    for (const name of await readdir(dataDir)) {
      kept.push(await readFile(join(dataDir, name), 'utf8'));
    }
    expect(kept).toContain('later data');
  });

  test('an unknown key with control characters is named escaped, in one line', async () => {
    await writeDataFile(dataDir, {
      ...dataFile(),
      ['bad\u001b[31m\u0007\nkey\u007f\u009b']: 1,
    });

    const error = await refusal(open());

    expect(hasControlCharacter(error.message)).toBe(false);
    expect(error.message).toContain('bad');
    expect(error.message).toContain('key');
  });

  test('a very long unknown key is cut short in the refusal', async () => {
    await writeDataFile(dataDir, { ...dataFile(), ['k'.repeat(200_000)]: 1 });

    const error = await refusal(open());

    expect(error.message).toContain('kkkk');
    expect(error.message.length).toBeLessThan(1_000);
  });

  test('a newer schemaVersion refuses with the update line and leaves the file untouched', async () => {
    const newer = JSON.stringify({ ...dataFile(), schemaVersion: 2 });
    await writeFile(join(dataDir, 'data.json'), newer, { mode: 0o600 });

    const error = await refusal(open());

    expect(error.message).toBe(
      'data.json is from a newer DeskReps (schema 2); update DeskReps',
    );
    expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(newer);
    expect(await readdir(dataDir)).toEqual(['data.json']);
  });

  test('a newer schemaVersion with content invalid for v1 refuses as newer, not as invalid', async () => {
    const newer = JSON.stringify({ schemaVersion: 3, workouts: 'v3 shape' });
    await writeFile(join(dataDir, 'data.json'), newer, { mode: 0o600 });

    const error = await refusal(open());

    expect(error.message).toBe(
      'data.json is from a newer DeskReps (schema 3); update DeskReps',
    );
    expect(await readdir(dataDir)).toEqual(['data.json']);
  });
});

describe('writing (AC 3, 4)', () => {
  test('an update is written to data.json and becomes the current data', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeCurrentBackup();
    const repository = await open();

    const updated = await repository.update((current) =>
      withEntry(current, pushUps.id),
    );

    expect(updated.entries).toHaveLength(1);
    expect(repository.data()).toEqual(updated);
    expect(await readDataFile(dataDir)).toEqual(updated);
  });

  test('the written data file has mode 0600 and no temp file is left behind', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeCurrentBackup();
    const repository = await open();

    await repository.update((current) => withEntry(current, pushUps.id));

    expect(await modeOf(join(dataDir, 'data.json'))).toBe(0o600);
    expect(
      (await readdir(dataDir)).filter((name) => name.includes('.tmp')),
    ).toEqual([]);
  });

  test('a write goes through a temp file data.json.tmp-<uuid> in the data directory', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeCurrentBackup();
    const repository = await open();
    const seen: string[] = [];
    const watcher = watch(dataDir);
    // inotify reports events in order: once the marker shows, every event of
    // the write before it has been seen.
    const markerSeen = new Promise<void>((resolve) => {
      watcher.on('change', (_event, filename) => {
        if (filename === 'zz-marker') resolve();
        else if (typeof filename === 'string') seen.push(filename);
      });
    });

    await repository.update((current) => withEntry(current, pushUps.id));
    await writeFile(join(dataDir, 'zz-marker'), '');
    await markerSeen;
    watcher.close();

    expect(seen).toContainEqual(
      expect.stringMatching(
        /^data\.json\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      ),
    );
  });

  test('a temp file left by a crash never blocks a later write', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeCurrentBackup();
    await writeFile(join(dataDir, `data.json.tmp-${randomUUID()}`), '{"half', {
      mode: 0o400,
    });
    const repository = await open();

    const updated = await repository.update((current) =>
      withEntry(current, pushUps.id),
    );

    expect(await readDataFile(dataDir)).toEqual(updated);
  });

  test('concurrent updates are serialized: none is lost and each sees the one before', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeCurrentBackup();
    const repository = await open();

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        repository.update((current) => withEntry(current, pushUps.id)),
      ),
    );

    expect(
      results.map(({ entries }) => entries.length).sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(repository.data().entries).toHaveLength(20);
    const written = await readDataFile(dataDir);
    expect(written).toEqual(repository.data());
  });

  test.skipIf(process.getuid?.() === 0)(
    'a failed write rejects with storage_error and changes neither data.json nor the current data',
    async () => {
      const pushUps = exercise();
      const file = dataFile({ exercises: [pushUps] });
      await writeDataFile(dataDir, file);
      await writeCurrentBackup();
      const repository = await open();
      const before = await readFile(join(dataDir, 'data.json'), 'utf8');
      await chmod(dataDir, 0o500);

      const error = await storageFailure(
        repository.update((current) => withEntry(current, pushUps.id)),
      );

      expect(error.code).toBe('storage_error');
      await chmod(dataDir, 0o700);
      expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(before);
      expect(repository.data()).toEqual(file);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'after a failed write the next write succeeds without the failed change',
    async () => {
      const pushUps = exercise();
      await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
      await writeCurrentBackup();
      const repository = await open();
      await chmod(dataDir, 0o500);
      await storageFailure(
        repository.update((current) =>
          withEntry(current, pushUps.id, '2026-11-20T07:00:00.000Z'),
        ),
      );
      await chmod(dataDir, 0o700);

      await repository.update((current) =>
        withEntry(current, pushUps.id, '2026-11-20T08:00:00.000Z'),
      );

      expect(repository.data().entries.map(({ at }) => at)).toEqual([
        '2026-11-20T08:00:00.000Z',
      ]);
      expect(await readDataFile(dataDir)).toEqual(repository.data());
    },
  );
  test('a directory flush failing after the rename still counts as written', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeCurrentBackup();
    const repository = await open();
    await failDirectoryFlushes();

    const updated = await repository.update((current) =>
      withEntry(current, pushUps.id),
    );

    expect(updated.entries).toHaveLength(1);
    expect(repository.data()).toEqual(updated);
    expect(await readDataFile(dataDir)).toEqual(updated);
  });
});

describe('count limits (AC 5)', () => {
  function exercises(count: number) {
    return Array.from({ length: count }, (_, index) =>
      exercise({ name: `Exercise ${String(index)}` }),
    );
  }

  test('a write that would exceed 500 exercises is refused with limit_reached and changes nothing', async () => {
    const file = dataFile({ exercises: exercises(500) });
    await writeDataFile(dataDir, file);
    await writeCurrentBackup();
    const repository = await open();
    const before = await readFile(join(dataDir, 'data.json'), 'utf8');

    const error = await storageFailure(
      repository.update((current) => ({
        ...current,
        exercises: [...current.exercises, exercise({ name: 'One too many' })],
      })),
    );

    expect(error.code).toBe('limit_reached');
    expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(before);
    expect(repository.data()).toEqual(file);
  });

  test('a write that reaches exactly 500 exercises is accepted', async () => {
    await writeDataFile(dataDir, dataFile({ exercises: exercises(499) }));
    await writeCurrentBackup();
    const repository = await open();

    const updated = await repository.update((current) => ({
      ...current,
      exercises: [...current.exercises, exercise({ name: 'The last one' })],
    }));

    expect(updated.exercises).toHaveLength(500);
    expect(await readDataFile(dataDir)).toEqual(updated);
  });

  test('a write that would exceed 50 000 entries is refused with limit_reached and changes nothing', async () => {
    const pushUps = exercise();
    const file = dataFile({
      exercises: [pushUps],
      entries: Array.from({ length: 50_000 }, () => entry(pushUps.id)),
    });
    await writeDataFile(dataDir, file);
    await writeCurrentBackup();
    const repository = await open();
    const before = await readFile(join(dataDir, 'data.json'), 'utf8');

    const error = await storageFailure(
      repository.update((current) => withEntry(current, pushUps.id)),
    );

    expect(error.code).toBe('limit_reached');
    expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(before);
    expect(repository.data().entries).toHaveLength(50_000);
  }, 60_000);

  test('a write that would exceed 50 000 reminders is refused with limit_reached and changes nothing', async () => {
    const file = dataFile({
      reminders: Array.from({ length: 50_000 }, () => reminder()),
    });
    await writeDataFile(dataDir, file);
    await writeCurrentBackup();
    const repository = await open();
    const before = await readFile(join(dataDir, 'data.json'), 'utf8');

    const error = await storageFailure(
      repository.update((current) => ({
        ...current,
        reminders: [...current.reminders, reminder()],
      })),
    );

    expect(error.code).toBe('limit_reached');
    expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(before);
    expect(repository.data().reminders).toHaveLength(50_000);
  }, 60_000);

  test.skipIf(process.getuid?.() === 0)(
    'a write over the limit to an unwritable folder answers limit_reached: it never reaches the disk',
    async () => {
      await writeDataFile(dataDir, dataFile({ exercises: exercises(500) }));
      await writeCurrentBackup();
      const repository = await open();
      await chmod(dataDir, 0o500);

      const error = await storageFailure(
        repository.update((current) => ({
          ...current,
          exercises: [...current.exercises, exercise({ name: 'One too many' })],
        })),
      );

      expect(error.code).toBe('limit_reached');
    },
  );
});

describe('file modes and ownership (AC 16)', () => {
  test('a missing data directory is created with mode 0700', async () => {
    const freshDir = join(tempDir, 'share', 'deskreps');
    await mkdir(join(tempDir, 'share'), { mode: 0o755 });

    await openJsonStore({ dataDir: freshDir, clock });

    expect(await modeOf(freshDir)).toBe(0o700);
    expect(await modeOf(join(freshDir, 'data.json'))).toBe(0o600);
  });

  test('a looser data directory mode is tightened to 0700', async () => {
    await chmod(dataDir, 0o755);

    await open();

    expect(await modeOf(dataDir)).toBe(0o700);
  });

  test.each([
    'data.json',
    'data.json.bak.1',
    'data.json.before-migration-20261101T080000Z',
  ])('a looser mode on %s is tightened to 0600', async (name) => {
    await writeDataFile(dataDir, dataFile({ exercises: [exercise()] }));
    if (name !== 'data.json') {
      await writeFile(join(dataDir, name), 'backup', { mode: 0o600 });
    }
    await chmod(join(dataDir, name), 0o644);

    await open();

    expect(await modeOf(join(dataDir, name))).toBe(0o600);
  });

  test('a data directory owned by another user refuses and nothing is written', async () => {
    const ownUid = process.getuid?.() ?? 0;
    vi.spyOn(process, 'getuid').mockReturnValue(ownUid + 1);

    await refusal(open());

    expect(await readdir(dataDir)).toEqual([]);
  });

  test.each(['data.json.bak.3', 'data.json.before-migration-20261101T080000Z'])(
    'a symlink named %s is not followed: its target keeps its mode',
    async (name) => {
      await writeDataFile(dataDir, dataFile({ exercises: [exercise()] }));
      const target = join(tempDir, 'elsewhere.txt');
      await writeFile(target, 'not the daemon', { mode: 0o644 });
      await symlink(target, join(dataDir, name));

      await open().catch(() => undefined);

      expect(await modeOf(target)).toBe(0o644);
      expect(await readFile(target, 'utf8')).toBe('not the daemon');
    },
  );

  test.each(['data.json', 'data.json.bak.1'])(
    '%s owned by another user refuses and data.json stays as it was',
    async (name) => {
      await writeDataFile(dataDir, dataFile({ exercises: [exercise()] }));
      if (name !== 'data.json') {
        await writeFile(join(dataDir, name), 'backup', { mode: 0o600 });
      }
      const before = await readFile(join(dataDir, 'data.json'), 'utf8');
      reportForeignOwner(join(dataDir, name));

      await refusal(open());

      expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(before);
    },
  );
});

describe('read-only data (review round 1)', () => {
  test('data() hands out deeply frozen data that refuses changes', async () => {
    const pushUps = exercise();
    const reminderForEntry = reminder({ status: 'done' });
    await writeDataFile(
      dataDir,
      dataFile({
        exercises: [pushUps],
        entries: [entry(pushUps.id, { reminderId: reminderForEntry.id })],
        reminders: [reminderForEntry],
      }),
    );

    const repository = await open();

    const stored = repository.data();
    expect(isDeeplyFrozen(stored)).toBe(true);
    for (const storedExercise of stored.exercises) {
      expect(() => {
        // @ts-expect-error the repository hands out read-only data
        storedExercise.name = 'Renamed';
      }).toThrow(TypeError);
    }
    expect(repository.data().exercises[0]?.name).toBe(pushUps.name);
  });

  test('data() is still frozen after an update', async () => {
    const pushUps = exercise();
    await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));
    await writeCurrentBackup();
    const repository = await open();

    await repository.update((current) => withEntry(current, pushUps.id));

    expect(isDeeplyFrozen(repository.data())).toBe(true);
  });

  test('the value passed to change() is deeply frozen', async () => {
    const pushUps = exercise();
    await writeDataFile(
      dataDir,
      dataFile({ exercises: [pushUps], entries: [entry(pushUps.id)] }),
    );
    await writeCurrentBackup();
    const repository = await open();
    const seen: unknown[] = [];

    await repository.update((current) => {
      seen.push(current);
      return withEntry(current, pushUps.id);
    });

    expect(seen).toHaveLength(1);
    expect(isDeeplyFrozen(seen[0])).toBe(true);
  });

  test('a change that edits the current data in place is refused and changes neither the data nor data.json', async () => {
    const pushUps = exercise();
    const file = dataFile({ exercises: [pushUps] });
    await writeDataFile(dataDir, file);
    await writeCurrentBackup();
    const repository = await open();
    const before = await readFile(join(dataDir, 'data.json'), 'utf8');

    await expect(
      repository.update((current) => {
        // @ts-expect-error the value passed to change() is read-only
        current.entries = [...current.entries, entry(pushUps.id)];
        return current;
      }),
    ).rejects.toThrow();

    expect(repository.data()).toEqual(file);
    expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(before);
  });
});
