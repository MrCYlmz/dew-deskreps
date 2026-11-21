import type { Reminder, ReminderStatus } from './types.js';

// SPEC §3.1 and FR-28: at most one reminder is open at a time.
const OPEN_STATUSES: ReadonlySet<ReminderStatus> = new Set([
  'pending',
  'snoozed',
  'deferred',
]);

export function isOpen(reminder: Reminder): boolean {
  return OPEN_STATUSES.has(reminder.status);
}

export function openReminderOf(
  reminders: readonly Reminder[],
): Reminder | undefined {
  return reminders.find(isOpen);
}

// FR-28: Done, Skip and an entry with its reminderId close an open reminder
// or a missed one; nothing changes a done or skipped one.
export function canResolve(reminder: Reminder): boolean {
  return isOpen(reminder) || reminder.status === 'missed';
}

// FR-28: snooze is only possible from pending.
export function canSnooze(reminder: Reminder): boolean {
  return reminder.status === 'pending';
}
