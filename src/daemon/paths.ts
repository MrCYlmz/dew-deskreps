import { join } from 'node:path';

export interface DaemonPaths {
  configDir: string;
  dataDir: string;
  stateDir: string;
  logFile: string;
  lockFile: string;
}

// SPEC §2 data location, logs and lock file.
export function daemonPaths(
  home: string,
  env: Readonly<Partial<Record<string, string>>>,
): DaemonPaths {
  const stateDir = join(home, '.local', 'state', 'deskreps');
  // The XDG base directory spec treats an empty value as unset.
  const runtimeDir =
    env.XDG_RUNTIME_DIR === '' ? undefined : env.XDG_RUNTIME_DIR;
  return {
    configDir: join(home, '.config', 'deskreps'),
    dataDir: join(home, '.local', 'share', 'deskreps'),
    stateDir,
    logFile: join(stateDir, 'deskreps.log'),
    lockFile: join(runtimeDir ?? stateDir, 'deskreps.lock'),
  };
}
