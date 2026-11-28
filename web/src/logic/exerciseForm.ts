import type {
  Category,
  ErrorCode,
  Exercise,
  PatchExerciseRequest,
  PostExerciseRequest,
  Unit,
} from '../../../src/api/contract';
import { actionErrorText, withFullStop } from './actionError';

// What the form holds while the user types: the targets as typed.
export interface ExerciseFormValues {
  name: string;
  unit: Unit;
  category: Category;
  defaultTarget: string;
  maxTarget: string;
  disabled: boolean;
}

export type ExerciseFormField = keyof ExerciseFormValues;

export type ExerciseFormErrors = Partial<Record<ExerciseFormField, string>>;

// Field names as the API sends them, in form order.
const FORM_FIELDS: readonly ExerciseFormField[] = [
  'name',
  'unit',
  'category',
  'defaultTarget',
  'maxTarget',
  'disabled',
];

// The labels without their "(optional)" or "(locked)" marker.
export const exerciseFieldLabels: Record<ExerciseFormField, string> = {
  name: 'Name',
  unit: 'Unit',
  category: 'Category',
  defaultTarget: 'Default target',
  maxTarget: 'Max target',
  disabled: 'Disabled',
};

// The add form's defaults (UI draft §3.3, open question 6).
export const newExerciseValues: ExerciseFormValues = {
  name: '',
  unit: 'reps',
  category: 'push',
  defaultTarget: '',
  maxTarget: '',
  disabled: false,
};

export function formValuesOf(exercise: Exercise): ExerciseFormValues {
  return {
    name: exercise.name,
    unit: exercise.unit,
    category: exercise.category,
    defaultTarget: String(exercise.defaultTarget),
    maxTarget:
      exercise.maxTarget === undefined ? '' : String(exercise.maxTarget),
    disabled: exercise.disabled,
  };
}

const MIN_TARGET = 1;
const MAX_TARGET = 1000;

// A whole number from 1 to 1000 as typed, or null (§3.3).
function parseTarget(typed: string): number | null {
  if (!/^\d+$/.test(typed)) return null;
  const target = Number(typed);
  return target >= MIN_TARGET && target <= MAX_TARGET ? target : null;
}

// The checks before sending, mirroring the API's (UI draft §3.4); control
// characters in the name are left to the API (open question 9).
export function exerciseFormErrors(
  values: ExerciseFormValues,
): ExerciseFormErrors {
  const errors: ExerciseFormErrors = {};
  if (values.name.trim() === '') errors.name = 'Enter a name.';
  const defaultTarget = parseTarget(values.defaultTarget);
  if (defaultTarget === null) {
    errors.defaultTarget = 'Enter a whole number from 1 to 1000.';
  }
  if (values.maxTarget !== '') {
    const maxTarget = parseTarget(values.maxTarget);
    if (maxTarget === null) {
      errors.maxTarget =
        'Enter a whole number from 1 to 1000, or leave it empty.';
    } else if (defaultTarget !== null && maxTarget < defaultTarget) {
      errors.maxTarget = `Enter at least the default target, ${values.defaultTarget}, or leave it empty.`;
    }
  }
  return errors;
}

export function firstInvalidField(
  errors: ExerciseFormErrors,
): ExerciseFormField | null {
  return FORM_FIELDS.find((field) => errors[field] !== undefined) ?? null;
}

// The request builders take only values that passed `exerciseFormErrors`.

// The name trimmed, an empty max target left out (UI draft §3.3).
export function addRequestFrom(
  values: ExerciseFormValues,
): PostExerciseRequest {
  return {
    name: values.name.trim(),
    unit: values.unit,
    category: values.category,
    defaultTarget: Number(values.defaultTarget),
    ...(values.maxTarget === '' ? {} : { maxTarget: Number(values.maxTarget) }),
    disabled: values.disabled,
  };
}

// Only what differs from the exercise as last fetched, so a field another
// tab changed is never overwritten; a locked unit is never sent. Null when
// nothing differs (UI draft §3.3, open question 5).
export function changesFrom(
  exercise: Exercise,
  values: ExerciseFormValues,
): PatchExerciseRequest | null {
  const changes: PatchExerciseRequest = {};
  const name = values.name.trim();
  if (name !== exercise.name) changes.name = name;
  if (!exercise.hasEntries && values.unit !== exercise.unit) {
    changes.unit = values.unit;
  }
  if (values.category !== exercise.category) {
    changes.category = values.category;
  }
  const defaultTarget = Number(values.defaultTarget);
  if (defaultTarget !== exercise.defaultTarget) {
    changes.defaultTarget = defaultTarget;
  }
  const maxTarget =
    values.maxTarget === '' ? undefined : Number(values.maxTarget);
  if (maxTarget !== exercise.maxTarget) changes.maxTarget = maxTarget ?? null;
  if (values.disabled !== exercise.disabled) {
    changes.disabled = values.disabled;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

export type FormFailure =
  | { kind: 'daemon'; code: ErrorCode; message: string }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' };

export interface PlacedError {
  // Null puts the error above the form.
  field: ExerciseFormField | null;
  text: string;
}

// Where a failed add or save shows (UI draft §3.4): the two codes the form
// places by code get the UI's own text; an invalid_request whose first word
// is a form field's API name shows at that field under its label.
export function placeFormFailure(
  action: 'add' | 'save',
  failure: FormFailure,
): PlacedError {
  if (failure.kind === 'daemon') {
    if (failure.code === 'exercise_name_taken') {
      return {
        field: 'name',
        text: 'This name is taken by another exercise, maybe an archived one. Choose another name.',
      };
    }
    if (failure.code === 'exercise_has_entries') {
      return {
        field: 'unit',
        text: 'This exercise has entries now, so its unit can’t change.',
      };
    }
    if (failure.code === 'invalid_request') {
      const [firstWord = '', ...rest] = failure.message.split(' ');
      const field = FORM_FIELDS.find((each) => each === firstWord);
      if (field) {
        return {
          field,
          text: withFullStop([exerciseFieldLabels[field], ...rest].join(' ')),
        };
      }
    }
  }
  return { field: null, text: actionErrorText(action, failure) };
}

export const units = ['reps', 'seconds'] as const satisfies readonly Unit[];

export const categories = [
  'push',
  'pull',
  'legs',
  'core',
  'mobility',
] as const satisfies readonly Category[];
