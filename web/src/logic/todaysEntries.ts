import type { Exercise, LogEntry } from '../../../src/api/contract';
import { formatClockTime } from './formatClockTime';
import { formatAmount } from './suggestion';

// An entry whose exercise is not in the loaded list yet, until the exercises
// refetch that its change triggers (A53, GH-7 UI draft Q14).
const UNKNOWN_EXERCISE = 'Unknown exercise';

function exerciseOf(
  entry: LogEntry,
  exercises: readonly Exercise[],
): Exercise | undefined {
  return exercises.find((exercise) => exercise.id === entry.exerciseId);
}

// "Push-ups: 20 reps", in the suggestion's wording; "Unknown exercise: 20"
// without a unit.
export function entryAmountText(
  entry: LogEntry,
  exercises: readonly Exercise[],
): string {
  const exercise = exerciseOf(entry, exercises);
  return exercise
    ? `${exercise.name}: ${formatAmount(entry.amount, exercise.unit)}`
    : `${UNKNOWN_EXERCISE}: ${String(entry.amount)}`;
}

// The row's line after the time: "Push-ups: 20 reps · 2 sets".
export function entrySummary(
  entry: LogEntry,
  exercises: readonly Exercise[],
): string {
  const amount = entryAmountText(entry, exercises);
  if (entry.sets === undefined) return amount;
  return `${amount} · ${String(entry.sets)} ${entry.sets === 1 ? 'set' : 'sets'}`;
}

// "10:35 Push-ups", the entry as accessible names and announcements call it.
export function entryLabel(
  entry: LogEntry,
  exercises: readonly Exercise[],
): string {
  const name = exerciseOf(entry, exercises)?.name ?? UNKNOWN_EXERCISE;
  return `${formatClockTime(entry.at)} ${name}`;
}

export interface EntryTotal {
  exerciseId: string;
  name: string;
  // The sum with its unit: "45 reps".
  amount: string;
}

// One line per exercise with entries, by name, case-insensitive, in the
// user's locale; ties keep the exercise list's order. Sets do not multiply:
// an entry's amount is its total (GH-7 UI draft §3.3).
export function entryTotals(
  entries: readonly LogEntry[],
  exercises: readonly Exercise[],
): EntryTotal[] {
  const sums = new Map<string, number>();
  for (const entry of entries) {
    sums.set(
      entry.exerciseId,
      (sums.get(entry.exerciseId) ?? 0) + entry.amount,
    );
  }
  const totals: EntryTotal[] = [];
  for (const exercise of exercises) {
    const sum = sums.get(exercise.id);
    if (sum === undefined) continue;
    sums.delete(exercise.id);
    totals.push({
      exerciseId: exercise.id,
      name: exercise.name,
      amount: formatAmount(sum, exercise.unit),
    });
  }
  for (const [exerciseId, sum] of sums) {
    totals.push({ exerciseId, name: UNKNOWN_EXERCISE, amount: String(sum) });
  }
  return totals.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
}

function newestFirst(entries: readonly LogEntry[]): LogEntry[] {
  return [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// The entry as the edit answered, in place of the stored one, moved by its
// new time.
export function withEntry(
  entries: readonly LogEntry[],
  written: LogEntry,
): LogEntry[] {
  return newestFirst(
    entries.map((entry) => (entry.id === written.id ? written : entry)),
  );
}

export function withoutEntry(
  entries: readonly LogEntry[],
  entryId: string,
): LogEntry[] {
  return entries.filter((entry) => entry.id !== entryId);
}

// The delete confirmation's text; a deleted entry never reopens the reminder
// it counted for, nor moves the next one (A52, FR-21).
export function deleteConfirmationText(entry: LogEntry): string {
  return entry.reminderId === undefined
    ? 'It leaves today’s totals; the next reminder keeps its time. This can’t be undone.'
    : 'It leaves today’s totals. The reminder it counted for stays done, and the next reminder keeps its time. This can’t be undone.';
}
