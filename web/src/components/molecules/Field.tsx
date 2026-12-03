import type { Ref } from 'preact';
import { useId } from 'preact/hooks';

export interface FieldOption {
  value: string;
  label: string;
}

interface FieldProps {
  label: string;
  type: 'text' | 'number' | 'time';
  hint?: string | undefined;
  error?: string | null | undefined;
  // Without it the input keeps what the user types on its own.
  value?: string;
  // Renders a select of these options in place of the input.
  options?: readonly FieldOption[] | undefined;
  readOnly?: boolean;
  min?: number;
  max?: number;
  step?: number;
  inputMode?: 'numeric';
  maxLength?: number;
  onInput?: (value: string) => void;
  // The input's; a select takes none.
  ref?: Ref<HTMLInputElement> | undefined;
}

export function Field({
  label,
  type,
  hint,
  error,
  value,
  options,
  readOnly,
  min,
  max,
  step,
  inputMode,
  maxLength,
  onInput,
  ref,
}: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint && hintId, error && errorId]
    .filter(Boolean)
    .join(' ');
  const shared = {
    id,
    class: 'field__input',
    value,
    'aria-invalid': error ? ('true' as const) : undefined,
    'aria-describedby': describedBy || undefined,
    onInput: (event: {
      currentTarget: HTMLInputElement | HTMLSelectElement;
    }) => {
      onInput?.(event.currentTarget.value);
    },
  };
  // Preact types each input type apart, so the input's attributes are spread
  // into one element per type.
  const input = {
    ...shared,
    ref: ref ?? null,
    readOnly,
    min,
    max,
    step,
    inputMode,
    maxLength,
  };
  return (
    <div class="field">
      <label class="field__label" for={id}>
        {label}
      </label>
      {options ? (
        <select {...shared}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : type === 'number' ? (
        <input type="number" {...input} />
      ) : type === 'time' ? (
        <input type="time" {...input} />
      ) : (
        <input type="text" {...input} />
      )}
      {hint && (
        <p class="field__hint" id={hintId}>
          {hint}
        </p>
      )}
      {error && (
        <p class="field__error" id={errorId}>
          <span>Error:</span> {error}
        </p>
      )}
    </div>
  );
}
