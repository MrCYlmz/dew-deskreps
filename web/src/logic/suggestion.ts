import type { Exercise, Suggestion } from '../../../src/api/contract';

// A suggestion can be logged only while its exercise exists and is active; a
// disabled exercise stays usable (FR-8, FR-15, A2).
export function usableSuggestionText(
  suggestion: Suggestion | undefined,
  exercises: readonly Exercise[],
): string | null {
  if (!suggestion) return null;
  const exercise = exercises.find(
    (candidate) => candidate.id === suggestion.exerciseId,
  );
  if (!exercise?.active) return null;
  return suggestionText(exercise, suggestion.amount);
}

// As in the notification, without its question mark: name as stored, plain
// digits, singular for one (GH-4 UI draft §1.1).
function suggestionText(exercise: Exercise, amount: number): string {
  const unit =
    exercise.unit === 'reps'
      ? amount === 1
        ? 'rep'
        : 'reps'
      : amount === 1
        ? 'second'
        : 'seconds';
  return `${exercise.name}: ${String(amount)} ${unit}`;
}
