import { useEffect, useRef } from 'preact/hooks';
import { Button } from '../atoms/Button';
import { Field } from './Field';

interface ChoiceFormProps {
  legend: string;
  choices: readonly string[];
  textLabel: string;
  textHint: string;
  maxLength: number;
  submitLabel: string;
  cancelLabel: string;
  busy: boolean;
  onChoose: (choice: string) => void;
  onSubmitText: (text: string) => void;
  onCancel: () => void;
}

// One button per choice acts at once; the free text needs the submit button
// or Enter. Escape cancels. Focus starts on the first choice, or on the text
// field without choices.
export function ChoiceForm({
  legend,
  choices,
  textLabel,
  textHint,
  maxLength,
  submitLabel,
  cancelLabel,
  busy,
  onChoose,
  onSubmitText,
  onCancel,
}: ChoiceFormProps) {
  const firstChoiceRef = useRef<HTMLButtonElement | null>(null);
  const textRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    (firstChoiceRef.current ?? textRef.current)?.focus();
  }, []);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onSubmitText(textRef.current?.value ?? '');
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <fieldset class="choice-form">
        <legend class="choice-form__legend">{legend}</legend>
        {choices.length > 0 && (
          <div class="button-row">
            {choices.map((choice, position) => (
              <Button
                key={choice}
                ref={position === 0 ? firstChoiceRef : undefined}
                busy={busy}
                onClick={() => {
                  onChoose(choice);
                }}
              >
                {choice}
              </Button>
            ))}
          </div>
        )}
        <Field
          ref={textRef}
          label={textLabel}
          type="text"
          hint={textHint}
          maxLength={maxLength}
        />
        <div class="button-row">
          <Button variant="primary" type="submit" busy={busy}>
            {submitLabel}
          </Button>
          <Button busy={busy} onClick={onCancel}>
            {cancelLabel}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
