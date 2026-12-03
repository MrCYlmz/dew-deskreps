import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'preact/hooks';
import type { Exercise, LogEntry } from '../../../../src/api/contract';
import {
  archivedExerciseHint,
  entryEditErrors,
  entryExerciseChoices,
  entryFormValues,
} from '../../logic/entryEdit';
import { formatClockTime } from '../../logic/formatClockTime';
import {
  amountHint,
  type LogFormErrors,
  type LogFormField,
  type LogFormValues,
} from '../../logic/logForm';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';
import { Field } from '../molecules/Field';
import type { ShownLogFailure } from './LogForm';

interface EntryEditFormProps {
  // As last fetched: the fields the user has not touched follow it.
  entry: LogEntry;
  // As fetched, archived ones included.
  exercises: readonly Exercise[];
  busy: boolean;
  failure: ShownLogFailure | null;
  onSubmit: (values: LogFormValues) => void;
  onCancel: () => void;
}

const INVALID_FIELD = '[aria-invalid="true"]';

// The edit form in an entry's row (GH-7 UI draft §3.5). A field keeps what the
// user typed once touched; until then it shows the entry as last fetched
// (decisions 2026-12-03, gap 1). Errors stay until the user acts again.
export function EntryEditForm({
  entry,
  exercises,
  busy,
  failure,
  onSubmit,
  onCancel,
}: EntryEditFormProps) {
  const headingId = useId();
  const formRef = useRef<HTMLFormElement | null>(null);
  const timeRef = useRef<HTMLInputElement | null>(null);
  const [typed, setTyped] = useState<Partial<LogFormValues>>({});
  const [errors, setErrors] = useState<LogFormErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [focusInvalid, setFocusInvalid] = useState(0);
  const shownFailure = useRef<number | null>(null);
  // The chosen exercise as last fetched, so it stays chosen under its name
  // once archived or gone.
  const lastChosen = useRef<Exercise | null>(null);

  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('select')?.focus();
  }, []);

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

  const values = { ...entryFormValues(entry), ...typed };
  const { chosen, archivedCurrent, choices } = entryExerciseChoices(
    exercises,
    entry,
    values.exerciseId,
    lastChosen.current,
  );
  lastChosen.current = chosen;

  function change(field: LogFormField, value: string): void {
    setTyped((current) => ({ ...current, [field]: value }));
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([other]) => other !== field),
      ),
    );
  }

  return (
    <form
      ref={formRef}
      class="log-form"
      noValidate
      aria-labelledby={headingId}
      aria-busy={busy ? 'true' : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const checked = entryEditErrors(values, {
          entry,
          exercises,
          timeIncomplete: timeRef.current?.validity.badInput ?? false,
          now: new Date(),
        });
        setErrors(checked);
        setAlert(null);
        if (Object.keys(checked).length > 0) {
          setFocusInvalid((count) => count + 1);
        } else {
          onSubmit(values);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <h4 class="section__heading" id={headingId}>
        {`Edit the ${formatClockTime(entry.at)} entry`}
      </h4>
      {alert && <Alert>{alert}</Alert>}
      <div class="log-form__fields">
        <Field
          label="Exercise"
          type="text"
          options={choices.map((exercise) => ({
            value: exercise.id,
            label:
              exercise === archivedCurrent
                ? `${exercise.name} (archived)`
                : exercise.name,
          }))}
          value={values.exerciseId}
          hint={
            archivedCurrent ? archivedExerciseHint(archivedCurrent) : undefined
          }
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
          onInput={(amount) => {
            change('amount', amount);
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
          hint="Optional, 1 to 100. Leave it empty for none."
          error={errors.sets}
          onInput={(sets) => {
            change('sets', sets);
          }}
        />
        <Field
          ref={timeRef}
          label="Time"
          type="time"
          value={values.time}
          hint="Today, up to now."
          error={errors.time}
          onInput={(time) => {
            change('time', time);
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
            onInput={(note) => {
              change('note', note);
            }}
          />
        </div>
      </div>
      <div class="button-row">
        <Button variant="primary" type="submit" busy={busy}>
          Save
        </Button>
        <Button busy={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
