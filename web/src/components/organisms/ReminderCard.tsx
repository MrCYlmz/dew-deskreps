import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'preact/hooks';
import type { SkipRequest } from '../../../../src/api/contract';
import type { DeferredWait } from '../../logic/meetingStatus';
import { skipRequestFrom } from '../../logic/skipRequest';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';
import { ChoiceForm } from '../molecules/ChoiceForm';

interface ReminderCardProps {
  status: 'pending' | 'snoozed' | 'deferred';
  // Local time the snooze ends, as shown ("10:55", "00:05 tomorrow").
  snoozedUntil: string | undefined;
  // What a deferred reminder waits for; the heading says it.
  deferredWait: DeferredWait;
  // Null without a usable suggestion: then there is nothing to log (FR-8).
  suggestion: string | null;
  snoozeMinutes: number;
  skipReasons: readonly string[];
  busy: boolean;
  error: string | null;
  onDone: () => void;
  onSnooze: () => void;
  onSkip: (request: SkipRequest) => void;
  onLogOther: () => void;
}

const deferredHeadings: Record<DeferredWait, string> = {
  meeting: 'Waiting for your meeting to end',
  resume: 'Back shortly: your meeting ended',
  pause: 'Back after the pause: your meeting ended',
};

function headingOf(
  status: ReminderCardProps['status'],
  snoozedUntil: string | undefined,
  deferredWait: DeferredWait,
): string {
  switch (status) {
    case 'pending':
      return 'Time to move';
    case 'snoozed':
      return snoozedUntil ? `Snoozed until ${snoozedUntil}` : 'Snoozed';
    case 'deferred':
      return deferredHeadings[deferredWait];
  }
}

export function ReminderCard({
  status,
  snoozedUntil,
  deferredWait,
  suggestion,
  snoozeMinutes,
  skipReasons,
  busy,
  error,
  onDone,
  onSnooze,
  onSkip,
  onLogOther,
}: ReminderCardProps) {
  const headingId = useId();
  const [askingWhy, setAskingWhy] = useState(false);
  const skipButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusSkipOnClose = useRef(false);
  const skipSent = useRef(false);

  useEffect(() => {
    if (!askingWhy && focusSkipOnClose.current) {
      focusSkipOnClose.current = false;
      skipButtonRef.current?.focus();
    }
  }, [askingWhy]);

  // A failed skip closes the picker, so its error shows by the buttons, and
  // focus goes to Skip next to it. A layout effect, so the picker never shows
  // next to the error.
  useLayoutEffect(() => {
    if (busy || !skipSent.current) return;
    skipSent.current = false;
    if (error) {
      focusSkipOnClose.current = true;
      setAskingWhy(false);
    }
  }, [busy, error]);

  const pending = status === 'pending';
  return (
    <section aria-labelledby={headingId}>
      <div
        class={
          pending ? 'reminder-card reminder-card--pending' : 'reminder-card'
        }
        aria-busy={busy ? 'true' : undefined}
      >
        <h2 class="reminder-card__heading" id={headingId} tabindex={-1}>
          {headingOf(status, snoozedUntil, deferredWait)}
        </h2>
        {suggestion ? (
          <p class={pending ? 'suggestion suggestion--display' : 'suggestion'}>
            {suggestion}
          </p>
        ) : (
          pending && <p class="suggestion muted">No exercise to suggest.</p>
        )}
        {askingWhy ? (
          <ChoiceForm
            legend="Why skip? (optional)"
            choices={skipReasons}
            textLabel="Other reason"
            textHint="Up to 100 characters. Leave it empty to skip without a reason."
            maxLength={100}
            submitLabel="Skip"
            cancelLabel="Cancel"
            busy={busy}
            onChoose={(reason) => {
              skipSent.current = true;
              onSkip({ reason });
            }}
            onSubmitText={(text) => {
              skipSent.current = true;
              onSkip(skipRequestFrom(text));
            }}
            onCancel={() => {
              focusSkipOnClose.current = true;
              setAskingWhy(false);
            }}
          />
        ) : (
          <div class="button-row">
            {suggestion && (
              <Button variant="primary" busy={busy} onClick={onDone}>
                Done
              </Button>
            )}
            {pending && (
              <Button busy={busy} onClick={onSnooze}>
                {`Snooze ${String(snoozeMinutes)} min`}
              </Button>
            )}
            <Button
              ref={skipButtonRef}
              busy={busy}
              onClick={() => {
                setAskingWhy(true);
              }}
            >
              Skip
            </Button>
            <Button onClick={onLogOther}>Log other…</Button>
          </div>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </section>
  );
}
