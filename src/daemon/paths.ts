import { join } from 'node:path';

export interface DaemonPaths {
  dataDir: string;
  stateDir: string;
  logFile: string;
}

// SPEC §2 data location and logs.
export function daemonPaths(home: string): DaemonPaths {
  const stateDir = join(home, '.local', 'state', 'deskreps');
  return {
    dataDir: join(home, '.local', 'share', 'deskreps'),
    stateDir,
    logFile: join(stateDir, 'deskreps.log'),
  };
}
