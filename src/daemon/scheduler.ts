import { SCHEDULER_TICK_MS } from '../config.js';
import type { Clock, Logger } from '../domain/ports.js';
import type { ReminderService } from './reminder-service.js';

export interface SchedulerOptions {
  clock: Clock;
  reminders: ReminderService;
  // Left out where a failed tick need not be logged.
  logger?: Logger;
}

// SPEC §4.1 timing: due times are compared with the clock on a short tick,
// never with a long timer, so a suspend or a clock change shows on the next
// tick. Returns the function that stops it.
export function startScheduler({
  clock,
  reminders,
  logger,
}: SchedulerOptions): () => void {
  return clock.every(SCHEDULER_TICK_MS, () =>
    reminders.tick().catch((error: unknown) => {
      logger?.error(
        `scheduler tick failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }),
  );
}
