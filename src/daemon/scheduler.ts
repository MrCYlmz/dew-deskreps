import { SCHEDULER_TICK_MS } from '../config.js';
import type { Clock } from '../domain/ports.js';
import type { ReminderService } from './reminder-service.js';

export interface SchedulerOptions {
  clock: Clock;
  reminders: ReminderService;
}

// SPEC §4.1 timing: due times are compared with the clock on a short tick,
// never with a long timer, so a suspend or a clock change shows on the next
// tick. Returns the function that stops it.
export function startScheduler({
  clock,
  reminders,
}: SchedulerOptions): () => void {
  return clock.every(SCHEDULER_TICK_MS, () => reminders.tick());
}
