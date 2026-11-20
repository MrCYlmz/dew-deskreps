import { resolve } from 'node:path';

import { systemClock } from './clock.js';
import { startDaemon } from './daemon.js';

// Fixed until the config file story (GH-2) makes it a setting.
const PORT = 4777;

// Same depth from src/daemon/ (tsx) and dist/daemon/ (built).
const WEB_DIST = resolve(import.meta.dirname, '../../web/dist');

const daemon = await startDaemon({
  clock: systemClock,
  port: PORT,
  staticRoot: WEB_DIST,
});
console.log(`DeskReps listening on http://127.0.0.1:${String(daemon.port)}`);

function shutdown(signal: NodeJS.Signals): void {
  console.log(`${signal} received, stopping`);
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
