import { useId } from 'preact/hooks';

interface NextReminderProps {
  // Local time as shown ("10:45", "08:15 tomorrow"); null when none is due.
  dueAt: string | null;
}

export function NextReminder({ dueAt }: NextReminderProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <div class="next-reminder">
        {dueAt ? (
          <h2 class="next-reminder__heading" id={headingId} tabindex={-1}>
            <span class="next-reminder__label">Next reminder</span>
            <span class="visually-hidden"> at </span>
            <span class="next-reminder__time">{dueAt}</span>
          </h2>
        ) : (
          <h2
            class="next-reminder__heading next-reminder__none"
            id={headingId}
            tabindex={-1}
          >
            No reminder scheduled.
          </h2>
        )}
      </div>
    </section>
  );
}
