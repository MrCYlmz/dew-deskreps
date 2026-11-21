import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { join } from 'node:path';

import type { z } from 'zod';

import { SET_ASIDE_INVALID_FILES } from '../config.js';
import type { Clock, Repository } from '../domain/ports.js';
import {
  DATA_SCHEMA_VERSION,
  DataFileSchema,
  MAX_ENTRIES,
  MAX_EXERCISES,
  MAX_REMINDERS,
  type DataFile,
  type Exercise,
} from '../domain/types.js';
import { DATA_FILE, rotateDailyBackups, writeExtraBackup } from './backups.js';
import { LoadRefusedError, StorageError } from './errors.js';
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  claimPrivate,
  fileStamp,
  isErrorCode,
  writeFileAtomic,
} from './files.js';
import { issuePath, plainIssueMessage } from './issues.js';
import { MIGRATIONS, type Migration } from './migrations.js';

export interface JsonStoreOptions {
  dataDir: string;
  clock: Clock;
  migrations?: readonly Migration[];
}

// SPEC §3.1 seed exercises, written on a true first run only.
const SEED_EXERCISES: Pick<
  Exercise,
  'name' | 'unit' | 'category' | 'defaultTarget'
>[] = [
  { name: 'Push-ups', unit: 'reps', category: 'push', defaultTarget: 15 },
  { name: 'Pull-ups', unit: 'reps', category: 'pull', defaultTarget: 5 },
  { name: 'Squats', unit: 'reps', category: 'legs', defaultTarget: 20 },
  { name: 'Plank', unit: 'seconds', category: 'core', defaultTarget: 45 },
  { name: 'Dips', unit: 'reps', category: 'push', defaultTarget: 10 },
];

// Any of these means the user had data here: a missing data.json is then
// never a first run (§3.5).
const LEFTOVER_FILE = new RegExp(
  `^${escapeDots(DATA_FILE)}\\.(bak\\.\\d+|before-import-.*|before-migration-.*|invalid-.*)$`,
);
const SET_ASIDE_FILE = new RegExp(
  `^${escapeDots(DATA_FILE)}\\.invalid-\\d{8}T\\d{6}Z(-\\d+)?$`,
);

function escapeDots(name: string): string {
  return name.replaceAll('.', '\\.');
}

export async function openJsonStore({
  dataDir,
  clock,
  migrations = MIGRATIONS,
}: JsonStoreOptions): Promise<Repository> {
  try {
    await claimDataDirectory(dataDir);
    return createRepository(
      dataDir,
      clock,
      await loadDataFile(dataDir, clock, migrations),
    );
  } catch (error) {
    if (error instanceof LoadRefusedError) throw error;
    if (error instanceof Error && 'code' in error) {
      throw new LoadRefusedError(
        `cannot use the data folder ${dataDir}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
}

// SR-14: creates a missing folder, refuses one owned by another user and
// tightens looser modes on the folder and the daemon's own files in it. A
// symlink in the folder is not the daemon's file: chmod would change its
// target.
async function claimDataDirectory(dataDir: string): Promise<void> {
  await mkdir(dataDir, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  await claimPrivate(dataDir, await stat(dataDir), PRIVATE_DIRECTORY_MODE);
  for (const name of await readdir(dataDir)) {
    if (!name.startsWith(DATA_FILE)) continue;
    const path = join(dataDir, name);
    const stats = await lstat(path);
    if (stats.isFile()) await claimPrivate(path, stats, PRIVATE_FILE_MODE);
  }
}

async function loadDataFile(
  dataDir: string,
  clock: Clock,
  migrations: readonly Migration[],
): Promise<DataFile> {
  const dataPath = join(dataDir, DATA_FILE);
  let text: string;
  try {
    text = await readFile(dataPath, 'utf8');
  } catch (error) {
    if (!isErrorCode(error, 'ENOENT')) throw error;
    return seedFirstRun(dataDir, clock);
  }

  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    // The parser's message quotes the file's content (A57).
    throw await setAside(dataDir, clock, 'it is not valid JSON');
  }

  const version = schemaVersionOf(stored);
  if (version !== undefined && version > DATA_SCHEMA_VERSION) {
    throw new LoadRefusedError(
      `${DATA_FILE} is from a newer DeskReps (schema ${String(version)}); update DeskReps`,
    );
  }
  const steps =
    version !== undefined && version < DATA_SCHEMA_VERSION
      ? migrationSteps(version, migrations)
      : [];

  let current = stored;
  if (steps.length > 0) {
    await writeExtraBackup(dataDir, 'before-migration', clock.now());
    try {
      for (const step of steps) current = step.up(current);
    } catch {
      throw await setAside(
        dataDir,
        clock,
        `the migration from schema ${String(version)} failed on it`,
      );
    }
  }

  const result = DataFileSchema.safeParse(current, {
    error: plainIssueMessage,
  });
  if (!result.success) {
    throw await setAside(dataDir, clock, describeIssue(result.error));
  }
  if (steps.length > 0) {
    await rotateDailyBackups(dataDir, clock.now());
    await writeDataFile(dataPath, result.data);
  }
  return result.data;
}

function schemaVersionOf(stored: unknown): number | undefined {
  if (typeof stored !== 'object' || stored === null) return undefined;
  if (!('schemaVersion' in stored)) return undefined;
  const { schemaVersion } = stored;
  return Number.isInteger(schemaVersion) && typeof schemaVersion === 'number'
    ? schemaVersion
    : undefined;
}

// Every step from the file's version up to the current one, in order; the
// file is left untouched when one of them is missing.
function migrationSteps(
  version: number,
  migrations: readonly Migration[],
): Migration[] {
  const steps: Migration[] = [];
  for (let from = version; from < DATA_SCHEMA_VERSION; from++) {
    const step = migrations.find((migration) => migration.from === from);
    if (step === undefined) {
      throw new LoadRefusedError(
        `${DATA_FILE} is from an older DeskReps (schema ${String(version)}) that this version cannot migrate; open it with a DeskReps version that migrates schema ${String(version)} first`,
      );
    }
    steps.push(step);
  }
  return steps;
}

function describeIssue(error: z.ZodError): string {
  const [issue] = error.issues;
  if (issue === undefined) return 'it fails the schema';
  const path = issuePath(issue);
  return `${path === '' ? 'the file' : path} ${issue.message}`;
}

// The invalid file is renamed, never overwritten, so the user can repair it;
// besides the file just set aside only the newest ones are kept (SR-18).
async function setAside(
  dataDir: string,
  clock: Clock,
  reason: string,
): Promise<LoadRefusedError> {
  const setAsideName = await freeSetAsideName(dataDir, clock.now());
  const setAsidePath = join(dataDir, setAsideName);
  await rename(join(dataDir, DATA_FILE), setAsidePath);

  // Sorted by stamp, so after a clock set back the file just set aside would
  // count as the oldest.
  const olderFiles = (await readdir(dataDir))
    .filter((name) => SET_ASIDE_FILE.test(name) && name !== setAsideName)
    .sort()
    .reverse();
  for (const name of olderFiles.slice(SET_ASIDE_INVALID_FILES - 1)) {
    await rm(join(dataDir, name));
  }

  return new LoadRefusedError(
    `${DATA_FILE} is invalid: ${reason}; it was moved to ${setAsidePath}; ${restoreHint(dataDir)}`,
  );
}

// A second set-aside within the same second gets a numbered name.
async function freeSetAsideName(dataDir: string, now: Date): Promise<string> {
  const stamped = `${DATA_FILE}.invalid-${fileStamp(now)}`;
  for (let suffix = 1; ; suffix++) {
    const name = suffix === 1 ? stamped : `${stamped}-${String(suffix)}`;
    try {
      await lstat(join(dataDir, name));
    } catch (error) {
      if (isErrorCode(error, 'ENOENT')) return name;
      throw error;
    }
  }
}

function restoreHint(dataDir: string): string {
  return `restore one with cp ${join(dataDir, `${DATA_FILE}.bak.1`)} ${join(dataDir, DATA_FILE)}`;
}

async function seedFirstRun(dataDir: string, clock: Clock): Promise<DataFile> {
  const leftovers = (await readdir(dataDir)).filter((name) =>
    LEFTOVER_FILE.test(name),
  );
  if (leftovers.length > 0) {
    throw new LoadRefusedError(
      `${DATA_FILE} is missing but backups exist in ${dataDir}; ${restoreHint(dataDir)}`,
    );
  }

  const createdAt = clock.now().toISOString();
  // Parsed, so it is frozen like loaded data.
  const seeded = DataFileSchema.parse({
    schemaVersion: DATA_SCHEMA_VERSION,
    exercises: SEED_EXERCISES.map((seed) => ({
      id: randomUUID(),
      ...seed,
      favorite: false,
      disabled: false,
      active: true,
      createdAt,
    })),
    entries: [],
    reminders: [],
  });
  // Nothing to back up yet: the first daily backup comes with the next write
  // (A48).
  await writeDataFile(join(dataDir, DATA_FILE), seeded);
  return seeded;
}

function writeDataFile(dataPath: string, data: DataFile): Promise<void> {
  return writeFileAtomic(dataPath, `${JSON.stringify(data)}\n`);
}

// A25: checked before anything touches the disk, so the file never fails its
// own schema on the next start.
function exceededLimit(data: DataFile): string | undefined {
  if (data.exercises.length > MAX_EXERCISES) return 'exercises';
  if (data.entries.length > MAX_ENTRIES) return 'entries';
  if (data.reminders.length > MAX_REMINDERS) return 'reminders';
  return undefined;
}

function createRepository(
  dataDir: string,
  clock: Clock,
  initial: DataFile,
): Repository {
  const dataPath = join(dataDir, DATA_FILE);
  let current = initial;
  // One queue for every write: a change sees the result of the one before.
  let queue: Promise<unknown> = Promise.resolve();

  async function apply(
    change: (current: DataFile) => DataFile,
  ): Promise<DataFile> {
    const next = change(current);
    const limit = exceededLimit(next);
    if (limit !== undefined) {
      throw new StorageError('limit_reached', `too many ${limit}`);
    }
    const result = DataFileSchema.safeParse(next, {
      error: plainIssueMessage,
    });
    if (!result.success) {
      throw new StorageError(
        'storage_error',
        `refused to write invalid data: ${describeIssue(result.error)}`,
      );
    }
    try {
      await rotateDailyBackups(dataDir, clock.now());
      await writeDataFile(dataPath, result.data);
    } catch (error) {
      throw new StorageError(
        'storage_error',
        `writing ${dataPath} failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        { cause: error },
      );
    }
    current = result.data;
    return current;
  }

  return {
    data: () => current,
    update(change) {
      const written = queue.then(() => apply(change));
      queue = written.catch(() => undefined);
      return written;
    },
  };
}
