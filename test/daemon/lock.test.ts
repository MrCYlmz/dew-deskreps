import { expect, test } from 'vitest';

import { isDeskRepsDaemon } from '../../src/daemon/lock.js';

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
