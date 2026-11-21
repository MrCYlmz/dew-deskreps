import { afterEach, describe, expect, test } from 'vitest';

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

// GH-22 ACs 9 and 10: the no-tab warning (FR-9, A31) and what the hub in
// src/api/sse.ts offers #4. The grace period is the 60 s of SPEC §3.3.

const GRACE_MS = 60_000;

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

async function warningCodes(app: TestApp): Promise<string[]> {
  return (await app.state()).warnings.map(({ code }) => code);
}

describe('AC 9: no tab connected (FR-9, A31)', () => {
  test('no_tab_connected is set 60 s after the start when no client has connected', async () => {
    const app = await open();

    await app.clock.runFor(GRACE_MS - 1);
    expect(await warningCodes(app)).not.toContain('no_tab_connected');

    await app.clock.runFor(1);
    expect(await warningCodes(app)).toEqual(['no_tab_connected']);
  });

  test('a client connected through the grace period keeps the warning away', async () => {
    const app = await open();
    await tab(app);

    await app.clock.runFor(2 * GRACE_MS);

    expect(await warningCodes(app)).toEqual([]);
  });

  test('a client that connected and left within the grace period keeps the warning away', async () => {
    const app = await open();
    await app.clock.runFor(10_000);
    const stream = await connectTab(app);
    await app.clock.runFor(10_000);
    await stream.close();

    await app.clock.runFor(2 * GRACE_MS);

    expect(await warningCodes(app)).toEqual([]);
  });

  test('a client connecting clears the warning and is sent the state without it', async () => {
    const app = await open();
    await app.clock.runFor(GRACE_MS);
    expect(await warningCodes(app)).toEqual(['no_tab_connected']);

    const stream = await openEventStream(app);
    streams.push(stream);
    const first = await stream.next();
    await settle();
    const sent = stateEvents([
      ...(first.type === 'event' ? [first] : []),
      ...(await stream.eventsSoFar()),
    ]);

    expect(await warningCodes(app)).toEqual([]);
    expect(sent.at(-1)).toEqual(await app.state());
  });

  test('the warning does not return when the last client disconnects', async () => {
    const app = await open();
    await app.clock.runFor(GRACE_MS);
    const stream = await connectTab(app);
    await stream.close();

    await app.clock.runFor(5 * MINUTE);

    expect(await warningCodes(app)).toEqual([]);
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

  test('warnNoTab sets no_tab_connected within the grace period', async () => {
    const app = await open();

    liveUpdates(app).warnNoTab();

    expect(await warningCodes(app)).toEqual(['no_tab_connected']);
  });

  test('a client connecting clears the warning warnNoTab set', async () => {
    const app = await open();
    await app.clock.runFor(GRACE_MS);
    const stream = await connectTab(app);
    await stream.close();

    liveUpdates(app).warnNoTab();
    expect(await warningCodes(app)).toEqual(['no_tab_connected']);
    await tab(app);

    expect(await warningCodes(app)).toEqual([]);
  });
});
