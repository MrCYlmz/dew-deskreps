interface MeetingStatusProps {
  // What follows "In meeting", e.g. " since 13:02 · source: mic".
  detail: string;
}

// Not a live region and not announced: a meeting starts while the user is in
// a call in another tab (UI draft §3.6).
export function MeetingStatus({ detail }: MeetingStatusProps) {
  return (
    <section>
      <h2 class="visually-hidden">Meeting</h2>
      <p class="meeting-status__text">
        <strong class="meeting-status__lead">In meeting</strong>
        {detail}
      </p>
    </section>
  );
}
