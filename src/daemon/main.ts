import { homedir } from 'node:os';
import { resolve } from 'node:path';

import { runProgram } from '../notify/programs.js';
import { createSystemClock, wallClock } from './clock.js';
import { createFileLogger } from './logger.js';
import { daemonPaths } from './paths.js';
import { runDaemon } from './startup.js';

// Same depth from src/daemon/ (tsx) and dist/daemon/ (built).
const WEB_DIST = resolve(import.meta.dirname, '../../web/dist');

const paths = daemonPaths(homedir(), process.env);
const logger = createFileLogger({ file: paths.logFile, clock: wallClock });

const { exited } = runDaemon({
  paths: {
    configDir: paths.configDir,
    dataDir: paths.dataDir,
    stateDir: paths.stateDir,
    lockFile: paths.lockFile,
    procDir: '/proc',
    staticRoot: WEB_DIST,
  },
  clock: createSystemClock(logger),
  logger,
  process,
  tools: { path: process.env.PATH, run: runProgram },
});
process.exit(await exited);
