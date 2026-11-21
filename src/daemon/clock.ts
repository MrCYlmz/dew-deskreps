import type { Clock, Logger } from '../domain/ports.js';
import { describeForLog } from '../storage/errors.js';

// The wall-clock time alone, for the file logger, which the system clock
// itself logs to.
export const wallClock: Pick<Clock, 'now'> = {
  now: () => new Date(),
};

export function createSystemClock(logger: Logger): Clock {
  return {
    now: wallClock.now,
    every(intervalMs, run) {
      const timer = setInterval(() => {
        run().catch((error: unknown) => {
          logger.error(`a timed run failed: ${describeForLog(error)}`);
        });
      }, intervalMs);
      return () => {
        clearInterval(timer);
      };
    },
  };
}
