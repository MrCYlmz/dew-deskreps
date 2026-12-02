import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'preact/hooks';
import type { Exercise, NewEntry } from '../../../../src/api/contract';
import {
  amountHint,
  logFormErrors,
  newEntryFrom,
  timeHint,
  type LogFormErrors,
  type LogFormField,
  type LogFormValues,
  type LogTimeRule,
  type PlacedLogError,
} from '../../logic/logForm';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';
import { Field } from '../molecules/Field';

export interface ShownLogFailure extends PlacedLogError {
  // A new id shows the failure again, even with the same text.
  id: number;
}

interface LogFormProps {
  heading: string;
  submitLabel: string;
  // As fetched, archived ones included.
  exercises: readonly Exercise[];
  initialValues: LogFormValues;
  rule: LogTimeRule;
  busy: boolean;
  failure: ShownLogFailure | null;
  // A new value moves focus to Exercise again.
  focusRequest: number;
  onSubmit: (entry: NewEntry, exercise: Exercise) => void;
  onCancel: () => void;
}

const INVALID_FIELD = '[aria-invalid="true"]';

// The log form (GH-23 UI draft §3.3). It keeps what the user typed and every
// error it shows until the user acts again, whatever refetches meanwhile.
export function LogForm({
  heading,
  submitLabel,
  exercises,
  initialValues,
  rule,
  busy,
  failure,
  focusRequest,
  onSubmit,
  onCancel,
}: LogFormProps) {
  const headingId = useId();
  const formRef = useRef<HTMLFormElement | null>(null);
  const timeRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const [values, setValues] = useState(initialValues);
  const [errors, setErrors] = useState<LogFormErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [focusInvalid, setFocusInvalid] = useState(0);
  const shownFailure = useRef<number | null>(null);
  // The chosen exercise as last fetched, so it stays chosen under its name
  // once archived or gone (UI draft Q12).
  const lastChosen = useRef<Exercise | null>(null);

  useEffect(() => {
    (
      formRef.current?.querySelector<HTMLElement>('select') ?? cancelRef.current
    )?.focus();
  }, [focusRequest]);

  useLayoutEffect(() => {
    if (!failure || failure.id === shownFailure.current) return;
    shownFailure.current = failure.id;
    if (failure.field) {
      setErrors({ [failure.field]: failure.text });
      setFocusInvalid((count) => count + 1);
    } else {
      setAlert(failure.text);
    }
  }, [failure]);

  useLayoutEffect(() => {
    if (focusInvalid === 0) return;
    formRef.current?.querySelector<HTMLElement>(INVALID_FIELD)?.focus();
  }, [focusInvalid]);

  // Without an exercise at opening, the first one added since is chosen.
  const exerciseId =
    values.exerciseId ||
    (exercises.find((exercise) => exercise.active)?.id ?? '');
  const fetched = exercises.find((exercise) => exercise.id === exerciseId);
  if (fetched) lastChosen.current = fetched;
  const chosen =
    fetched ??
    (lastChosen.current?.id === exerciseId ? lastChosen.current : null);
  const choices = exercises.filter(
    (exercise) => exercise.active || exercise.id === exerciseId,
  );
  if (chosen && !choices.some((exercise) => exercise.id === chosen.id)) {
    choices.push(chosen);
  }

  function change(field: LogFormField, value: string): void {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([other]) => other !== field),
      ),
    );
  }

  return (
    <section aria-labelledby={headingId} aria-busy={busy ? 'true' : undefined}>
      <form
        ref={formRef}
        class="log-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          const now = new Date();
          const submitted = { ...values, exerciseId };
          const checked = logFormErrors(submitted, {
            exercises,
            timeIncomplete: timeRef.current?.validity.badInput ?? false,
            rule,
            now,
          });
          setErrors(checked);
          setAlert(null);
          if (Object.keys(checked).length > 0 || !fetched) {
            setFocusInvalid((count) => count + 1);
          } else {
            onSubmit(newEntryFrom(submitted, rule, now), fetched);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            onCancel();
          }
        }}
      >
        <h2 class="section__heading" id={headingId}>
          {heading}
        </h2>
        {alert && <Alert>{alert}</Alert>}
        {choices.length === 0 ? (
          <p class="log-status">
            No exercise to log. Add one under Exercises first.
          </p>
        ) : (
          <div class="log-form__fields">
            <Field
              label="Exercise"
              type="text"
              options={choices.map((exercise) => ({
                value: exercise.id,
                label: exercise.name,
              }))}
              value={exerciseId}
              error={errors.exerciseId}
              onInput={(id) => {
                change('exerciseId', id);
              }}
            />
            <Field
              label="Amount"
              type="number"
              value={values.amount}
              min={1}
              max={10_000}
              step={1}
              inputMode="numeric"
              hint={chosen ? amountHint(chosen.unit) : undefined}
              error={errors.amount}
              onInput={(typed) => {
                change('amount', typed);
              }}
            />
            <Field
              label="Sets"
              type="number"
              value={values.sets}
              min={1}
              max={100}
              step={1}
              inputMode="numeric"
              hint="Optional, 1 to 100."
              error={errors.sets}
              onInput={(typed) => {
                change('sets', typed);
              }}
            />
            <Field
              ref={timeRef}
              label="Time"
              type="time"
              value={values.time}
              hint={timeHint(rule.fireTime)}
              error={errors.time}
              onInput={(typed) => {
                change('time', typed);
              }}
            />
            <div class="log-form__wide">
              <Field
                label="Note"
                type="text"
                value={values.note}
                maxLength={500}
                hint="Optional, one line, up to 500 characters."
                error={errors.note}
                onInput={(typed) => {
                  change('note', typed);
                }}
              />
            </div>
          </div>
        )}
        <div class="button-row">
          {choices.length > 0 && (
            <Button variant="primary" type="submit" busy={busy}>
              {submitLabel}
            </Button>
          )}
          <Button ref={cancelRef} busy={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}
