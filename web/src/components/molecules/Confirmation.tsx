import { useEffect, useId, useRef } from 'preact/hooks';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';

interface ConfirmationProps {
  question: string;
  text: string;
  confirmLabel: string;
  cancelLabel: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

// Focus starts on Cancel, so a second Enter does not confirm; Escape cancels,
// except while the answer is awaited (UI draft §3.6, open question 11).
export function Confirmation({
  question,
  text,
  confirmLabel,
  cancelLabel,
  busy,
  error,
  onConfirm,
  onCancel,
}: ConfirmationProps) {
  const questionId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  return (
    <div
      role="group"
      aria-labelledby={questionId}
      class="confirmation"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <p class="confirmation__question" id={questionId}>
        {question}
      </p>
      <p class="confirmation__text">{text}</p>
      <div class="button-row">
        <Button variant="primary" busy={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button ref={cancelRef} busy={busy} onClick={onCancel}>
          {cancelLabel}
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
