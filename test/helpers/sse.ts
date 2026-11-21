import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import {
  ChangedEventSchema,
  EventNameSchema,
  OpenLogFormEventSchema,
  StateEventSchema,
  type ChangedEvent,
  type OpenLogFormEvent,
  type StateEvent,
} from '../../src/api/contract.js';
import type { TestApp } from './app.js';

// Reads GET /api/events the way EventSource does, per the SSE format of the
// HTML standard: frames end with a blank line, a line starting with `:` is a
// comment, and `field: value` loses one space after the colon.

export type SentEvent =
  | { name: 'state'; data: StateEvent }
  | { name: 'changed'; data: ChangedEvent }
  | { name: 'openLogForm'; data: OpenLogFormEvent };

export type StreamFrame =
  { type: 'comment'; text: string } | ({ type: 'event' } & SentEvent);

function fieldOf(line: string): { field: string; value: string } {
  const colon = line.indexOf(':');
  if (colon === -1) return { field: line, value: '' };
  const value = line.slice(colon + 1);
  return {
    field: line.slice(0, colon),
    value: value.startsWith(' ') ? value.slice(1) : value,
  };
}

// AC 3: an event is its name and one line of JSON data that parses with its
// contract schema, nothing else. AC 5: a comment frame holds the comment only.
function parseFrame(text: string): StreamFrame {
  const lines = text.split('\n');
  const [first] = lines;
  if (first?.startsWith(':') === true) {
    expect(lines, 'a comment frame holds one comment line').toHaveLength(1);
    return { type: 'comment', text: fieldOf(first).value };
  }
  const fields = lines.map(fieldOf);
  expect(
    fields.map(({ field }) => field).sort(),
    `an event is an event: and a single data: line: ${text}`,
  ).toEqual(['data', 'event']);
  const name = EventNameSchema.parse(
    fields.find(({ field }) => field === 'event')?.value,
  );
  const data: unknown = JSON.parse(
    fields.find(({ field }) => field === 'data')?.value ?? '',
  );
  switch (name) {
    case 'state':
      return { type: 'event', name, data: StateEventSchema.parse(data) };
    case 'changed':
      return { type: 'event', name, data: ChangedEventSchema.parse(data) };
    case 'openLogForm':
      return { type: 'event', name, data: OpenLogFormEventSchema.parse(data) };
  }
}

// One event-loop turn, so work the daemon started without awaiting (a
// subscription after the first write, an abort listener) has run.
export function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const markers = new Set<string>();

function markerOf(frame: StreamFrame): string | undefined {
  if (frame.type !== 'event' || frame.name !== 'openLogForm') return undefined;
  const { reminderId } = frame.data;
  return markers.has(reminderId) ? reminderId : undefined;
}

export class EventStream {
  readonly response: Response;
  readonly #app: TestApp;
  readonly #reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  readonly #frames: string[] = [];
  #ended = false;
  #wake: (() => void) | undefined;

  constructor(app: TestApp, response: Response) {
    this.#app = app;
    this.response = response;
    // A refused request keeps its error body for the test to read.
    this.#reader =
      response.status === 200 ? response.body?.getReader() : undefined;
    void this.#read();
  }

  async #read(): Promise<void> {
    const decoder = new TextDecoder();
    let buffered = '';
    try {
      for (;;) {
        const chunk = await this.#reader?.read();
        if (chunk === undefined || chunk.done) break;
        buffered += decoder.decode(chunk.value, { stream: true });
        let end = buffered.indexOf('\n\n');
        while (end !== -1) {
          this.#frames.push(buffered.slice(0, end));
          buffered = buffered.slice(end + 2);
          end = buffered.indexOf('\n\n');
        }
        this.#wake?.();
      }
    } catch {
      // A cancelled stream ends the same way as a closed one.
    }
    this.#ended = true;
    this.#wake?.();
  }

  async #nextFrame(): Promise<StreamFrame> {
    for (;;) {
      const frame = this.#frames.shift();
      if (frame !== undefined) return parseFrame(frame);
      if (this.#ended) throw new Error('the event stream ended');
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }

  // The next frame the daemon sent, markers left out; fails once the stream
  // has ended.
  async next(): Promise<StreamFrame> {
    for (;;) {
      const frame = await this.#nextFrame();
      if (markerOf(frame) === undefined) return frame;
    }
  }

  // Every frame sent since the last read: a marker openLogForm sent through
  // the hub arrives after everything the daemon sent before it. Markers that
  // other streams sent reach every client and are left out.
  async sentSoFar(): Promise<StreamFrame[]> {
    const marker = randomUUID();
    markers.add(marker);
    this.#app.events.openLogForm(marker);
    const frames: StreamFrame[] = [];
    for (;;) {
      const frame = await this.#nextFrame();
      const seen = markerOf(frame);
      if (seen === marker) return frames;
      if (seen === undefined) frames.push(frame);
    }
  }

  // The events sent since the last read, comments left out.
  async eventsSoFar(): Promise<SentEvent[]> {
    return (await this.sentSoFar()).flatMap((frame) =>
      frame.type === 'event' ? [frame] : [],
    );
  }

  // The tab goes away: the client drops the connection.
  async close(): Promise<void> {
    await this.#reader?.cancel();
    await settle();
  }
}

// Opens GET /api/events from the UI's own origin, as EventSource does.
export async function openEventStream(
  app: TestApp,
  headers: Record<string, string> = {},
): Promise<EventStream> {
  const response = await app.send('/api/events', {
    headers: {
      accept: 'text/event-stream',
      'sec-fetch-site': 'same-origin',
      ...headers,
    },
  });
  return new EventStream(app, response);
}

// A connected tab: the stream is open and its first frame, the state on
// connect (AC 4), is read.
export async function connectTab(app: TestApp): Promise<EventStream> {
  const stream = await openEventStream(app);
  expect(stream.response.status).toBe(200);
  const first = await stream.next();
  expect(first.type === 'event' && first.name).toBe('state');
  await settle();
  return stream;
}

export function changedKinds(events: readonly SentEvent[]): string[] {
  return events.flatMap((event) =>
    event.name === 'changed' ? [event.data.kind] : [],
  );
}

export function stateEvents(events: readonly SentEvent[]): StateEvent[] {
  return events.flatMap((event) =>
    event.name === 'state' ? [event.data] : [],
  );
}
