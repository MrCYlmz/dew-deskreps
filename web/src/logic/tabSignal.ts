export type TabSignal = 'plain' | 'pending' | 'log-form';

// The first that applies: a log form opened in a hidden tab, then a pending
// reminder (GH-23 UI draft §6).
export function tabSignalOf({
  reminderPending,
  logFormMarker,
}: {
  reminderPending: boolean;
  logFormMarker: boolean;
}): TabSignal {
  if (logFormMarker) return 'log-form';
  return reminderPending ? 'pending' : 'plain';
}
