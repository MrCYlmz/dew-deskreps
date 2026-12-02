import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'preact/hooks';
import type { Unit } from '../../../../src/api/contract';
import {
  categories,
  exerciseFormErrors,
  units,
  type ExerciseFormErrors,
  type ExerciseFormField,
  type ExerciseFormValues,
} from '../../logic/exerciseForm';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';
import { CheckboxField } from '../molecules/CheckboxField';
import { Field, type FieldOption } from '../molecules/Field';

export interface ShownFormFailure {
  // A new id shows the failure again, even with the same text.
  id: number;
  // Null puts it above the form.
  field: ExerciseFormField | null;
  text: string;
}

interface ExerciseFormProps {
  heading: string;
  submitLabel: string;
  initialValues: ExerciseFormValues;
  // Set while the exercise has entries: the stored unit is then shown
  // read-only, with the hint saying why.
  unitLock: { unit: Unit; hint: string } | null;
  busy: boolean;
  failure: ShownFormFailure | null;
  onSubmit: (values: ExerciseFormValues) => void;
  onCancel: () => void;
}

const INVALID_FIELD = '[aria-invalid="true"]';

// Units and categories show as the API names them.
const asOption = (name: string): FieldOption => ({ value: name, label: name });

// The add and edit form (UI draft §3.3, §3.4). It keeps what the user typed
// and every error it shows until the user acts again, whatever the list
// refetches meanwhile.
export function ExerciseForm({
  heading,
  submitLabel,
  initialValues,
  unitLock,
  busy,
  failure,
  onSubmit,
  onCancel,
}: ExerciseFormProps) {
  const headingId = useId();
  const formRef = useRef<HTMLFormElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const [values, setValues] = useState(initialValues);
  const [errors, setErrors] = useState<ExerciseFormErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [focusInvalid, setFocusInvalid] = useState(0);
  const shownFailure = useRef<number | null>(null);

  useEffect(() => {
    nameRef.current?.focus();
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

  // Locking swaps the unit's select for a read-only input; focus on the
  // select would be lost with it.
  const locked = unitLock !== null;
  const wasLocked = useRef(locked);
  useLayoutEffect(() => {
    if (locked === wasLocked.current) return;
    wasLocked.current = locked;
    const active = document.activeElement;
    if (locked && (active === null || active === document.body)) {
      formRef.current?.querySelector<HTMLElement>('[readonly]')?.focus();
    }
  }, [locked]);

  function change<Field extends ExerciseFormField>(
    field: Field,
    value: ExerciseFormValues[Field],
  ): void {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([other]) => other !== field),
      ),
    );
  }

  return (
    <form
      ref={formRef}
      class="exercise-form"
      noValidate
      aria-labelledby={headingId}
      aria-busy={busy ? 'true' : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const checked = exerciseFormErrors(values);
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
      <h3 class="exercise-form__heading" id={headingId}>
        {heading}
      </h3>
      {alert && <Alert>{alert}</Alert>}
      <Field
        ref={nameRef}
        label="Name"
        type="text"
        value={values.name}
        maxLength={60}
        hint="Up to 60 characters. Each name can be used once, archived exercises included."
        error={errors.name}
        onInput={(name) => {
          change('name', name);
        }}
      />
      <div class="form-pair">
        {unitLock === null ? (
          <Field
            label="Unit"
            type="text"
            options={units.map(asOption)}
            value={values.unit}
            error={errors.unit}
            onInput={(typed) => {
              const unit = units.find((each) => each === typed);
              if (unit) change('unit', unit);
            }}
          />
        ) : (
          <Field
            label="Unit (locked)"
            type="text"
            value={unitLock.unit}
            readOnly
            hint={unitLock.hint}
            error={errors.unit}
          />
        )}
        <Field
          label="Category"
          type="text"
          options={categories.map(asOption)}
          value={values.category}
          error={errors.category}
          onInput={(typed) => {
            const category = categories.find((each) => each === typed);
            if (category) change('category', category);
          }}
        />
      </div>
      <div class="form-pair">
        <Field
          label="Default target"
          type="number"
          value={values.defaultTarget}
          min={1}
          max={1000}
          step={1}
          inputMode="numeric"
          hint="The amount a reminder suggests: 1 to 1000."
          error={errors.defaultTarget}
          onInput={(typed) => {
            change('defaultTarget', typed);
          }}
        />
        <Field
          label="Max target (optional)"
          type="number"
          value={values.maxTarget}
          min={1}
          max={1000}
          step={1}
          inputMode="numeric"
          hint="The most a suggestion may ask for: 1 to 1000, at least the default target. Leave it empty for no limit."
          error={errors.maxTarget}
          onInput={(typed) => {
            change('maxTarget', typed);
          }}
        />
      </div>
      <CheckboxField
        label="Disabled"
        checked={values.disabled}
        hint="Not suggested by reminders. You can still log it."
        error={errors.disabled}
        onChange={(disabled) => {
          change('disabled', disabled);
        }}
      />
      <div class="button-row">
        <Button variant="primary" type="submit" busy={busy}>
          {submitLabel}
        </Button>
        <Button busy={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
