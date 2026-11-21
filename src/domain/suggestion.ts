import type { Exercise, Reminder, Suggestion } from './types.js';

// The placeholder of SPEC §4.4 (A56) until the recommender (#9): a rotation
// through the candidates at their defaultTarget.
export function placeholderSuggestion(
  exercises: readonly Exercise[],
  reminders: readonly Reminder[],
): Suggestion | undefined {
  const candidates = exercises
    .filter(({ active, disabled }) => active && !disabled)
    .sort(byCreatedAtThenName);
  const lastSuggested = latestSuggestion(reminders)?.exerciseId;
  const lastIndex = candidates.findIndex(({ id }) => id === lastSuggested);
  // -1 when nothing was suggested yet or that exercise is no longer a
  // candidate: the rotation starts again at the first one.
  const next = candidates[(lastIndex + 1) % candidates.length];
  if (next === undefined) return undefined;
  return {
    exerciseId: next.id,
    amount: next.defaultTarget,
    // FR-19, the text for an exercise without history.
    reason: `${next.name}: starting amount → try ${String(next.defaultTarget)}.`,
  };
}

function byCreatedAtThenName(first: Exercise, second: Exercise): number {
  const byCreatedAt =
    Date.parse(first.createdAt) - Date.parse(second.createdAt);
  if (byCreatedAt !== 0) return byCreatedAt;
  if (first.name === second.name) return 0;
  return first.name < second.name ? -1 : 1;
}

// The suggestion of the reminder with the greatest scheduledFor among those
// that have one.
function latestSuggestion(
  reminders: readonly Reminder[],
): Suggestion | undefined {
  let latest: Reminder | undefined;
  for (const reminder of reminders) {
    if (reminder.suggestion === undefined) continue;
    if (
      latest === undefined ||
      Date.parse(reminder.scheduledFor) > Date.parse(latest.scheduledFor)
    ) {
      latest = reminder;
    }
  }
  return latest?.suggestion;
}
