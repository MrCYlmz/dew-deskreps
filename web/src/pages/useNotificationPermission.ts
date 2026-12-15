import { useEffect, useState } from 'preact/hooks';

export interface NotificationPermissionControl {
  // Null in a browser without the Notification API.
  permission: NotificationPermission | null;
  // Asks the browser; `default` means the prompt was dismissed unanswered.
  request(): Promise<NotificationPermission>;
}

function currentPermission(): NotificationPermission | null {
  return 'Notification' in globalThis ? Notification.permission : null;
}

// The tab's notification permission, followed wherever it changes: its own
// request, the site settings or another tab (GH-55 AC 1, 2, UI draft §3.2).
export function useNotificationPermission(): NotificationPermissionControl {
  const [permission, setPermission] = useState(currentPermission);

  useEffect(() => {
    // Without the Permissions API the tab follows only its own requests.
    if (!('Notification' in globalThis) || !('permissions' in navigator)) {
      return;
    }
    let following = true;
    let status: PermissionStatus | null = null;
    const follow = () => {
      setPermission(Notification.permission);
    };
    navigator.permissions.query({ name: 'notifications' }).then(
      (queried) => {
        if (!following) return;
        status = queried;
        status.addEventListener('change', follow);
        // It may have changed while the query was under way.
        follow();
      },
      // Without the status the tab still follows its own requests.
      () => undefined,
    );
    return () => {
      following = false;
      status?.removeEventListener('change', follow);
    };
  }, []);

  return {
    permission,
    async request() {
      const answer = await Notification.requestPermission();
      // Not every browser fires `change` for the answer to the page's own
      // request.
      setPermission(answer);
      return answer;
    },
  };
}
