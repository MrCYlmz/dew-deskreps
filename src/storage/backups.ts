import { readFile, rename, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import { DAILY_BACKUPS } from '../config.js';
import { LoadRefusedError } from './errors.js';
import {
  fileStamp,
  isErrorCode,
  moveIntoPlace,
  removeTempFile,
  statIfPresent,
  writeFileAtomic,
  writeTempFile,
} from './files.js';

export const DATA_FILE = 'data.json';

function dailyBackupPath(dataDir: string, generation: number): string {
  return join(dataDir, `${DATA_FILE}.bak.${String(generation)}`);
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// G17, A46: the day is taken from `.bak.1` on disk, so restarts within a day
// never rotate again, and a clock set back still rotates. The copy is made
// before anything shifts, so a failed copy leaves every generation in place;
// a crash while shifting can lose one generation, never data.json (A48).
export async function rotateDailyBackups(
  dataDir: string,
  now: Date,
): Promise<void> {
  const dataPath = join(dataDir, DATA_FILE);
  if ((await statIfPresent(dataPath)) === undefined) return;
  const newest = dailyBackupPath(dataDir, 1);
  const newestStats = await statIfPresent(newest);
  if (newestStats !== undefined && isSameLocalDay(newestStats.mtime, now)) {
    return;
  }

  const copy = await writeTempFile(newest, await readFile(dataPath));
  try {
    // The day rule follows the injected clock, not the file system's time.
    await utimes(copy, now, now);
    for (let generation = DAILY_BACKUPS - 1; generation >= 1; generation--) {
      try {
        await rename(
          dailyBackupPath(dataDir, generation),
          dailyBackupPath(dataDir, generation + 1),
        );
      } catch (error) {
        if (!isErrorCode(error, 'ENOENT')) throw error;
      }
    }
  } catch (error) {
    await removeTempFile(copy);
    throw error;
  }
  await moveIntoPlace(copy, newest);
}

// A13: copies data.json before an import or a migration. The daemon never
// deletes these, so an existing one is never replaced either.
export async function writeExtraBackup(
  dataDir: string,
  kind: 'before-import' | 'before-migration',
  now: Date,
): Promise<string> {
  const backup = join(dataDir, `${DATA_FILE}.${kind}-${fileStamp(now)}`);
  if ((await statIfPresent(backup)) !== undefined) {
    throw new LoadRefusedError(
      `${backup} already exists; move it away or try again a second later`,
    );
  }
  await writeFileAtomic(backup, await readFile(join(dataDir, DATA_FILE)));
  return backup;
}
