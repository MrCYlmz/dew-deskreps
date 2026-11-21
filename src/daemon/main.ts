import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { Config } from '../config.js';
import type { Repository } from '../domain/ports.js';
import { loadConfig } from '../storage/config-store.js';
import { LoadRefusedError } from '../storage/errors.js';
import { isErrorCode } from '../storage/files.js';
import { openJsonStore } from '../storage/json-store.js';
import { systemClock } from './clock.js';
import { startDaemon, type RunningDaemon } from './daemon.js';
import { createReminderService } from './reminder-service.js';
import { startScheduler } from './scheduler.js';

// Minimal wiring (GH-3). The lock, logging and the startup order of SPEC
// §3.5 come with #25; until then two daemons can write the same data file.

// SPEC §2, data location.
const DATA_DIR = join(homedir(), '.local', 'share', 'deskreps');
const CONFIG_DIR = join(homedir(), '.config', 'deskreps');

// Same depth from src/daemon/ (tsx) and dist/daemon/ (built).
const WEB_DIST = resolve(import.meta.dirname, '../../web/dist');

// A cause the user can fix: one line naming it and the fix, no stack trace.
function refuseStart(message: string): never {
  console.error(message);
  process.exit(1);
}

let config: Config;
let repository: Repository;
try {
  ({ config } = await loadConfig(CONFIG_DIR));
  repository = await openJsonStore({ dataDir: DATA_DIR, clock: systemClock });
} catch (error) {
  if (error instanceof LoadRefusedError) refuseStart(error.message);
  throw error;
}

const reminders = createReminderService({
  repository,
  clock: systemClock,
  config: () => config,
  startedAt: systemClock.now(),
});

let daemon: RunningDaemon;
try {
  daemon = await startDaemon({
    port: config.port,
    staticRoot: WEB_DIST,
    repository,
    reminders,
    config: () => config,
  });
} catch (error) {
  if (isErrorCode(error, 'EADDRINUSE')) {
    refuseStart(
      `port ${String(config.port)} is in use; stop the other program or change port in config.json`,
    );
  }
  throw error;
}
const stopScheduler = startScheduler({ clock: systemClock, reminders });
console.log(`DeskReps listening on http://127.0.0.1:${String(daemon.port)}`);

function shutdown(signal: NodeJS.Signals): void {
  console.log(`${signal} received, stopping`);
  stopScheduler();
  daemon.stop().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error('Failed to stop cleanly', error);
      process.exit(1);
    },
  );
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
