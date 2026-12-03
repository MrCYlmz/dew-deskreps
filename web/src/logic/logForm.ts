import type {
  ErrorCode,
  Exercise,
  NewEntry,
  Reminder,
  Suggestion,
  Unit,
} from '../../../src/api/contract';
import { actionErrorText, withFullStop } from './actionError';
import { formatClockTime } from './formatClockTime';
import { localDate } from './localDate';
import { suggestionText, usableSuggestion } from './suggestion';

// What the log form holds while the user types: everything as typed.
export interface LogFormValues {
  exerciseId: string;
  amount: string;
  sets: string;
  // HH:MM, or empty.
  time: string;
  note: string;
}

export type LogFormField = keyof LogFormValues;

export type LogFormErrors = Partial<Record<LogFormField, string>>;

// What the checks and the request need besides the values.
export interface LogTimeRule {
  // The Time value the form opened with: left so, no `at` is sent.
  openedTime: string;
  // The fire time of the reminder the form is for, when it fired today
  // (A22); null for a manual form.
  fireTime: Date | null;
}

const MAX_AMOUNT = 10_000;
const MAX_SETS = 100;

// HH:MM on the local clock, in ASCII digits as a time input takes them.
export function clockValue(moment: Date): string {
  const hours = String(moment.getHours()).padStart(2, '0');
  const minutes = String(moment.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

// The suggestion's exercise and amount when it is usable, else the first
// active exercise with an empty amount (UI draft §3.3).
export function logFormPrefill(
  suggestion: Suggestion | null | undefined,
  exercises: readonly Exercise[],
  now: Date,
): LogFormValues {
  const usable = usableSuggestion(suggestion, exercises);
  const firstActive = exercises.find((exercise) => exercise.active);
  return {
    exerciseId: usable?.exercise.id ?? firstActive?.id ?? '',
    amount: usable ? String(usable.amount) : '',
    sets: '',
    time: clockValue(now),
    note: '',
  };
}

// What the Exercise select offers (UI draft §3.3, Q12): the active exercises
// in the daemon's order, disabled ones included (A2), and the chosen one even
// once archived or gone, under its name as last fetched (`lastChosen`), so the
// select never jumps to another exercise. Without an exercise at opening, the
// first active one added since is chosen.
export function exerciseChoices(
  exercises: readonly Exercise[],
  chosenId: string,
  lastChosen: Exercise | null,
): { exerciseId: string; chosen: Exercise | null; choices: Exercise[] } {
  const exerciseId =
    chosenId || (exercises.find((exercise) => exercise.active)?.id ?? '');
  const chosen =
    exercises.find((exercise) => exercise.id === exerciseId) ??
    (lastChosen?.id === exerciseId ? lastChosen : null);
  const choices = exercises.filter(
    (exercise) => exercise.active || exercise.id === exerciseId,
  );
  if (chosen && !choices.some((exercise) => exercise.id === chosen.id)) {
    choices.push(chosen);
  }
  return { exerciseId, chosen, choices };
}

export function logFormHeading(reminder: Reminder | null): string {
  return reminder
    ? `Log for the ${formatClockTime(reminder.scheduledFor)} reminder`
    : 'Log an exercise';
}

// The fire time bounds the time only on the day the reminder fired; on a later
// day every time today is after it.
export function fireTimeToday(reminder: Reminder, now: Date): Date | null {
  const fireTime = new Date(reminder.fireTime);
  return localDate(fireTime) === localDate(now) ? fireTime : null;
}

export function amountHint(unit: Unit): string {
  return `${unit === 'reps' ? 'Reps' : 'Seconds'}, 1 to ${String(MAX_AMOUNT)}.`;
}

export function timeHint(fireTime: Date | null): string {
  const range = fireTime
    ? `Today, from ${clockValue(fireTime)} to now.`
    : 'Today, up to now.';
  return `${range} Left unchanged, it logs the moment you submit.`;
}

function parseWhole(typed: string, max: number): number | null {
  if (!/^\d+$/.test(typed)) return null;
  const value = Number(typed);
  return value >= 1 && value <= max ? value : null;
}

// The local date of `day` at the typed HH:MM, or null for an incomplete time.
export function localTimeOn(typed: string, day: Date): Date | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typed);
  if (!match) return null;
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    Number(match[1]),
    Number(match[2]),
  );
}

function minuteOf(moment: Date): Date {
  const minute = new Date(moment);
  minute.setSeconds(0, 0);
  return minute;
}

function timeChanged(values: LogFormValues, rule: LogTimeRule): boolean {
  return values.time !== '' && values.time !== rule.openedTime;
}

// Unicode Cc: U+0000–U+001F and U+007F–U+009F (A32).
const CONTROL_CHARACTER = /\p{Cc}/u;

// The field checks and texts the log form and the entry edit form share
// (GH-23 UI draft §3.4, GH-7 UI draft §3.5).
export const EXERCISE_GONE_ERROR =
  'This exercise no longer exists. Choose another one.';
export const EXERCISE_ARCHIVED_ERROR =
  'This exercise is archived. Choose another one.';
export const TIME_FORMAT_ERROR = 'Enter a time as HH:MM, for example 09:30.';

export function futureTimeError(now: Date): string {
  return `Enter a time no later than now, ${clockValue(now)}.`;
}

export function amountError(typed: string): string | undefined {
  return parseWhole(typed, MAX_AMOUNT) === null
    ? `Enter a whole number from 1 to ${String(MAX_AMOUNT)}.`
    : undefined;
}

export function setsError(typed: string): string | undefined {
  return typed !== '' && parseWhole(typed, MAX_SETS) === null
    ? `Enter a whole number from 1 to ${String(MAX_SETS)}, or leave it empty.`
    : undefined;
}

export function noteError(typed: string): string | undefined {
  return CONTROL_CHARACTER.test(typed)
    ? 'Remove the tab or other control character.'
    : undefined;
}

// The checks before sending, mirroring the API's (UI draft §3.4).
// `timeIncomplete` is the browser's word that Time holds a partial value,
// which its value cannot show.
export function logFormErrors(
  values: LogFormValues,
  {
    exercises,
    timeIncomplete,
    rule,
    now,
  }: {
    exercises: readonly Exercise[];
    timeIncomplete: boolean;
    rule: LogTimeRule;
    now: Date;
  },
): LogFormErrors {
  const errors: LogFormErrors = {};
  const exercise = exercises.find(({ id }) => id === values.exerciseId);
  if (!exercise) {
    errors.exerciseId = EXERCISE_GONE_ERROR;
  } else if (!exercise.active) {
    errors.exerciseId = EXERCISE_ARCHIVED_ERROR;
  }
  const amount = amountError(values.amount);
  if (amount) errors.amount = amount;
  const sets = setsError(values.sets);
  if (sets) errors.sets = sets;
  const at = localTimeOn(values.time, now);
  if (timeIncomplete || (values.time !== '' && !at)) {
    errors.time = TIME_FORMAT_ERROR;
  } else if (at && timeChanged(values, rule)) {
    if (at > now) {
      errors.time = futureTimeError(now);
    } else if (rule.fireTime && at < minuteOf(rule.fireTime)) {
      const fired = clockValue(rule.fireTime);
      errors.time = `Enter ${fired} or later. The reminder came at ${fired}.`;
    }
  }
  const note = noteError(values.note);
  if (note) errors.note = note;
  return errors;
}

// Takes only values that passed `logFormErrors`. `at` goes only with a time
// the user changed; the fire time's own minute sends the fire time itself, so
// A22 does not refuse it (UI draft §3.3, Q6).
export function newEntryFrom(
  values: LogFormValues,
  rule: LogTimeRule,
  now: Date,
): NewEntry {
  const entry: NewEntry = {
    exerciseId: values.exerciseId,
    amount: Number(values.amount),
  };
  if (values.sets !== '') entry.sets = Number(values.sets);
  const at = timeChanged(values, rule) ? localTimeOn(values.time, now) : null;
  if (at) {
    entry.at =
      rule.fireTime && at.getTime() === minuteOf(rule.fireTime).getTime()
        ? rule.fireTime.toISOString()
        : at.toISOString();
  }
  const note = values.note.trim();
  if (note !== '') entry.note = note;
  return entry;
}

export type LogFailure =
  | { kind: 'daemon'; code: ErrorCode; message: string }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' };

export interface PlacedLogError {
  // Null puts the error above the form.
  field: LogFormField | null;
  text: string;
}

// The API's names for the entry's fields, and the form's labels for them.
const apiFields = new Map<string, { field: LogFormField; label: string }>([
  ['exerciseId', { field: 'exerciseId', label: 'Exercise' }],
  ['amount', { field: 'amount', label: 'Amount' }],
  ['sets', { field: 'sets', label: 'Sets' }],
  ['at', { field: 'time', label: 'Time' }],
  ['note', { field: 'note', label: 'Note' }],
]);

// Where a failed write of an entry shows. An invalid_request about one of the
// entry's fields shows at that field, its API path (matched by `fieldPath`,
// the field's name then the rest of the message) replaced by the label (Q13).
function placeEntryFailure(
  failure: LogFailure,
  action: 'log' | 'save',
  fieldPath: RegExp,
): PlacedLogError {
  if (failure.kind === 'daemon') {
    if (failure.code === 'unknown_exercise') {
      return { field: 'exerciseId', text: EXERCISE_GONE_ERROR };
    }
    if (failure.code === 'exercise_archived') {
      return { field: 'exerciseId', text: EXERCISE_ARCHIVED_ERROR };
    }
    if (failure.code === 'invalid_request') {
      const [, apiField = '', rest = ''] =
        fieldPath.exec(failure.message) ?? [];
      const placed = apiFields.get(apiField);
      if (placed) {
        return {
          field: placed.field,
          text: withFullStop(`${placed.label}${rest}`),
        };
      }
    }
  }
  return { field: null, text: actionErrorText(action, failure) };
}

// Where a failed log shows (GH-23 UI draft §3.5); the daemon names the field
// by its path in the request. reminder_not_open is the caller's: it turns the
// form into a manual one.
export function placeLogFailure(failure: LogFailure): PlacedLogError {
  return placeEntryFailure(failure, 'log', /^entries\.0\.(\w+)(.*)$/s);
}

// Where a failed edit shows (GH-7 UI draft §3.5); the daemon names the field
// first, then a space.
export function placeEditFailure(failure: LogFailure): PlacedLogError {
  return placeEntryFailure(failure, 'save', /^(\w+)( .*)$/s);
}

export function notOpenOfferText(reminder: Reminder, message: string): string {
  return `Couldn’t log it for the ${formatClockTime(reminder.scheduledFor)} reminder. ${withFullStop(message)} You can log it without the reminder.`;
}

// The confirmation after a 201 (UI draft §3.6). `formReminder` is the
// reminder the log was sent for; `resolved` the one the daemon resolved with
// it, which a manual log can do too (FR-6).
export function logConfirmation({
  exercise,
  entry,
  formReminder,
  resolved,
}: {
  exercise: Exercise;
  entry: NewEntry;
  formReminder: Reminder | null;
  resolved: Reminder | null;
}): string {
  const logged = `Logged ${suggestionText(exercise, entry.amount)}`;
  const at = entry.at === undefined ? '' : ` at ${formatClockTime(entry.at)}`;
  if (formReminder) {
    return `${logged}${at} for the ${formatClockTime(formReminder.scheduledFor)} reminder.`;
  }
  if (resolved) {
    return `${logged}${at}. It counts for the ${formatClockTime(resolved.scheduledFor)} reminder.`;
  }
  return `${logged}${at}.`;
}

export function closedElsewhereNotice(reminder: Reminder): string {
  return `Log form closed: the ${formatClockTime(reminder.scheduledFor)} reminder was done or skipped.`;
}

export const RESOLVED_BEFORE_OPENING_NOTICE =
  'That reminder is already done or skipped. Use Log to log something.';
