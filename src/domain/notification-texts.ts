import type { ReminderNotice } from './ports.js';

// The texts of the approved GH-4 UI draft (§1), shown by the desktop and the
// browser notification alike (FR-7, A61).
const REMINDER_TITLE = 'Time to move';
const WITH_SUGGESTION_LINE_2 = 'Click to log something else.';
const WITHOUT_SUGGESTION = 'No exercise to suggest.\nClick to log one.';

export interface ReminderTexts {
  title: string;
  // Plain text; the desktop notifier escapes it as markup (SR-9).
  body: string;
}

export function reminderTexts({ suggestion }: ReminderNotice): ReminderTexts {
  if (suggestion === undefined) {
    return { title: REMINDER_TITLE, body: WITHOUT_SUGGESTION };
  }
  const { exerciseName, amount, unit } = suggestion;
  const singular = unit === 'reps' ? 'rep' : 'second';
  const unitText = amount === 1 ? singular : unit;
  return {
    title: REMINDER_TITLE,
    body: `${exerciseName}: ${String(amount)} ${unitText}?\n${WITH_SUGGESTION_LINE_2}`,
  };
}
