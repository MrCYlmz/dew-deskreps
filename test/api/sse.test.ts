import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod';

import { WarningCodeSchema } from '../../src/api/contract.js';
import { startScheduler } from '../../src/daemon/scheduler.js';
import type { LiveUpdates } from '../../src/domain/ports.js';
import { MINUTE, openTestApp, type TestApp } from '../helpers/app.js';
import { dataFile, exercise } from '../helpers/data-file.js';
import {
  connectTab,
  openEventStream,
  settle,
  stateEvents,
  type EventStream,
} from '../helpers/sse.js';

// GH-22 AC 10: what the hub in src/api/sse.ts offers #4. GH-49 AC 5: the
// no-tab warning of GH-22 AC 9 is gone (FR-9; A31 retired).

// The grace period after which GH-22 raised the warning (SPEC §3.3 before
// v0.8).
const FORMER_GRACE_MS = 60_000;

let harness: TestApp | undefined;
const streams: EventStream[] = [];

afterEach(async () => {
  for (const stream of streams.splice(0)) await stream.close();
  await harness?.close();
  harness = undefined;
});

// The daemon as it runs: the scheduler ticks next to the hub.
async function open(): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({ exercises: [exercise()] }),
  });
  startScheduler({
    clock: harness.clock,
    reminders: harness.reminders,
    logger: harness.logger,
  });
  return harness;
}

async function tab(app: TestApp): Promise<EventStream> {
  const stream = await connectTab(app);
  streams.push(stream);
  return stream;
}

// Read without the contract schema, so a code the contract no longer has
// shows as itself instead of a parse error.
const WarningCodesSchema = z.object({
  warnings: z.array(z.object({ code: z.string() })),
});

async function warningCodes(app: TestApp): Promise<string[]> {
  const response = await app.send('/api/state');
  expect(response.status).toBe(200);
  return WarningCodesSchema.parse(await response.json()).warnings.map(
    ({ code }) => code,
  );
}

describe('GH-49 AC 5: no no-tab warning (FR-9)', () => {
  test('no client connected in the first minute after the start raises no warning, then or later', async () => {
    const app = await open();

    await app.clock.runFor(FORMER_GRACE_MS);
    expect(await warningCodes(app)).toEqual([]);

    await app.clock.runFor(10 * MINUTE);
    expect(await warningCodes(app)).toEqual([]);
  });

  test('a client that connected and left raises no warning', async () => {
    const app = await open();
    await app.clock.runFor(FORMER_GRACE_MS);
    const stream = await connectTab(app);
    await stream.close();

    await app.clock.runFor(5 * MINUTE);

    expect(await warningCodes(app)).toEqual([]);
  });

  test('a client connecting after the first minute gets one state event, without warnings', async () => {
    const app = await open();
    await app.clock.runFor(FORMER_GRACE_MS);

    const stream = await openEventStream(app);
    streams.push(stream);
    const first = await stream.next();
    await settle();
    const sent = stateEvents([
      ...(first.type === 'event' ? [first] : []),
      ...(await stream.eventsSoFar()),
    ]);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.warnings).toEqual([]);
  });

  test('the contract has no no_tab_connected warning code', () => {
    expect(WarningCodeSchema.safeParse('no_tab_connected').success).toBe(false);
  });
});

// #4 reaches these through the port the daemon is given, never the hub
// itself (src/daemon/ does not import src/api/).
function liveUpdates(app: TestApp): LiveUpdates {
  return app.events;
}

describe('AC 10: what the hub offers #4 through the LiveUpdates port', () => {
  test('hasClients is false before any client connects', async () => {
    const app = await open();

    expect(liveUpdates(app).hasClients()).toBe(false);
  });

  test('hasClients is true while a client holds the stream open', async () => {
    const app = await open();

    await tab(app);

    expect(liveUpdates(app).hasClients()).toBe(true);
  });

  test('hasClients is false again once the last client disconnected', async () => {
    const app = await open();
    const first = await connectTab(app);
    const second = await connectTab(app);

    await first.close();
    expect(liveUpdates(app).hasClients()).toBe(true);
    await second.close();
    expect(liveUpdates(app).hasClients()).toBe(false);
  });

  test('openLogForm sends openLogForm with the reminderId to every client', async () => {
    const app = await open();
    const first = await tab(app);
    const second = await tab(app);
    const reminderId = '0d9b7c6a-4e3f-4a2b-8c1d-9e8f7a6b5c4d';

    liveUpdates(app).openLogForm(reminderId);

    for (const stream of [first, second]) {
      expect(await stream.next()).toEqual({
        type: 'event',
        name: 'openLogForm',
        data: { reminderId },
      });
    }
  });

  test('openLogForm with no client connected changes nothing', async () => {
    const app = await open();
    const before = await app.state();

    liveUpdates(app).openLogForm('0d9b7c6a-4e3f-4a2b-8c1d-9e8f7a6b5c4d');

    expect(await app.state()).toEqual(before);
  });
});

// Fix round 1, m1: the clean stop (AC 12) closes the hub, and nothing opens
// a stream after it.
describe('a closed hub', () => {
  test('close ends every open stream and leaves no client', async () => {
    const app = await open();
    const first = await connectTab(app);
    const second = await connectTab(app);

    app.events.close();

    await expect(first.next()).rejects.toThrow('the event stream ended');
    await expect(second.next()).rejects.toThrow('the event stream ended');
    expect(app.events.hasClients()).toBe(false);
  });

  test('a stream requested after close is not opened', async () => {
    // Without the scheduler, so every timer left would be the hub's.
    const app = await openTestApp({
      data: dataFile({ exercises: [exercise()] }),
    });
    harness = app;
    app.events.close();

    const stream = await openEventStream(app);
    streams.push(stream);
    await settle();

    expect(app.events.hasClients()).toBe(false);
    expect(app.clock.intervals()).toEqual([]);
    await expect(stream.next()).rejects.toThrow('the event stream ended');
  });
});
