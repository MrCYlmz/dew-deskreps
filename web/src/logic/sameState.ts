import type { Exercise, StateResponse } from '../../../src/api/contract';

// Compares parsed JSON: a key left out counts as one holding undefined.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null ||
    Array.isArray(a) !== Array.isArray(b)
  ) {
    return false;
  }
  const aEntries = new Map<string, unknown>(Object.entries(a));
  const bEntries = new Map<string, unknown>(Object.entries(b));
  const keys = new Set([...aEntries.keys(), ...bEntries.keys()]);
  return [...keys].every((key) =>
    sameValue(aEntries.get(key), bEntries.get(key)),
  );
}

// AC 10: an error shown at the card or the pause control stays while the
// state the daemon sends is the one already shown.
export function isSameState(a: StateResponse, b: StateResponse): boolean {
  return sameValue(a, b);
}

// GH-5 AC 10 rule on the Exercises view: a row's error stays while the
// exercise the daemon sends is the one already shown.
export function isSameExercise(a: Exercise, b: Exercise): boolean {
  return sameValue(a, b);
}
