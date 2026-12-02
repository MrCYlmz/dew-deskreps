import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SkipRequest } from '../../../../src/api/contract';
import { skipRequestFrom } from '../../logic/skipRequest';
import { Alert } from '../atoms/Alert';
import { Button } from '../atoms/Button';
import { ChoiceForm } from '../molecules/ChoiceForm';
import { useFocusOnChange } from '../useFocusOnChange';

export interface MissedReminderItem {
  id: string;
  // Local scheduled time, HH:MM.
  time: string;
  // Null without a usable suggestion: then there is nothing to log (FR-8).
  suggestion: string | null;
  busy: boolean;
  error: string | null;
  onDone: () => void;
  onSkip: (request: SkipRequest) => void;
  onLogOther: () => void;
}

interface MissedRemindersProps {
  reminders: readonly MissedReminderItem[];
  skipReasons: readonly string[];
}

export function MissedReminders({
  reminders,
  skipReasons,
}: MissedRemindersProps) {
  const shownIds = useRef<readonly string[]>([]);
  const focusedId = useRef<string | null>(null);
  // A resolved item goes once the list refetches; focus then moves to the
  // next item's first button, else the previous one's, else the heading.
  const sectionRef = useFocusOnChange<HTMLElement>(
    reminders.map((reminder) => reminder.id).join(' '),
    (section) => {
      const goneId = focusedId.current;
      if (goneId === null || reminders.some(({ id }) => id === goneId)) {
        return null;
      }
      const position = shownIds.current.indexOf(goneId);
      const items = section.querySelectorAll('li');
      return (
        (items[position] ?? items[position - 1])?.querySelector('button') ??
        section.querySelector<HTMLElement>('h2')
      );
    },
  );

  useEffect(() => {
    shownIds.current = reminders.map((reminder) => reminder.id);
  });

  return (
    <section ref={sectionRef}>
      <h2 class="section__heading" tabindex={-1}>
        Missed today
      </h2>
      {reminders.length === 0 ? (
        <p class="missed-empty">No missed reminders today.</p>
      ) : (
        <ul class="missed-list">
          {reminders.map((reminder) => (
            <MissedItem
              key={reminder.id}
              reminder={reminder}
              skipReasons={skipReasons}
              onFocusIn={() => {
                focusedId.current = reminder.id;
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface MissedItemProps {
  reminder: MissedReminderItem;
  skipReasons: readonly string[];
  onFocusIn: () => void;
}

function MissedItem({ reminder, skipReasons, onFocusIn }: MissedItemProps) {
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

  const { time, suggestion, busy, error, onDone, onSkip, onLogOther } =
    reminder;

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

  return (
    <li
      class="missed-item"
      aria-busy={busy ? 'true' : undefined}
      onFocusIn={onFocusIn}
    >
      <p class="missed-item__text">
        <span class="missed-item__time">{time}</span>
        {suggestion ? (
          <span>{suggestion}</span>
        ) : (
          <span class="muted">No exercise to suggest.</span>
        )}
      </p>
      {!askingWhy && (
        <div class="button-row">
          {suggestion && (
            <Button
              busy={busy}
              label={`Done, ${time} reminder`}
              onClick={onDone}
            >
              Done
            </Button>
          )}
          <Button
            ref={skipButtonRef}
            busy={busy}
            label={`Skip, ${time} reminder`}
            onClick={() => {
              setAskingWhy(true);
            }}
          >
            Skip
          </Button>
          <Button label={`Log other…, ${time} reminder`} onClick={onLogOther}>
            Log other…
          </Button>
        </div>
      )}
      {(askingWhy || error) && (
        <div class="missed-item__extra">
          {askingWhy && (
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
          )}
          {error && <Alert>{error}</Alert>}
        </div>
      )}
    </li>
  );
}
