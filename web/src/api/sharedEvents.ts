import type { ApiClient, EventHandlers } from './client';

export interface SharedEvents {
  // The client to hand to the views: its `subscribe` joins the one stream.
  api: ApiClient;
  close(): void;
}

// One EventSource serves every view (GH-6 UI draft §2): it opens with the
// first view that subscribes and stays open while views come and go with the
// route. A view that subscribes after the stream closed for good learns it at
// once.
export function shareEvents(client: ApiClient): SharedEvents {
  const subscribers = new Set<EventHandlers>();
  let unsubscribe: (() => void) | null = null;
  let closed = false;

  function open(): void {
    unsubscribe = client.subscribe({
      onState(state) {
        for (const handlers of subscribers) handlers.onState(state);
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
        for (const handlers of subscribers) handlers.onOpenLogForm(reminderId);
      },
    });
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
    close() {
      unsubscribe?.();
    },
  };
}
