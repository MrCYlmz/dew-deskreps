import { expect, test } from 'vitest';

import { daemonPaths } from '../../src/daemon/paths.js';

// SPEC §2 data location, with a home folder that is not the user's.
const home = '/home/someone';

test('the folders follow SPEC §2: no config folder and no lock file (GH-51)', () => {
  expect(daemonPaths(home, { XDG_RUNTIME_DIR: '/run/user/1000' })).toEqual({
    dataDir: '/home/someone/.local/share/deskreps',
    stateDir: '/home/someone/.local/state/deskreps',
    logFile: '/home/someone/.local/state/deskreps/deskreps.log',
  });
});
