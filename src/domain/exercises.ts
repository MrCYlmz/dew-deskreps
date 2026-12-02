import type { Exercise } from './types.js';

// A1: names are unique case-insensitively, archived exercises included,
// compared after trimming and in Unicode NFC; the name is stored as sent.
export function nameTaken(
  exercises: readonly Exercise[],
  name: string,
  ownId?: string,
): boolean {
  return exercises.some(
    (exercise) => exercise.id !== ownId && sameName(exercise.name, name),
  );
}

export function sameName(first: string, second: string): boolean {
  return comparableName(first) === comparableName(second);
}

function comparableName(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}
