import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { isDeskRepsDaemon, takeLock } from '../../src/daemon/lock.js';
import { LoadRefusedError } from '../../src/storage/errors.js';
import { makeTempDir, removeTempDir } from '../helpers/data-file.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await removeTempDir(root);
});

// SPEC §3.5 one daemon: the file name of the first argument is `node`, and one
// argument equals dist/daemon/main.js or src/daemon/main.ts or ends in
// /dist/daemon/main.js or /src/daemon/main.ts.
test.each([
  ['npm start', ['node', 'dist/daemon/main.js']],
  ['npm run dev (tsx)', ['node', 'src/daemon/main.ts']],
  [
    'the built daemon from another folder',
    ['/usr/local/bin/node', '/opt/deskreps/dist/daemon/main.js'],
  ],
  [
    'tsx watch through its bin script',
    [
      '/usr/bin/node',
      '/home/someone/deskreps/node_modules/.bin/tsx',
      'watch',
      'src/daemon/main.ts',
    ],
  ],
  [
    'the tsx child with loader options',
    [
      'node',
      '--require',
      '/x/node_modules/tsx/dist/preflight.cjs',
      '--import',
      'file:///x/node_modules/tsx/dist/loader.mjs',
      '/home/someone/worktree/src/daemon/main.ts',
    ],
  ],
])('%s is a DeskReps daemon', (_name, cmdline) => {
  expect(isDeskRepsDaemon(cmdline)).toBe(true);
});

test.each([
  ['no arguments', []],
  ['node alone', ['node']],
  ['another program with the script', ['bash', 'dist/daemon/main.js']],
  ['nodejs, not node', ['/usr/bin/nodejs', 'dist/daemon/main.js']],
  [
    'a program in a folder named node',
    ['/opt/node/vim', '/opt/deskreps/dist/daemon/main.js'],
  ],
  ['node running another script', ['node', '/opt/other/main.js']],
  ['a script name that only ends alike', ['node', 'xdist/daemon/main.js']],
  ['a longer file name', ['node', '/opt/deskreps/dist/daemon/main.js.bak']],
  ['the script in another folder name', ['node', '/opt/dist/main.js']],
])('%s is not a DeskReps daemon', (_name, cmdline) => {
  expect(isDeskRepsDaemon(cmdline)).toBe(false);
});

// Backend F1, security L1 (SR-7, A40): a lock never exists without its pid,
// so a second start never reads a fresh lock as stale. Only the race over a
// lock that is already stale is accepted (SPEC §3.5).
test('of two starts at the same time on a folder without a lock, exactly one takes the lock', async () => {
  const first = 1001;
  const second = 1002;
  // Repeated, since the window between creating the lock and writing its pid
  // is short.
  for (let round = 0; round < 25; round++) {
    const root = await makeTempDir();
    roots.push(root);
    const procDir = join(root, 'proc');
    // Both starts are running DeskReps daemons, so neither lock is stale.
    for (const pid of [first, second]) {
      await mkdir(join(procDir, String(pid)), { recursive: true });
      await writeFile(
        join(procDir, String(pid), 'cmdline'),
        'node\0/opt/deskreps/dist/daemon/main.js\0',
      );
    }
    const lockDir = join(root, 'run');
    await mkdir(lockDir, { mode: 0o700 });
    const lockFile = join(lockDir, 'deskreps.lock');

    const results = await Promise.allSettled(
      [first, second].map((pid) => takeLock({ lockFile, pid, procDir })),
    );

    const taken = results.flatMap((result, index) =>
      result.status === 'fulfilled' ? [[first, second][index]] : [],
    );
    expect(taken, `round ${String(round)}`).toHaveLength(1);
    const refused = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(refused?.reason).toBeInstanceOf(LoadRefusedError);
    expect(refused?.reason).toHaveProperty(
      'message',
      `DeskReps already runs (pid ${String(taken[0])}); stop it with systemctl --user stop deskreps`,
    );
    expect((await readFile(lockFile, 'utf8')).trim()).toBe(String(taken[0]));
    expect(await readdir(lockDir)).toEqual(['deskreps.lock']);
  }
});
