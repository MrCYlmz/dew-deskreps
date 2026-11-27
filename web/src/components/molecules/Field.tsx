import type { Ref } from 'preact';
import { useId } from 'preact/hooks';

interface FieldProps {
  label: string;
  type: 'text' | 'number' | 'time';
  hint?: string | undefined;
  error?: string | null | undefined;
  min?: number;
  max?: number;
  step?: number;
  inputMode?: 'numeric';
  maxLength?: number;
  onInput?: (value: string) => void;
  ref?: Ref<HTMLInputElement> | undefined;
}

export function Field({
  label,
  type,
  hint,
  error,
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
  // Preact types each input type apart, so the shared attributes are spread
  // into one element per type.
  const input = {
    ref: ref ?? null,
    id,
    class: 'field__input',
    min,
    max,
    step,
    inputMode,
    maxLength,
    'aria-invalid': error ? ('true' as const) : undefined,
    'aria-describedby': describedBy || undefined,
    onInput: (event: { currentTarget: HTMLInputElement }) => {
      onInput?.(event.currentTarget.value);
    },
  };
  return (
    <div class="field">
      <label class="field__label" for={id}>
        {label}
      </label>
      {type === 'number' ? (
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
