import type { Exercise, Suggestion, Unit } from '../../../src/api/contract';

// A suggestion can be logged only while its exercise exists and is active; a
// disabled exercise stays usable (FR-8, FR-15, A2).
export function usableSuggestion(
  suggestion: Suggestion | null | undefined,
  exercises: readonly Exercise[],
): { exercise: Exercise; amount: number } | null {
  if (!suggestion) return null;
  const exercise = exercises.find(
    (candidate) => candidate.id === suggestion.exerciseId,
  );
  return exercise?.active ? { exercise, amount: suggestion.amount } : null;
}

export function usableSuggestionText(
  suggestion: Suggestion | undefined,
  exercises: readonly Exercise[],
): string | null {
  const usable = usableSuggestion(suggestion, exercises);
  return usable && suggestionText(usable.exercise, usable.amount);
}

// As in the notification, without its question mark: name as stored, plain
// digits, singular for one (GH-4 UI draft §1.1).
export function suggestionText(exercise: Exercise, amount: number): string {
  return `${exercise.name}: ${formatAmount(amount, exercise.unit)}`;
}

// "15 reps", "1 rep", "45 seconds", "1 second".
export function formatAmount(amount: number, unit: Unit): string {
  const word =
    unit === 'reps'
      ? amount === 1
        ? 'rep'
        : 'reps'
      : amount === 1
        ? 'second'
        : 'seconds';
  return `${String(amount)} ${word}`;
}
