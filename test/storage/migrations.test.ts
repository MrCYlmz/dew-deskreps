import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';

import { LoadRefusedError } from '../../src/storage/errors.js';
import { openJsonStore } from '../../src/storage/json-store.js';
import { MIGRATIONS, type Migration } from '../../src/storage/migrations.js';
import {
  dataFile,
  entry,
  exercise,
  makeTempDir,
  modeOf,
  readDataFile,
  removeTempDir,
  writeDataFile,
} from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';

// SPEC §3.5 migrations (G18). v1 has no real step yet, so the framework runs
// with test steps that lead from invented older versions up to v1.

const now = new Date('2026-11-20T09:15:30.000Z');
const backupName = 'data.json.before-migration-20261120T091530Z';

let tempDir: string;
let dataDir: string;
const clock = new FakeClock(now);
const pushUps = exercise();
const pushUpsEntry = entry(pushUps.id);

// Version 0 called the entries `logs`.
const VersionZeroSchema = z.looseObject({
  schemaVersion: z.literal(0),
  logs: z.array(z.unknown()),
});
const renameLogsToEntries: Migration = {
  from: 0,
  up(file) {
    const { logs, ...rest } = VersionZeroSchema.parse(file);
    return { ...rest, schemaVersion: 1, entries: logs };
  },
};

// Version -1 kept exercises under `workouts`.
const VersionMinusOneSchema = z.looseObject({
  schemaVersion: z.literal(-1),
  workouts: z.array(z.unknown()),
});
const renameWorkoutsToExercises: Migration = {
  from: -1,
  up(file) {
    const { workouts, ...rest } = VersionMinusOneSchema.parse(file);
    return { ...rest, schemaVersion: 0, exercises: workouts };
  },
};

const versionZeroFile = {
  schemaVersion: 0,
  exercises: [pushUps],
  logs: [pushUpsEntry],
  reminders: [],
};

async function refusal(promise: Promise<unknown>): Promise<Error> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(LoadRefusedError);
  if (!(error instanceof LoadRefusedError)) throw new Error('not refused');
  return error;
}

beforeEach(async () => {
  process.umask(0o022);
  tempDir = await makeTempDir();
  dataDir = join(tempDir, 'deskreps');
  await mkdir(dataDir, { mode: 0o700 });
});

afterEach(async () => {
  await removeTempDir(tempDir);
});

test('v1 ships without migration steps', () => {
  expect(MIGRATIONS).toEqual([]);
});

test('an older file is migrated, validated and written as the current version', async () => {
  await writeDataFile(dataDir, versionZeroFile);

  const repository = await openJsonStore({
    dataDir,
    clock,
    migrations: [renameLogsToEntries],
  });

  const migrated = dataFile({ exercises: [pushUps], entries: [pushUpsEntry] });
  expect(repository.data()).toEqual(migrated);
  expect(await readDataFile(dataDir)).toEqual(migrated);
});

test('before migrating, the original file is copied to data.json.before-migration-<ts> with mode 0600', async () => {
  const original = JSON.stringify(versionZeroFile);
  await writeFile(join(dataDir, 'data.json'), original, { mode: 0o600 });

  await openJsonStore({ dataDir, clock, migrations: [renameLogsToEntries] });

  expect(await readFile(join(dataDir, backupName), 'utf8')).toBe(original);
  expect(await modeOf(join(dataDir, backupName))).toBe(0o600);
});

test('every step from the file version up runs in order', async () => {
  await writeDataFile(dataDir, {
    schemaVersion: -1,
    workouts: [pushUps],
    logs: [pushUpsEntry],
    reminders: [],
  });

  const repository = await openJsonStore({
    dataDir,
    clock,
    migrations: [renameWorkoutsToExercises, renameLogsToEntries],
  });

  expect(repository.data()).toEqual(
    dataFile({ exercises: [pushUps], entries: [pushUpsEntry] }),
  );
});

test('steps below the file version do not run', async () => {
  const failingStep: Migration = {
    from: -1,
    up() {
      throw new Error('step below the file version ran');
    },
  };
  await writeDataFile(dataDir, versionZeroFile);

  const repository = await openJsonStore({
    dataDir,
    clock,
    migrations: [failingStep, renameLogsToEntries],
  });

  expect(repository.data().entries).toEqual([pushUpsEntry]);
});

test('a current file runs no step and gets no before-migration backup', async () => {
  const failingStep: Migration = {
    from: 0,
    up() {
      throw new Error('step ran on a current file');
    },
  };
  await writeDataFile(dataDir, dataFile({ exercises: [pushUps] }));

  await openJsonStore({ dataDir, clock, migrations: [failingStep] });

  expect(
    (await readdir(dataDir)).filter((name) =>
      name.includes('before-migration'),
    ),
  ).toEqual([]);
});

test('a migrated file that fails validation is set aside as data.json.invalid-<ts> and loading refuses', async () => {
  const original = JSON.stringify({ ...versionZeroFile, exercises: 'broken' });
  await writeFile(join(dataDir, 'data.json'), original, { mode: 0o600 });

  const error = await refusal(
    openJsonStore({ dataDir, clock, migrations: [renameLogsToEntries] }),
  );

  const setAside = 'data.json.invalid-20261120T091530Z';
  expect(await readFile(join(dataDir, setAside), 'utf8')).toBe(original);
  expect(await modeOf(join(dataDir, setAside))).toBe(0o600);
  expect(await readdir(dataDir)).not.toContain('data.json');
  expect(error.message).not.toContain('\n');
  expect(error.message).toContain(setAside);
  expect(error.message).toContain('exercises');
  expect(error.message).toContain(
    `cp ${dataDir}/data.json.bak.1 ${dataDir}/data.json`,
  );
});

test('a migrated file that fails validation keeps its before-migration backup', async () => {
  const original = JSON.stringify({ ...versionZeroFile, exercises: 'broken' });
  await writeFile(join(dataDir, 'data.json'), original, { mode: 0o600 });

  await refusal(
    openJsonStore({ dataDir, clock, migrations: [renameLogsToEntries] }),
  );

  expect(await readFile(join(dataDir, backupName), 'utf8')).toBe(original);
});

test('an older schemaVersion with no migration step refuses in one line naming the version', async () => {
  await writeDataFile(dataDir, versionZeroFile);

  const error = await refusal(openJsonStore({ dataDir, clock }));

  expect(error.message).not.toContain('\n');
  expect(error.message).toContain('schema 0');
});

test('an older schemaVersion whose own step is missing refuses, even when later steps exist', async () => {
  await writeDataFile(dataDir, {
    schemaVersion: -1,
    workouts: [pushUps],
    logs: [pushUpsEntry],
    reminders: [],
  });

  const error = await refusal(
    openJsonStore({ dataDir, clock, migrations: [renameLogsToEntries] }),
  );

  expect(error.message).toContain('schema -1');
});

test('an existing before-migration backup of the same second refuses and is kept, data.json untouched', async () => {
  const original = JSON.stringify(versionZeroFile);
  await writeFile(join(dataDir, 'data.json'), original, { mode: 0o600 });
  await writeFile(join(dataDir, backupName), 'earlier backup', { mode: 0o600 });

  await refusal(
    openJsonStore({ dataDir, clock, migrations: [renameLogsToEntries] }),
  );

  expect(await readFile(join(dataDir, backupName), 'utf8')).toBe(
    'earlier backup',
  );
  expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(original);
});
