import { SCHEDULER_TICK_MS, WAKE_GAP_MS } from '../config.js';
import type { Clock, Logger } from '../domain/ports.js';
import { describeForLog } from '../storage/errors.js';
import type { ReminderService } from './reminder-service.js';

export interface SchedulerOptions {
  clock: Clock;
  reminders: ReminderService;
  logger: Logger;
}

// SPEC §4.1 timing: due times are compared with the clock on a short tick,
// never with a long timer, so a suspend or a clock change shows on the next
// tick. A forward gap of more than WAKE_GAP_MS between two ticks is a wake;
// a clock set back is not (A6). Returns the function that stops it.
export function startScheduler({
  clock,
  reminders,
  logger,
}: SchedulerOptions): () => void {
  let lastTickAt = clock.now().getTime();
  return clock.every(SCHEDULER_TICK_MS, () => {
    const now = clock.now().getTime();
    const gap = now - lastTickAt;
    lastTickAt = now;
    const step = gap > WAKE_GAP_MS ? reminders.wake(gap) : reminders.tick();
    return step.catch((error: unknown) => {
      logger.error(`scheduler tick failed: ${describeForLog(error)}`);
    });
  });
}
