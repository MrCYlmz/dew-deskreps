import type { ApiClient, EventHandlers } from './client';

export interface SharedEvents {
  // The client to hand to the views: its `subscribe` joins the one stream.
  api: ApiClient;
  // Whether the stream claims the tab can show notifications (A60); a change
  // closes an open stream and connects again with the new claim.
  claimNotifications(notifications: boolean): void;
  close(): void;
}

// One EventSource serves every view (GH-6 UI draft §2): it opens with the
// first view that subscribes and stays open while views come and go with the
// route. A view that subscribes after the stream closed for good learns it at
// once.
export function shareEvents(
  client: ApiClient,
  notifications: boolean,
): SharedEvents {
  const subscribers = new Set<EventHandlers>();
  let unsubscribe: (() => void) | null = null;
  let closed = false;
  let claim = notifications;
  // Set from a swap of streams until the new one sends its first state.
  let swapped = false;

  function open(): void {
    unsubscribe = client.subscribe(
      {
        onState(state) {
          for (const handlers of subscribers) handlers.onState(state);
          // A swapped stream counts as connected at its first state, which
          // the daemon sends on connect (§7); a refetch before it could miss
          // a change.
          if (swapped) {
            swapped = false;
            for (const handlers of subscribers) handlers.onReconnected();
          }
        },
        onChanged(kind) {
          for (const handlers of subscribers) handlers.onChanged(kind);
        },
        onClosed() {
          closed = true;
          for (const handlers of subscribers) handlers.onClosed();
        },
        onReconnected() {
          for (const handlers of subscribers) handlers.onReconnected();
        },
        onOpenLogForm(reminderId) {
          for (const handlers of subscribers) {
            handlers.onOpenLogForm(reminderId);
          }
        },
        onShowNotification(notification) {
          for (const handlers of subscribers) {
            handlers.onShowNotification(notification);
          }
        },
        onCloseNotification(reminderId) {
          for (const handlers of subscribers) {
            handlers.onCloseNotification(reminderId);
          }
        },
      },
      { notifications: claim },
    );
  }

  return {
    api: {
      ...client,
      subscribe(handlers) {
        subscribers.add(handlers);
        if (!unsubscribe) open();
        if (closed) handlers.onClosed();
        return () => {
          subscribers.delete(handlers);
        };
      },
    },
    claimNotifications(next) {
      if (next === claim) return;
      claim = next;
      // A stream closed for good stays closed: the page asks for a reload,
      // which connects with the claim then.
      if (!unsubscribe || closed) return;
      unsubscribe();
      // `changed` events sent between the two streams are lost, so the views
      // refetch as on a reconnect.
      swapped = true;
      open();
    },
    close() {
      unsubscribe?.();
    },
  };
}
