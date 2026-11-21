import { expect, test } from 'vitest';

import { daemonPaths } from '../../src/daemon/paths.js';

// SPEC §2 data location, with a home folder that is not the user's.
const home = '/home/someone';

test('the folders follow SPEC §2 and the lock lies in $XDG_RUNTIME_DIR when it is set', () => {
  expect(daemonPaths(home, { XDG_RUNTIME_DIR: '/run/user/1000' })).toEqual({
    configDir: '/home/someone/.config/deskreps',
    dataDir: '/home/someone/.local/share/deskreps',
    stateDir: '/home/someone/.local/state/deskreps',
    logFile: '/home/someone/.local/state/deskreps/deskreps.log',
    lockFile: '/run/user/1000/deskreps.lock',
  });
});

test('the lock falls back to ~/.local/state/deskreps when XDG_RUNTIME_DIR is unset', () => {
  expect(daemonPaths(home, {}).lockFile).toBe(
    '/home/someone/.local/state/deskreps/deskreps.lock',
  );
});
