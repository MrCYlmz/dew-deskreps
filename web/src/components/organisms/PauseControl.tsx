import { useEffect, useRef, useState } from 'preact/hooks';
import type { PauseRequest } from '../../../../src/api/contract';
import {
  describePauseEnd,
  nextOccurrence,
  parsePauseMinutes,
} from '../../logic/pauseInput';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';
import { Field } from '../molecules/Field';
import { useFocusOnChange } from '../useFocusOnChange';

interface PauseControlProps {
  // Local end time as shown ("12:30", "00:15 tomorrow"); null when not paused.
  pausedUntil: string | null;
  busy: boolean;
  // The action succeeded and the state it changed is still on its way.
  confirming: boolean;
  error: string | null;
  onPause: (request: PauseRequest) => void;
  onResume: () => void;
}

const QUICK_PAUSE_MINUTES = [15, 30, 60];

export function PauseControl({
  pausedUntil,
  busy,
  confirming,
  error,
  onPause,
  onResume,
}: PauseControlProps) {
  const minutesRef = useRef<HTMLInputElement | null>(null);
  const untilRef = useRef<HTMLInputElement | null>(null);
  const [minutesError, setMinutesError] = useState<string | null>(null);
  const [untilError, setUntilError] = useState<string | null>(null);
  const [untilTyped, setUntilTyped] = useState('');
  // Set when the user pauses or resumes here, so only the pause change that
  // follows moves focus, not one from another client or the clock.
  const ownAction = useRef<'pause' | 'resume' | null>(null);
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  // Pausing moves focus to the "Paused until" line, resuming to the heading:
  // each is the section's only tabindex -1 element in its state. Focus whose
  // element went with the change moves there too.
  const sectionRef = useFocusOnChange<HTMLElement>(
    pausedUntil ?? 'not paused',
    (section) =>
      ownAction.current !== null || !section.contains(document.activeElement)
        ? section.querySelector<HTMLElement>('[tabindex="-1"]')
        : null,
  );

  // Runs after the focus move above, which reads the flag first.
  useEffect(() => {
    ownAction.current = null;
  }, [pausedUntil]);

  // A pause that succeeds while paused may leave the end as it was, so no
  // pause change follows: focus goes to the "Paused until" line now, which
  // stays the focused element if the end then changes. Once the state that
  // follows the action has come or failed to come, a later pause change is
  // not the user's own.
  useEffect(() => {
    if (busy || ownAction.current === null) return;
    if (error || !confirming) {
      ownAction.current = null;
    } else if (ownAction.current === 'pause' && statusRef.current) {
      ownAction.current = null;
      statusRef.current.focus();
    }
  }, [busy, confirming, error]);

  const pause = (request: PauseRequest) => {
    ownAction.current = 'pause';
    onPause(request);
  };

  const untilEnd = nextOccurrence(untilTyped, new Date());
  const paused = pausedUntil !== null;

  const controls = (
    <>
      <div class="button-row">
        {QUICK_PAUSE_MINUTES.map((minutes) => (
          <Button
            key={minutes}
            busy={busy}
            onClick={() => {
              pause({ minutes });
            }}
          >
            {`Pause ${String(minutes)} min`}
          </Button>
        ))}
      </div>
      <div class="pause-forms">
        <form
          class="pause-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const minutes = parsePauseMinutes(minutesRef.current?.value ?? '');
            if (minutes === null) {
              setMinutesError('Enter whole minutes from 1 to 1440.');
              minutesRef.current?.focus();
              return;
            }
            pause({ minutes });
          }}
        >
          <Field
            ref={minutesRef}
            label="Minutes"
            type="number"
            min={1}
            max={1440}
            step={1}
            inputMode="numeric"
            hint="1 to 1440."
            error={minutesError}
            onInput={() => {
              setMinutesError(null);
            }}
          />
          <Button type="submit" busy={busy}>
            Pause for minutes
          </Button>
        </form>
        <form
          class="pause-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const end = nextOccurrence(
              untilRef.current?.value ?? '',
              new Date(),
            );
            if (end === null) {
              setUntilError('Enter a time as HH:MM, for example 12:30.');
              untilRef.current?.focus();
              return;
            }
            pause({ until: end.toISOString() });
          }}
        >
          <Field
            ref={untilRef}
            label="Until"
            type="time"
            hint={
              untilEnd
                ? `Pauses until ${describePauseEnd(untilEnd, new Date())}.`
                : undefined
            }
            error={untilError}
            onInput={(value) => {
              setUntilTyped(value);
              setUntilError(null);
            }}
          />
          <Button type="submit" busy={busy}>
            Pause until time
          </Button>
        </form>
      </div>
    </>
  );

  return (
    <section
      ref={sectionRef}
      class="pause-control"
      aria-busy={busy ? 'true' : undefined}
    >
      <h2 class="section__heading" tabindex={paused ? undefined : -1}>
        Pause reminders
      </h2>
      {/* The controls keep their place in the tree either way, so the typed
          values survive a pause starting or ending. */}
      {paused && (
        <>
          <div class="pause-status">
            <p ref={statusRef} class="pause-status__text" tabindex={-1}>
              {`Paused until ${pausedUntil}`}
            </p>
            <Button
              variant="primary"
              busy={busy}
              onClick={() => {
                ownAction.current = 'resume';
                onResume();
              }}
            >
              Resume
            </Button>
          </div>
          <h3 class="section__subheading">Change the pause</h3>
          <p class="pause-control__hint">A new pause replaces the end time.</p>
        </>
      )}
      {controls}
      {error && <Alert>{error}</Alert>}
    </section>
  );
}
