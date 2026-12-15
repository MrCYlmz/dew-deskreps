import { useId } from 'preact/hooks';
import { Button } from '../atoms/Button';

interface NotificationOfferProps {
  // False while no desktop notification shows instead (§5).
  desktopNotifications: boolean;
  // While the browser's prompt is open.
  busy: boolean;
  onTurnOn: () => void;
}

// A set-up step, not a call to act: the look of a confirmation (GH-55 UI
// draft §3.1).
export function NotificationOffer({
  desktopNotifications,
  busy,
  onTurnOn,
}: NotificationOfferProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} class="confirmation">
      <h2
        id={headingId}
        class="confirmation__question notification-offer__heading"
      >
        Get reminders in this tab
      </h2>
      <p class="confirmation__text">
        {`With notifications on, a reminder shows as a browser notification. Click it to bring this tab to the front with the log form open. ${
          desktopNotifications
            ? 'Until then, reminders show as desktop notifications.'
            : 'Until then, reminders show only on this page.'
        }`}
      </p>
      <div class="button-row">
        <Button busy={busy} onClick={onTurnOn}>
          Turn on notifications
        </Button>
      </div>
    </section>
  );
}
