import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { chmod, open, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import { LoadRefusedError } from './errors.js';

// SR-14: the daemon's own files and folders are readable by the user only.
export const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIRECTORY_MODE = 0o700;

export function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

export async function statIfPresent(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

// Refuses a file or folder owned by another user, and tightens a looser mode
// on one of the daemon's own (SR-14).
export async function claimPrivate(
  path: string,
  stats: Stats,
  mode: number,
): Promise<void> {
  if (stats.uid !== process.getuid?.()) {
    throw new LoadRefusedError(
      `${path} is owned by another user; give it to your user with chown or remove it`,
    );
  }
  if ((stats.mode & 0o077) !== 0) await chmod(path, mode);
}

// SR-15, A41: a temp file with a random suffix in the same folder, so a temp
// file left by a crash never blocks a later write.
export async function writeFileAtomic(
  target: string,
  contents: string | Uint8Array,
): Promise<void> {
  const temp = `${target}.tmp-${randomUUID()}`;
  const handle = await open(temp, 'wx', PRIVATE_FILE_MODE);
  try {
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    // A temp file left behind is harmless; the write error is what counts.
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  await syncDirectory(dirname(target));
}

// Makes a rename in the folder survive a crash.
export async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// `<ts>` in file names: UTC as YYYYMMDDTHHMMSSZ (SPEC §2).
export function fileStamp(time: Date): string {
  return `${time.toISOString().slice(0, 19).replaceAll(/[-:]/g, '')}Z`;
}
