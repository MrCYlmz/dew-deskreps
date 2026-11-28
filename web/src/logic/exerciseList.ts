import type { Exercise } from '../../../src/api/contract';
import { formatAmount } from './suggestion';

export interface ExerciseLists {
  active: readonly Exercise[];
  archived: readonly Exercise[];
}

// Both lists by name, case-insensitive, in the user's locale (UI draft §3.2).
export function exerciseListsOf(exercises: readonly Exercise[]): ExerciseLists {
  const byName = [...exercises].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
  return {
    active: byName.filter((exercise) => exercise.active),
    archived: byName.filter((exercise) => !exercise.active),
  };
}

// "pull · default 5 reps · max 12 reps"; the max part only when one is set.
export function exerciseDetails(exercise: Exercise): string {
  const parts = [
    exercise.category,
    `default ${formatAmount(exercise.defaultTarget, exercise.unit)}`,
  ];
  if (exercise.maxTarget !== undefined) {
    parts.push(`max ${formatAmount(exercise.maxTarget, exercise.unit)}`);
  }
  return parts.join(' · ');
}

// The row that takes focus once `removedId` leaves the active list: the next
// one, else the previous one, else none (UI draft §4).
export function neighbourOf(
  active: readonly Exercise[],
  removedId: string,
): string | null {
  const position = active.findIndex((exercise) => exercise.id === removedId);
  if (position === -1) return null;
  return (active[position + 1] ?? active[position - 1])?.id ?? null;
}

// The exercise as the write answered, in place of the stored one or added.
export function withExercise(
  exercises: readonly Exercise[],
  written: Exercise,
): Exercise[] {
  return exercises.some((exercise) => exercise.id === written.id)
    ? exercises.map((exercise) =>
        exercise.id === written.id ? written : exercise,
      )
    : [...exercises, written];
}
