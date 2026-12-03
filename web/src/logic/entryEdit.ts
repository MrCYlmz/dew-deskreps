import type {
  Exercise,
  LogEntry,
  PatchEntryRequest,
} from '../../../src/api/contract';
import {
  EXERCISE_ARCHIVED_ERROR,
  EXERCISE_GONE_ERROR,
  TIME_FORMAT_ERROR,
  amountError,
  clockValue,
  futureTimeError,
  localTimeOn,
  noteError,
  setsError,
  type LogFormErrors,
  type LogFormValues,
} from './logForm';

// The form's values for the entry as last fetched.
export function entryFormValues(entry: LogEntry): LogFormValues {
  return {
    exerciseId: entry.exerciseId,
    amount: String(entry.amount),
    sets: entry.sets === undefined ? '' : String(entry.sets),
    time: clockValue(new Date(entry.at)),
    note: entry.note ?? '',
  };
}

export interface EntryExerciseChoices {
  chosen: Exercise | null;
  // The entry's own exercise when it is archived: it stays an option, first,
  // but cannot be chosen for another entry (GH-7 UI draft §3.5, Q5).
  archivedCurrent: Exercise | null;
  choices: Exercise[];
}

// What the Exercise select offers: the entry's archived exercise first, then
// the active exercises in the daemon's order, disabled ones included (A2),
// and the chosen one even once archived or gone, under its name as last
// fetched (`lastChosen`), so the select never jumps to another exercise.
export function entryExerciseChoices(
  exercises: readonly Exercise[],
  entry: LogEntry,
  chosenId: string,
  lastChosen: Exercise | null,
): EntryExerciseChoices {
  const current = exercises.find(
    (exercise) => exercise.id === entry.exerciseId,
  );
  const archivedCurrent = current && !current.active ? current : null;
  const chosen =
    exercises.find((exercise) => exercise.id === chosenId) ??
    (lastChosen?.id === chosenId ? lastChosen : null);
  const choices = exercises.filter(
    (exercise) =>
      exercise !== archivedCurrent &&
      (exercise.active || exercise.id === chosenId),
  );
  if (
    chosen &&
    chosen.id !== archivedCurrent?.id &&
    !choices.some((exercise) => exercise.id === chosen.id)
  ) {
    choices.push(chosen);
  }
  return {
    chosen,
    archivedCurrent,
    choices: archivedCurrent ? [archivedCurrent, ...choices] : choices,
  };
}

export function archivedExerciseHint(exercise: Exercise): string {
  return `${exercise.name} is archived: this entry can stay on it, but it can’t be chosen for another one.`;
}

// The checks before sending, mirroring the API's (GH-7 UI draft §3.5): the
// log form's, except that the entry may stay on its archived exercise, an
// empty Time is an error, and a linked reminder's fire time is not checked
// (A52). `timeIncomplete` is the browser's word that Time holds a partial
// value.
export function entryEditErrors(
  values: LogFormValues,
  {
    entry,
    exercises,
    timeIncomplete,
    now,
  }: {
    entry: LogEntry;
    exercises: readonly Exercise[];
    timeIncomplete: boolean;
    now: Date;
  },
): LogFormErrors {
  const errors: LogFormErrors = {};
  if (values.exerciseId !== entry.exerciseId) {
    const exercise = exercises.find(({ id }) => id === values.exerciseId);
    if (!exercise) {
      errors.exerciseId = EXERCISE_GONE_ERROR;
    } else if (!exercise.active) {
      errors.exerciseId = EXERCISE_ARCHIVED_ERROR;
    }
  }
  const amount = amountError(values.amount);
  if (amount) errors.amount = amount;
  const sets = setsError(values.sets);
  if (sets) errors.sets = sets;
  const at = localTimeOn(values.time, new Date(entry.at));
  if (timeIncomplete || !at) {
    errors.time = TIME_FORMAT_ERROR;
  } else if (values.time !== entryFormValues(entry).time && at > now) {
    errors.time = futureTimeError(now);
  }
  const note = noteError(values.note);
  if (note) errors.note = note;
  return errors;
}

// Only the fields that differ from the entry as last fetched, so a field
// changed in another tab is not overwritten; null when nothing differs.
// Takes only values that passed `entryEditErrors`. A changed time keeps the
// entry's own date; an unchanged one keeps its seconds.
export function entryChanges(
  entry: LogEntry,
  values: LogFormValues,
): PatchEntryRequest | null {
  const changes: PatchEntryRequest = {};
  if (values.exerciseId !== entry.exerciseId) {
    changes.exerciseId = values.exerciseId;
  }
  const amount = Number(values.amount);
  if (amount !== entry.amount) changes.amount = amount;
  const sets = values.sets === '' ? undefined : Number(values.sets);
  if (sets !== entry.sets) changes.sets = sets ?? null;
  const at = localTimeOn(values.time, new Date(entry.at));
  if (at && values.time !== entryFormValues(entry).time) {
    changes.at = at.toISOString();
  }
  const note = values.note.trim();
  if (note !== (entry.note ?? '').trim())
    changes.note = note === '' ? null : note;
  return Object.keys(changes).length > 0 ? changes : null;
}
