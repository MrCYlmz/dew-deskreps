import type { Ref } from 'preact';
import { useId } from 'preact/hooks';

interface CheckboxFieldProps {
  label: string;
  hint?: string | undefined;
  error?: string | null | undefined;
  checked: boolean;
  onChange: (checked: boolean) => void;
  ref?: Ref<HTMLInputElement> | undefined;
}

export function CheckboxField({
  label,
  hint,
  error,
  checked,
  onChange,
  ref,
}: CheckboxFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint && hintId, error && errorId]
    .filter(Boolean)
    .join(' ');
  return (
    <div class="checkbox-field">
      <input
        ref={ref ?? null}
        id={id}
        type="checkbox"
        class="checkbox-field__input"
        checked={checked}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => {
          onChange(event.currentTarget.checked);
        }}
      />
      <label class="checkbox-field__label" for={id}>
        {label}
      </label>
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
