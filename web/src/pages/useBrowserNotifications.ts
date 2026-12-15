import { useEffect } from 'preact/hooks';
import type { ApiClient } from '../api/client';
import { keepsBrowserNotification } from '../logic/browserNotification';

// Shows the reminders the daemon sends this tab as browser notifications and
// closes them when the reminder is no longer pending (GH-55, SPEC §5, A62).
// A click brings the tab to the front and calls `onClick` with the reminder
// id; the daemon is not told (FR-9). The API client and `onClick` are fixed
// for the app's lifetime.
export function useBrowserNotifications(
  api: ApiClient,
  onClick: (reminderId: string) => void,
): void {
  useEffect(() => {
    // The notifications this tab shows, by reminder id.
    const shown = new Map<string, Notification>();
    const close = (reminderId: string) => {
      shown.get(reminderId)?.close();
      shown.delete(reminderId);
    };
    return api.subscribe({
      onState(state) {
        for (const reminderId of shown.keys()) {
          if (!keepsBrowserNotification(state, reminderId)) close(reminderId);
        }
      },
      onChanged: () => undefined,
      onClosed: () => undefined,
      onReconnected: () => undefined,
      onOpenLogForm: () => undefined,
      onShowNotification({ reminderId, title, body }) {
        // A nag must pop up again (UI draft Q5): a browser may update a
        // same-tag notification in place without showing it, and `renotify`
        // is not allowed with `silent`, so the old one closes first. The tag
        // still keeps several tabs to one notification.
        close(reminderId);
        // Plain text only, no icon, image, URL or action from data (SR-31).
        const notification = new Notification(title, {
          body,
          tag: reminderId,
          requireInteraction: true,
          silent: true,
        });
        notification.onclick = () => {
          window.focus();
          notification.close();
          if (shown.get(reminderId) === notification) shown.delete(reminderId);
          onClick(reminderId);
        };
        shown.set(reminderId, notification);
      },
      onCloseNotification: close,
    });
  }, []);
}
