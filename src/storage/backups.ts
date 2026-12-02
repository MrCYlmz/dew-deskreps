import { readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import {
  moveIntoPlace,
  removeTempFile,
  statIfPresent,
  writeTempFile,
} from './files.js';

export const DATA_FILE = 'data.json';
export const BACKUP_FILE = `${DATA_FILE}.bak`;

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// G17, A46: the day is taken from data.json.bak on disk, so restarts within a
// day never take another backup, and a clock set back takes a new one. The
// copy replaces the backup in one rename, so a crash leaves the old or the
// new backup and never touches data.json (A48).
export async function takeDailyBackup(
  dataDir: string,
  now: Date,
): Promise<void> {
  const dataPath = join(dataDir, DATA_FILE);
  if ((await statIfPresent(dataPath)) === undefined) return;
  const backupPath = join(dataDir, BACKUP_FILE);
  const backupStats = await statIfPresent(backupPath);
  if (backupStats !== undefined && isSameLocalDay(backupStats.mtime, now)) {
    return;
  }

  const copy = await writeTempFile(backupPath, await readFile(dataPath));
  try {
    // The day rule follows the injected clock, not the file system's time.
    await utimes(copy, now, now);
  } catch (error) {
    await removeTempFile(copy);
    throw error;
  }
  await moveIntoPlace(copy, backupPath);
}
