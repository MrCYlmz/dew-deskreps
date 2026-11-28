import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Exercise } from '../../../../src/api/contract';
import {
  formValuesOf,
  newExerciseValues,
  type ExerciseFormValues,
} from '../../logic/exerciseForm';
import { exerciseDetails } from '../../logic/exerciseList';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';
import { Tag } from '../atoms/Tag';
import { Confirmation } from '../molecules/Confirmation';
import { ItemSummary } from '../molecules/ItemSummary';
import { ExerciseForm, type ShownFormFailure } from './ExerciseForm';

// The one form or confirmation open in the view (UI draft §3.3).
export type ExercisePanel =
  | { kind: 'add' }
  | { kind: 'edit'; exerciseId: string }
  | { kind: 'remove'; exerciseId: string };

export type ExerciseFocusTarget =
  | { kind: 'add' }
  | { kind: 'heading' }
  | { kind: 'edit'; exerciseId: string }
  | { kind: 'remove'; exerciseId: string };

export interface ExerciseFocusRequest {
  // A new id moves focus again, even to the same target.
  id: number;
  target: ExerciseFocusTarget;
}

export interface ExerciseRowStatus {
  // Disable or enable in flight, and its error.
  toggleBusy: boolean;
  toggleError: string | null;
  removeBusy: boolean;
  removeError: string | null;
}

interface ActiveExercisesProps {
  // In the order shown.
  exercises: readonly Exercise[];
  panel: ExercisePanel | null;
  // While a save is in flight, Add, every Edit and every Remove are busy too,
  // so no other form or confirmation opens and the save's answer always has
  // its form to land in.
  formBusy: boolean;
  formFailure: ShownFormFailure | null;
  rowStatus: (exerciseId: string) => ExerciseRowStatus;
  focus: ExerciseFocusRequest | null;
  onOpen: (panel: ExercisePanel) => void;
  onClose: () => void;
  onAdd: (values: ExerciseFormValues) => void;
  onSave: (exercise: Exercise, values: ExerciseFormValues) => void;
  onToggleDisabled: (exercise: Exercise) => void;
  onRemove: (exercise: Exercise) => void;
}

function keyOf(target: ExerciseFocusTarget): string {
  return target.kind === 'edit' || target.kind === 'remove'
    ? `${target.kind}:${target.exerciseId}`
    : target.kind;
}

export function ActiveExercises({
  exercises,
  panel,
  formBusy,
  formFailure,
  rowStatus,
  focus,
  onOpen,
  onClose,
  onAdd,
  onSave,
  onToggleDisabled,
  onRemove,
}: ActiveExercisesProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const focusTargets = useRef(new Map<string, HTMLElement>());
  const targetRef = (target: ExerciseFocusTarget) => {
    const key = keyOf(target);
    return (element: HTMLElement | null) => {
      if (element) focusTargets.current.set(key, element);
      else focusTargets.current.delete(key);
    };
  };

  // Focus moves only while it is in the section or was lost with an element
  // that went, never away from what the user moved to meanwhile.
  useLayoutEffect(() => {
    if (!focus) return;
    const active = document.activeElement;
    const inSection =
      active !== null && (sectionRef.current?.contains(active) ?? false);
    if (inSection || active === null || active === document.body) {
      focusTargets.current.get(keyOf(focus.target))?.focus();
    }
  }, [focus]);

  const form = (exercise: Exercise | null) => (
    <ExerciseForm
      heading={exercise ? `Edit ${exercise.name}` : 'Add exercise'}
      submitLabel={exercise ? 'Save' : 'Add exercise'}
      initialValues={exercise ? formValuesOf(exercise) : newExerciseValues}
      unitLock={
        exercise?.hasEntries
          ? {
              unit: exercise.unit,
              hint: `Locked because ${exercise.name} has entries.`,
            }
          : null
      }
      busy={formBusy}
      failure={formFailure}
      onSubmit={(values) => {
        if (exercise) onSave(exercise, values);
        else onAdd(values);
      }}
      onCancel={onClose}
    />
  );

  return (
    <section ref={sectionRef}>
      <h2
        ref={targetRef({ kind: 'heading' })}
        class="section__heading"
        tabindex={-1}
      >
        Exercises
      </h2>
      <div class="exercises-add">
        {panel?.kind === 'add' ? (
          form(null)
        ) : (
          <Button
            ref={targetRef({ kind: 'add' })}
            busy={formBusy}
            onClick={() => {
              onOpen({ kind: 'add' });
            }}
          >
            Add exercise
          </Button>
        )}
      </div>
      {exercises.length === 0 ? (
        <p class="list-empty">
          No active exercises. Add one, so reminders can suggest it.
        </p>
      ) : (
        <ul class="exercise-list">
          {exercises.map((exercise) => {
            const { id, name } = exercise;
            const status = rowStatus(id);
            const editing = panel?.kind === 'edit' && panel.exerciseId === id;
            const removing =
              panel?.kind === 'remove' && panel.exerciseId === id;
            return (
              <li
                key={id}
                class={
                  editing
                    ? 'exercise-row exercise-row--editing'
                    : 'exercise-row'
                }
                aria-busy={
                  status.toggleBusy || status.removeBusy ? 'true' : undefined
                }
              >
                {editing ? (
                  form(exercise)
                ) : (
                  <>
                    <ItemSummary
                      title={name}
                      marks={exercise.disabled && <Tag>Disabled</Tag>}
                      details={exerciseDetails(exercise)}
                    />
                    {!removing && (
                      <div class="button-row">
                        <Button
                          ref={targetRef({ kind: 'edit', exerciseId: id })}
                          busy={status.toggleBusy || formBusy}
                          label={`Edit, ${name}`}
                          onClick={() => {
                            onOpen({ kind: 'edit', exerciseId: id });
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          busy={status.toggleBusy}
                          label={`${exercise.disabled ? 'Enable' : 'Disable'}, ${name}`}
                          onClick={() => {
                            onToggleDisabled(exercise);
                          }}
                        >
                          {exercise.disabled ? 'Enable' : 'Disable'}
                        </Button>
                        <Button
                          ref={targetRef({ kind: 'remove', exerciseId: id })}
                          busy={status.toggleBusy || formBusy}
                          label={`Remove, ${name}`}
                          onClick={() => {
                            onOpen({ kind: 'remove', exerciseId: id });
                          }}
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                    {(removing || status.toggleError) && (
                      <div class="exercise-row__extra">
                        {removing && (
                          <Confirmation
                            question={`Remove ${name}?`}
                            text="Its entries stay in the history. It moves to the archived list, and this can’t be undone in this version."
                            confirmLabel="Remove"
                            cancelLabel="Cancel"
                            busy={status.removeBusy}
                            error={status.removeError}
                            onConfirm={() => {
                              onRemove(exercise);
                            }}
                            onCancel={onClose}
                          />
                        )}
                        {status.toggleError && (
                          <Alert>{status.toggleError}</Alert>
                        )}
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
