import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { LoadRefusedError } from '../storage/errors.js';
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  isErrorCode,
} from '../storage/files.js';

export interface LockOptions {
  lockFile: string;
  pid: number;
  // The /proc to read; tests pass a fake one.
  procDir: string;
}

// The built entry point, or tsx in development, from any folder (SPEC §3.5).
const DAEMON_SCRIPTS = ['dist/daemon/main.js', 'src/daemon/main.ts'];

export function isDeskRepsDaemon(cmdline: readonly string[]): boolean {
  const [program, ...args] = cmdline;
  return (
    program !== undefined &&
    basename(program) === 'node' &&
    args.some((arg) =>
      DAEMON_SCRIPTS.some(
        (script) => arg === script || arg.endsWith(`/${script}`),
      ),
    )
  );
}

function alreadyRuns(pid: number | undefined): string {
  const holder = pid === undefined ? '' : ` (pid ${String(pid)})`;
  return `DeskReps already runs${holder}; stop it with systemctl --user stop deskreps`;
}

// SR-7, A40: refuses with LoadRefusedError when another DeskReps daemon holds
// the lock.
export async function takeLock({
  lockFile,
  pid,
  procDir,
}: LockOptions): Promise<void> {
  try {
    await mkdir(dirname(lockFile), {
      recursive: true,
      mode: PRIVATE_DIRECTORY_MODE,
    });
    if (await createLock(lockFile, pid)) return;
    const holder = await lockHolder(lockFile);
    // Our own pid in the lock is a reused pid, not another daemon.
    if (
      holder !== undefined &&
      holder !== pid &&
      (await runsDeskReps(procDir, holder))
    ) {
      throw new LoadRefusedError(alreadyRuns(holder));
    }
    await rm(lockFile, { force: true });
    if (await createLock(lockFile, pid)) return;
    throw new LoadRefusedError(alreadyRuns(await lockHolder(lockFile)));
  } catch (error) {
    if (error instanceof LoadRefusedError) throw error;
    if (error instanceof Error && 'code' in error) {
      throw new LoadRefusedError(
        `cannot create the lock file ${lockFile}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
}

// Leaves a lock that another daemon has rewritten in place.
export async function releaseLock(
  lockFile: string,
  pid: number,
): Promise<void> {
  if ((await lockHolder(lockFile)) === pid) await rm(lockFile, { force: true });
}

// False when the lock exists already.
async function createLock(lockFile: string, pid: number): Promise<boolean> {
  let handle;
  try {
    handle = await open(lockFile, 'wx', PRIVATE_FILE_MODE);
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) return false;
    throw error;
  }
  try {
    await handle.writeFile(`${String(pid)}\n`);
  } finally {
    await handle.close();
  }
  return true;
}

// The pid the lock names; undefined for a missing lock or one that names no
// pid.
async function lockHolder(lockFile: string): Promise<number | undefined> {
  let text: string;
  try {
    text = await readFile(lockFile, 'utf8');
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return undefined;
    throw error;
  }
  const trimmed = text.trim();
  if (!/^\d{1,10}$/.test(trimmed)) return undefined;
  const pid = Number(trimmed);
  return pid > 0 ? pid : undefined;
}

// A process runs when its cmdline can be read; each argument ends in NUL,
// unless the process rewrote its own.
async function runsDeskReps(procDir: string, pid: number): Promise<boolean> {
  let cmdline: string;
  try {
    cmdline = await readFile(join(procDir, String(pid), 'cmdline'), 'utf8');
  } catch {
    return false;
  }
  return isDeskRepsDaemon(cmdline.replace(/\0$/, '').split('\0'));
}
