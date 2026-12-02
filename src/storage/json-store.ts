import { randomUUID } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { z } from 'zod';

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
import { BACKUP_FILE, DATA_FILE, takeDailyBackup } from './backups.js';
import { LoadRefusedError, StorageError } from './errors.js';
import {
  PRIVATE_FILE_MODE,
  claimDirectory,
  claimPrivate,
  isErrorCode,
  writeFileAtomic,
} from './files.js';
import { issuePath, plainIssueMessage } from '../domain/issues.js';

export interface JsonStoreOptions {
  dataDir: string;
  clock: Clock;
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

export async function openJsonStore({
  dataDir,
  clock,
}: JsonStoreOptions): Promise<Repository> {
  try {
    await claimDataDirectory(dataDir);
    return createRepository(dataDir, clock, await loadDataFile(dataDir, clock));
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
// tightens looser modes on the folder, data.json and data.json.bak. Files of
// earlier versions are never touched (SPEC §2). A symlink is not the daemon's
// file: chmod would change its target.
async function claimDataDirectory(dataDir: string): Promise<void> {
  await claimDirectory(dataDir);
  for (const name of await readdir(dataDir)) {
    if (name !== DATA_FILE && name !== BACKUP_FILE) continue;
    const path = join(dataDir, name);
    const stats = await lstat(path);
    if (stats.isFile()) await claimPrivate(path, stats, PRIVATE_FILE_MODE);
  }
}

// SPEC §3.5 loading: a file the daemon cannot use refuses the start and is
// left untouched (A12).
async function loadDataFile(dataDir: string, clock: Clock): Promise<DataFile> {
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
    throw invalidFile(dataDir, 'it is not valid JSON');
  }

  const version = schemaVersionOf(stored);
  if (version !== undefined && version > DATA_SCHEMA_VERSION) {
    throw new LoadRefusedError(
      `${DATA_FILE} is from a newer DeskReps (schema ${String(version)}); update DeskReps`,
    );
  }

  const result = DataFileSchema.safeParse(stored, {
    error: plainIssueMessage,
  });
  if (!result.success) {
    throw invalidFile(dataDir, describeIssue(result.error));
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

function describeIssue(error: z.ZodError): string {
  const [issue] = error.issues;
  if (issue === undefined) return 'it fails the schema';
  const path = issuePath(issue);
  return `${path === '' ? 'the file' : path} ${issue.message}`;
}

function invalidFile(dataDir: string, reason: string): LoadRefusedError {
  return new LoadRefusedError(
    `${DATA_FILE} is invalid: ${reason}; ${restoreHint(dataDir)}`,
  );
}

function restoreHint(dataDir: string): string {
  return `restore it with cp ${join(dataDir, BACKUP_FILE)} ${join(dataDir, DATA_FILE)}`;
}

async function seedFirstRun(dataDir: string, clock: Clock): Promise<DataFile> {
  // A missing data.json next to its backup is never a first run (§3.5).
  if ((await readdir(dataDir)).includes(BACKUP_FILE)) {
    throw new LoadRefusedError(
      `${DATA_FILE} is missing but a backup exists in ${dataDir}; ${restoreHint(dataDir)}`,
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
  // Nothing to back up yet: the first backup comes with the next write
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
      await takeDailyBackup(dataDir, clock.now());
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
    settled: () => queue.then(() => undefined),
  };
}
