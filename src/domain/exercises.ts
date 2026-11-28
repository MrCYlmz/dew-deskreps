import type { Exercise, LogEntry } from './types.js';

// A1: names are unique case-insensitively, archived exercises included,
// compared after trimming and in Unicode NFC; the name is stored as sent.
export function nameTaken(
  exercises: readonly Exercise[],
  name: string,
  ownId?: string,
): boolean {
  const key = comparableName(name);
  return exercises.some(
    (exercise) =>
      exercise.id !== ownId && comparableName(exercise.name) === key,
  );
}

function comparableName(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}

// A53: an exercise has entries once any entry names it.
export function hasEntries(
  entries: readonly LogEntry[],
  exerciseId: string,
): boolean {
  return entries.some((entry) => entry.exerciseId === exerciseId);
}
