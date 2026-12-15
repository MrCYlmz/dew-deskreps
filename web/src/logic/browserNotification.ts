import type { StateResponse, Warning } from '../../../src/api/contract';

// A62: a browser notification stays only while its reminder is the open
// reminder, pending and not paused; any other state closes it, which also
// covers a notification left from before a daemon restart.
export function keepsBrowserNotification(
  state: StateResponse,
  reminderId: string,
): boolean {
  const open = state.openReminder;
  return open?.id === reminderId && open.status === 'pending' && !state.pause;
}

// §5, degraded operation: without a usable notify-send no desktop
// notification shows (GH-55 UI draft §3.1).
export function showsDesktopNotifications(
  warnings: readonly Warning[],
): boolean {
  return !warnings.some(
    ({ code }) =>
      code === 'notify_send_missing' || code === 'notify_send_too_old',
  );
}
