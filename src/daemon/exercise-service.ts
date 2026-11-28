import { randomUUID } from 'node:crypto';

import { nameTaken, sameName } from '../domain/exercises.js';
import {
  MAX_EXERCISES,
  type Category,
  type DataFile,
  type Exercise,
  type Unit,
} from '../domain/types.js';
import { RequestRefused, type ReminderService } from './reminder-service.js';

// The name arrives trimmed and the targets within their bounds (§3.3); the
// rules between fields and against the stored data are checked here.
export interface NewExercise {
  name: string;
  unit: Unit;
  category: Category;
  defaultTarget: number;
  maxTarget?: number | undefined;
  dailyGoal?: number | undefined;
  favorite?: boolean | undefined;
  disabled?: boolean | undefined;
}

// null clears maxTarget or dailyGoal; `active` only archives (unarchive is
// #36).
export interface ExerciseChanges {
  name?: string | undefined;
  unit?: Unit | undefined;
  category?: Category | undefined;
  defaultTarget?: number | undefined;
  maxTarget?: number | null | undefined;
  dailyGoal?: number | null | undefined;
  favorite?: boolean | undefined;
  disabled?: boolean | undefined;
  active?: false | undefined;
}

export interface StoredExercise {
  exercise: Exercise;
  hasEntries: boolean;
}

export interface ExerciseService {
  add(request: NewExercise): Promise<StoredExercise>;
  change(id: string, changes: ExerciseChanges): Promise<StoredExercise>;
}

const CHANGEABLE_FIELDS = [
  'name',
  'unit',
  'category',
  'defaultTarget',
  'maxTarget',
  'dailyGoal',
  'favorite',
  'disabled',
  'active',
] as const satisfies readonly (keyof Exercise)[];

// FR-14 to FR-16. The changes run through the reminder service, so they take
// turns with its own and a changed suggestion goes out as state (§7 Events).
export function createExerciseService(
  reminders: Pick<ReminderService, 'changeData'>,
): ExerciseService {
  return {
    add: (request) =>
      reminders.changeData('exercises', (data, now) => {
        // A taken name before the limit (decisions 2026-11-28).
        refuseTakenName(data, request.name);
        if (data.exercises.length >= MAX_EXERCISES) {
          throw new RequestRefused(
            'limit_reached',
            `At most ${String(MAX_EXERCISES)} exercises can be stored`,
          );
        }
        const exercise: Exercise = {
          id: randomUUID(),
          name: request.name,
          unit: request.unit,
          category: request.category,
          defaultTarget: request.defaultTarget,
          ...(request.maxTarget !== undefined && {
            maxTarget: request.maxTarget,
          }),
          ...(request.dailyGoal !== undefined && {
            dailyGoal: request.dailyGoal,
          }),
          favorite: request.favorite ?? false,
          disabled: request.disabled ?? false,
          active: true,
          createdAt: now.toISOString(),
        };
        return {
          next: { ...data, exercises: [...data.exercises, exercise] },
          answer: { exercise, hasEntries: false },
        };
      }),

    // Rule order (decisions 2026-11-28): archived, taken name, unit change
    // with entries, maxTarget below defaultTarget after the change.
    change: (id, changes) =>
      reminders.changeData('exercises', (data) => {
        const stored = data.exercises.find((exercise) => exercise.id === id);
        if (stored === undefined) {
          throw new RequestRefused('not_found', 'No such exercise');
        }
        // Archived exercises are read-only until unarchiving (#36).
        if (!stored.active) {
          throw new RequestRefused(
            'exercise_archived',
            'The exercise is archived',
          );
        }
        // Its own name is not checked against the others, so an exercise
        // that already clashes in a hand-edited file stays editable.
        if (
          changes.name !== undefined &&
          !sameName(changes.name, stored.name)
        ) {
          refuseTakenName(data, changes.name, id);
        }
        // A53: an exercise has entries once any entry names it.
        const logged = data.entries.some(({ exerciseId }) => exerciseId === id);
        if (
          changes.unit !== undefined &&
          changes.unit !== stored.unit &&
          logged
        ) {
          throw new RequestRefused(
            'exercise_has_entries',
            'The unit cannot change once the exercise has entries',
          );
        }
        const exercise = changed(stored, changes);
        if (
          exercise.maxTarget !== undefined &&
          exercise.maxTarget < exercise.defaultTarget
        ) {
          throw new RequestRefused(
            'invalid_request',
            'maxTarget must not be below defaultTarget',
          );
        }
        // Nothing changed: no write and no event (decisions 2026-11-28).
        const same = CHANGEABLE_FIELDS.every(
          (field) => exercise[field] === stored[field],
        );
        return {
          next: same
            ? undefined
            : {
                ...data,
                exercises: data.exercises.map((other) =>
                  other.id === id ? exercise : other,
                ),
              },
          answer: { exercise, hasEntries: logged },
        };
      }),
  };
}

function refuseTakenName(data: DataFile, name: string, ownId?: string): void {
  if (nameTaken(data.exercises, name, ownId)) {
    throw new RequestRefused(
      'exercise_name_taken',
      'Another exercise has this name',
    );
  }
}

function changed(stored: Exercise, changes: ExerciseChanges): Exercise {
  const maxTarget =
    changes.maxTarget === null
      ? undefined
      : (changes.maxTarget ?? stored.maxTarget);
  const dailyGoal =
    changes.dailyGoal === null
      ? undefined
      : (changes.dailyGoal ?? stored.dailyGoal);
  return {
    id: stored.id,
    name: changes.name ?? stored.name,
    unit: changes.unit ?? stored.unit,
    category: changes.category ?? stored.category,
    defaultTarget: changes.defaultTarget ?? stored.defaultTarget,
    ...(maxTarget !== undefined && { maxTarget }),
    ...(dailyGoal !== undefined && { dailyGoal }),
    favorite: changes.favorite ?? stored.favorite,
    disabled: changes.disabled ?? stored.disabled,
    active: changes.active ?? stored.active,
    createdAt: stored.createdAt,
  };
}
