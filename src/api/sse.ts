import type { Context } from 'hono';
import { streamSSE, type SSEStreamingApi } from 'hono/streaming';

import {
  BROWSER_HANDOFF_MS,
  MAX_SSE_STREAMS,
  SSE_HEARTBEAT_MS,
} from '../config.js';
import type { ChangeKind, Clock, LiveUpdates } from '../domain/ports.js';
import type { EventData, EventName, StateResponse } from './contract.js';
import { errorResponse } from './errors.js';

// GET /api/events (SPEC §7 Events) and the browser handoff (FR-9, A58).

export interface EventHub extends LiveUpdates {
  // The GET /api/state body, sent on connect and after each change. Set by
  // createApp, which holds what the body is built from.
  readStateFrom(state: () => StateResponse): void;
  // Answers GET /api/events once the security baseline has passed it.
  connect(c: Context): Response;
  // For the clean stop: ends every open stream and stops the hub's timers,
  // so the server can close while tabs are connected.
  close(): void;
}

export interface EventHubOptions {
  clock: Clock;
}

interface Handoff {
  reminderId: string;
  clickedAt: Date;
  stillWanted: () => boolean;
}

export function createEventHub({ clock }: EventHubOptions): EventHub {
  // Each client with the function that ends its stream.
  const clients = new Map<SSEStreamingApi, () => void>();
  let readState: (() => StateResponse) | undefined;
  let handoff: Handoff | undefined;
  let closed = false;

  // Each event is its name and its data as one line of JSON (§7).
  function send<Name extends EventName>(
    client: SSEStreamingApi,
    name: Name,
    data: EventData[Name],
  ): void {
    // Never rejects: StreamingApi.write swallows write errors, and the name
    // holds no line break.
    void client.writeSSE({ event: name, data: JSON.stringify(data) });
  }

  function broadcast<Name extends EventName>(
    name: Name,
    data: EventData[Name],
  ): void {
    for (const client of clients.keys()) send(client, name, data);
  }

  function broadcastState(): void {
    if (clients.size === 0 || readState === undefined) return;
    broadcast('state', readState());
  }

  // A58: the first client to connect takes the handoff, whether or not it is
  // still due. Compared with the clock instead of a timer, so nothing is left
  // to stop.
  function takeHandoff(): string | undefined {
    const taken = handoff;
    handoff = undefined;
    if (taken === undefined) return undefined;
    const age = clock.now().getTime() - taken.clickedAt.getTime();
    if (age > BROWSER_HANDOFF_MS || !taken.stillWanted()) return undefined;
    return taken.reminderId;
  }

  return {
    readStateFrom(state) {
      readState = state;
    },

    hasClients: () => clients.size > 0,

    openLogForm(reminderId) {
      broadcast('openLogForm', { reminderId });
    },

    handOffLogForm(reminderId, stillWanted) {
      const current = { reminderId, clickedAt: clock.now(), stillWanted };
      handoff = current;
      return () => {
        if (handoff === current) handoff = undefined;
      };
    },

    stateChanged: broadcastState,

    changed(kind: ChangeKind) {
      broadcast('changed', { kind });
    },

    connect(c) {
      // The daemon is stopping; 204 tells EventSource not to reconnect.
      if (closed) return c.body(null, 204);
      // SR-6: refused before a stream exists, so it takes no slot.
      if (clients.size >= MAX_SSE_STREAMS) {
        return errorResponse(
          c,
          'too_many_streams',
          `At most ${String(MAX_SSE_STREAMS)} event streams can be open; close other DeskReps tabs`,
        );
      }
      // HEAD never changes state (SR-3): it gets the headers of a stream,
      // but no stream, and is no tab.
      if (c.req.method === 'HEAD') {
        return c.body(null, 200, { 'Content-Type': 'text/event-stream' });
      }
      // The callback runs up to its first await before the response is
      // returned, so the slot is taken at once.
      return streamSSE(c, async (client) => {
        const stopPing = clock.every(SSE_HEARTBEAT_MS, async () => {
          // A comment line, which EventSource ignores (§3.3).
          await client.write(': ping\n\n');
        });
        // Returning from this callback ends the stream.
        const ended = new Promise<void>((resolve) => {
          const end = () => {
            clients.delete(client);
            stopPing();
            resolve();
          };
          clients.set(client, end);
          client.onAbort(end);
        });

        if (readState !== undefined) send(client, 'state', readState());
        // A58: after the client's first state event.
        const handedOff = takeHandoff();
        if (handedOff !== undefined) {
          send(client, 'openLogForm', { reminderId: handedOff });
        }
        await ended;
      });
    },

    close() {
      closed = true;
      for (const end of [...clients.values()]) end();
    },
  };
}
