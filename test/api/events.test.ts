import { afterEach, describe, expect, test } from 'vitest';

import {
  expectError,
  minutesAfter,
  openTestApp,
  ownOrigin,
  sessionStart,
  type TestApp,
} from '../helpers/app.js';
import { dataFile, exercise } from '../helpers/data-file.js';
import { daemonRequest, ownHost, securityHeaders } from '../helpers/http.js';
import {
  connectTab,
  openEventStream,
  type EventStream,
} from '../helpers/sse.js';

// GH-22 ACs 2–6: GET /api/events (SPEC §7 Events, §3.3, SR-1, SR-6, SR-30).

const MAX_STREAMS = 8;
const PING_MS = 25_000;

let harness: TestApp | undefined;
const streams: EventStream[] = [];

afterEach(async () => {
  for (const stream of streams.splice(0)) await stream.close();
  await harness?.close();
  harness = undefined;
});

async function open(): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({ exercises: [exercise()] }),
  });
  return harness;
}

async function tab(app: TestApp): Promise<EventStream> {
  const stream = await connectTab(app);
  streams.push(stream);
  return stream;
}

async function tabs(app: TestApp, count: number): Promise<EventStream[]> {
  const opened: EventStream[] = [];
  for (let index = 0; index < count; index++) opened.push(await tab(app));
  return opened;
}

describe('AC 2: the stream and the security middleware', () => {
  test('answers 200 with Content-Type text/event-stream', async () => {
    const app = await open();

    const stream = await openEventStream(app);
    streams.push(stream);

    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toBe(
      'text/event-stream',
    );
  });

  test('carries the security headers of every response', async () => {
    const app = await open();

    const stream = await openEventStream(app);
    streams.push(stream);

    for (const [name, value] of Object.entries(securityHeaders)) {
      expect(stream.response.headers.get(name)).toBe(value);
    }
  });

  test('a foreign Host answers 403 forbidden_host', async () => {
    const app = await open();

    await expectError(
      await app.app.request(
        daemonRequest('/api/events', { host: 'evil.example:4777' }),
      ),
      403,
      'forbidden_host',
    );
  });

  test('a foreign Host answers 403 forbidden_host even when the absolute-form URL names the daemon', async () => {
    const app = await open();

    await expectError(
      await app.app.request(
        new Request(`http://${ownHost}/api/events`, {
          headers: { host: 'evil.example:4777' },
        }),
      ),
      403,
      'forbidden_host',
    );
  });

  test('a foreign Host with the own X-Forwarded-Host answers 403 forbidden_host', async () => {
    const app = await open();

    await expectError(
      await app.app.request(
        daemonRequest('/api/events', {
          host: 'evil.example:4777',
          headers: { 'x-forwarded-host': ownHost },
        }),
      ),
      403,
      'forbidden_host',
    );
  });

  test.each(['cross-site', 'same-site'])(
    'Sec-Fetch-Site %s answers 403 forbidden_origin',
    async (fetchSite) => {
      const app = await open();

      await expectError(
        await app.send('/api/events', {
          headers: { 'sec-fetch-site': fetchSite },
        }),
        403,
        'forbidden_origin',
      );
    },
  );

  test('a cross-site request from the own Origin answers 403 forbidden_origin', async () => {
    const app = await open();

    await expectError(
      await app.send('/api/events', {
        headers: { origin: ownOrigin, 'sec-fetch-site': 'cross-site' },
      }),
      403,
      'forbidden_origin',
    );
  });

  test('a foreign Host is rejected before the cross-site check', async () => {
    const app = await open();

    await expectError(
      await app.app.request(
        daemonRequest('/api/events', {
          host: 'evil.example:4777',
          headers: { 'sec-fetch-site': 'cross-site' },
        }),
      ),
      403,
      'forbidden_host',
    );
  });

  test('with every stream taken, a cross-site request still answers 403 forbidden_origin', async () => {
    const app = await open();
    await tabs(app, MAX_STREAMS);

    await expectError(
      await app.send('/api/events', {
        headers: { 'sec-fetch-site': 'cross-site' },
      }),
      403,
      'forbidden_origin',
    );
  });

  test('requests the security middleware refuses take no stream', async () => {
    const app = await open();
    for (let index = 0; index < MAX_STREAMS; index++) {
      await app.send('/api/events', {
        headers: { 'sec-fetch-site': 'cross-site' },
      });
    }

    const opened = await tabs(app, MAX_STREAMS);

    expect(opened).toHaveLength(MAX_STREAMS);
  });
});

describe('AC 3 and 4: events and the state on connect', () => {
  test('the first frame is a state event with the GET /api/state body', async () => {
    const app = await open();

    const stream = await openEventStream(app);
    streams.push(stream);

    expect(await stream.next()).toEqual({
      type: 'event',
      name: 'state',
      data: await app.state(),
    });
  });

  test('the state on connect shows an open reminder', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 60));
    await app.reminders.tick();
    const state = await app.state();
    expect(state.openReminder).not.toBeNull();

    const stream = await openEventStream(app);
    streams.push(stream);

    expect(await stream.next()).toEqual({
      type: 'event',
      name: 'state',
      data: state,
    });
  });

  test('openLogForm goes out as its own event with the reminderId as data', async () => {
    const app = await open();
    const stream = await tab(app);
    const reminderId = '8f0c2a4e-5b1d-4c3a-9e7f-1a2b3c4d5e6f';

    app.events.openLogForm(reminderId);

    expect(await stream.next()).toEqual({
      type: 'event',
      name: 'openLogForm',
      data: { reminderId },
    });
  });
});

describe('AC 5: the ping', () => {
  test('a ping comment reaches every client every 25 s', async () => {
    const app = await open();
    const [first, second] = await tabs(app, 2);

    await app.clock.runFor(PING_MS - 1);
    expect(await first?.sentSoFar()).toEqual([]);
    expect(await second?.sentSoFar()).toEqual([]);

    await app.clock.runFor(1);
    expect(await first?.sentSoFar()).toEqual([
      { type: 'comment', text: 'ping' },
    ]);
    expect(await second?.sentSoFar()).toEqual([
      { type: 'comment', text: 'ping' },
    ]);

    await app.clock.runFor(PING_MS);
    expect(await first?.sentSoFar()).toEqual([
      { type: 'comment', text: 'ping' },
    ]);
  });
});

describe('AC 6: at most 8 streams (SR-6)', () => {
  test('a 9th request answers 503 too_many_streams with the standard error body', async () => {
    const app = await open();
    await tabs(app, MAX_STREAMS);

    const ninth = await openEventStream(app);

    await expectError(ninth.response, 503, 'too_many_streams');
  });

  test('the refused 9th request takes no stream: after one client leaves exactly one more connects', async () => {
    const app = await open();
    const [leaving] = await tabs(app, MAX_STREAMS);
    await expectError(
      (await openEventStream(app)).response,
      503,
      'too_many_streams',
    );

    await leaving?.close();
    await tab(app);

    await expectError(
      (await openEventStream(app)).response,
      503,
      'too_many_streams',
    );
  });

  test('streams opened and closed one after another free their slots', async () => {
    const app = await open();
    for (let index = 0; index <= MAX_STREAMS; index++) {
      const stream = await connectTab(app);
      await stream.close();
    }

    const opened = await tabs(app, MAX_STREAMS);

    expect(opened).toHaveLength(MAX_STREAMS);
  });

  test('a client that disconnects leaves no timer running', async () => {
    const app = await open();
    const before = app.clock.intervals().sort();

    const stream = await connectTab(app);
    await stream.close();

    expect(app.clock.intervals().sort()).toEqual(before);
  });

  test('a client that disconnects is no longer sent events, while the others are', async () => {
    const app = await open();
    const [leaving, staying] = await tabs(app, 2);
    await leaving?.close();
    const reminderId = '8f0c2a4e-5b1d-4c3a-9e7f-1a2b3c4d5e6f';

    app.events.openLogForm(reminderId);

    expect(await staying?.next()).toEqual({
      type: 'event',
      name: 'openLogForm',
      data: { reminderId },
    });
    expect(app.events.hasClients()).toBe(true);
  });
});

// Fix round 1, B1: HEAD never changes state (SR-3), so it opens no stream.
describe('HEAD /api/events', () => {
  function head(app: TestApp): Promise<Response> {
    return app.send('/api/events', {
      method: 'HEAD',
      headers: { 'sec-fetch-site': 'same-origin' },
    });
  }

  test('a HEAD request takes no stream: after 8 of them, 8 tabs still connect', async () => {
    const app = await open();
    for (let index = 0; index < MAX_STREAMS; index++) await head(app);

    const opened = await tabs(app, MAX_STREAMS);

    expect(opened).toHaveLength(MAX_STREAMS);
  });

  test('a HEAD request starts no timer', async () => {
    const app = await open();
    const before = app.clock.intervals().sort();

    await head(app);

    expect(app.clock.intervals().sort()).toEqual(before);
  });

  test('a HEAD request is no connected client', async () => {
    const app = await open();

    await head(app);

    expect(app.events.hasClients()).toBe(false);
  });
});
