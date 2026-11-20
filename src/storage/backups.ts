import { readFile, rename, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import { DAILY_BACKUPS } from '../config.js';
import {
  fileStamp,
  isErrorCode,
  statIfPresent,
  writeFileAtomic,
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
// never rotate again, and a clock set back still rotates. A crash here can
// lose one backup generation, never data.json (A48).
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
  await writeFileAtomic(newest, await readFile(dataPath));
  // The day rule follows the injected clock, not the file system's time.
  await utimes(newest, now, now);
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
    throw new Error(`${backup} already exists`);
  }
  await writeFileAtomic(backup, await readFile(join(dataDir, DATA_FILE)));
  return backup;
}
