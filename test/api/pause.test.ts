import { afterEach, describe, expect, test } from 'vitest';

import { PauseResponseSchema, ReminderSchema } from '../../src/api/contract.js';
import type { Reminder } from '../../src/domain/types.js';
import {
  expectError,
  instant,
  MINUTE,
  minutesAfter,
  openTestApp,
  sessionStart,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import { dataFile, exercise } from '../helpers/data-file.js';

// GH-21 ACs 2–5, 9 and 17: POST /api/pause and POST /api/resume (SPEC §7,
// FR-4, A5; decision Q3). Time comes from a fake clock, data from a temporary
// folder.

const HOUR = 60 * MINUTE;

const pushUps = exercise({ name: 'Push-ups' });

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({ exercises: [pushUps] }),
    ...options,
  });
  return harness;
}

function pause(app: TestApp, body: unknown): Promise<Response> {
  return app.send('/api/pause', { method: 'POST', body });
}

function resume(app: TestApp, body: unknown = {}): Promise<Response> {
  return app.send('/api/resume', { method: 'POST', body });
}

async function pausedUntil(response: Response): Promise<number | undefined> {
  expect(response.status).toBe(200);
  const body = PauseResponseSchema.parse(await response.json());
  return instant(body.pause.until);
}

async function openReminder(app: TestApp): Promise<Reminder> {
  const { openReminder: open } = await app.state();
  expect(open).not.toBeNull();
  return ReminderSchema.parse(open);
}

describe('pause (AC 2, FR-4)', () => {
  test('{ minutes } pauses until now + minutes and answers { pause: { until } }', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 10);
    app.clock.set(now);

    const until = await pausedUntil(await pause(app, { minutes: 30 }));

    expect(until).toBe(minutesAfter(now, 30).getTime());
  });

  test('{ until } pauses until that time', async () => {
    const app = await open();
    const until = minutesAfter(sessionStart, 90);

    const answered = await pausedUntil(
      await pause(app, { until: until.toISOString() }),
    );

    expect(answered).toBe(until.getTime());
  });

  test('the state then shows the pause and no next due time', async () => {
    const app = await open();

    await pause(app, { minutes: 45 });

    const state = await app.state();
    expect(instant(state.pause?.until)).toBe(
      minutesAfter(sessionStart, 45).getTime(),
    );
    expect(state.nextDueAt).toBeNull();
  });

  test('{ minutes } takes 1 and 1440', async () => {
    const app = await open();

    expect(await pausedUntil(await pause(app, { minutes: 1 }))).toBe(
      minutesAfter(sessionStart, 1).getTime(),
    );
    expect(await pausedUntil(await pause(app, { minutes: 1440 }))).toBe(
      minutesAfter(sessionStart, 1440).getTime(),
    );
  });

  test('{ until } exactly 24 h ahead is taken', async () => {
    const app = await open();
    const until = new Date(sessionStart.getTime() + 24 * HOUR);

    expect(
      await pausedUntil(await pause(app, { until: until.toISOString() })),
    ).toBe(until.getTime());
  });

  test('the state shows no pause before any pause', async () => {
    const app = await open();

    expect((await app.state()).pause).toBeNull();
  });
});

describe('a pause body the rules refuse (AC 3, decision Q3)', () => {
  const refused: [string, (now: Date) => unknown][] = [
    ['an until equal to now', (now) => ({ until: now.toISOString() })],
    [
      'an until in the past',
      (now) => ({ until: minutesAfter(now, -5).toISOString() }),
    ],
    [
      'an until more than 24 h ahead',
      (now) => ({
        until: new Date(now.getTime() + 24 * HOUR + 1000).toISOString(),
      }),
    ],
    [
      'both minutes and until',
      (now) => ({ minutes: 30, until: minutesAfter(now, 30).toISOString() }),
    ],
    ['neither minutes nor until', () => ({})],
    ['minutes 0', () => ({ minutes: 0 })],
    ['minutes 1441', () => ({ minutes: 1441 })],
    ['minutes that are not whole', () => ({ minutes: 1.5 })],
    ['minutes as a string', () => ({ minutes: '30' })],
    ['an extra field', () => ({ minutes: 30, reason: 'lunch' })],
    [
      'an until with an offset instead of Z (A33)',
      () => ({ until: '2026-11-19T10:00:00+01:00' }),
    ],
  ];

  test.each(refused)(
    '%s answers 400 invalid_request and starts no pause',
    async (_name, body) => {
      const app = await open();
      const now = minutesAfter(sessionStart, 10);
      app.clock.set(now);
      const before = await app.storedText();

      await expectError(await pause(app, body(now)), 400, 'invalid_request');

      const state = await app.state();
      expect(state.pause).toBeNull();
      expect(instant(state.nextDueAt ?? undefined)).toBe(
        minutesAfter(sessionStart, 60).getTime(),
      );
      expect(await app.storedText()).toBe(before);
    },
  );

  test.each(refused)(
    '%s while paused keeps the pause as it was',
    async (_name, body) => {
      const app = await open();
      await pause(app, { minutes: 30 });
      const now = minutesAfter(sessionStart, 10);
      app.clock.set(now);

      await expectError(await pause(app, body(now)), 400, 'invalid_request');

      expect(instant((await app.state()).pause?.until)).toBe(
        minutesAfter(sessionStart, 30).getTime(),
      );
    },
  );

  // A57: the field is named by its path, never by its value.
  test.each([
    ['in the past', (now: Date) => minutesAfter(now, -5)],
    [
      'more than 24 h ahead',
      (now: Date) => new Date(now.getTime() + 25 * HOUR),
    ],
  ])(
    'an until %s is refused with a message naming until, not its value',
    async (_name, untilOf) => {
      const app = await open();
      const until = untilOf(sessionStart).toISOString();

      const message = await expectError(
        await pause(app, { until }),
        400,
        'invalid_request',
      );

      expect(message).toContain('until');
      expect(message).not.toContain(until);
    },
  );
});

describe('pausing while paused (AC 4)', () => {
  test('replaces the end time with a later one', async () => {
    const app = await open();
    await pause(app, { minutes: 30 });

    const until = await pausedUntil(await pause(app, { minutes: 90 }));

    expect(until).toBe(minutesAfter(sessionStart, 90).getTime());
    expect(instant((await app.state()).pause?.until)).toBe(
      minutesAfter(sessionStart, 90).getTime(),
    );
  });

  test('replaces the end time with an earlier one', async () => {
    const app = await open();
    await pause(app, { minutes: 90 });
    const until = minutesAfter(sessionStart, 20);

    await pause(app, { until: until.toISOString() });

    expect(instant((await app.state()).pause?.until)).toBe(until.getTime());
  });
});

describe('resume (AC 5, FR-4)', () => {
  test('ends the pause at once and answers 204 with no body', async () => {
    const app = await open();
    await pause(app, { minutes: 30 });
    app.clock.set(minutesAfter(sessionStart, 10));

    const response = await resume(app);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect((await app.state()).pause).toBeNull();
  });

  test('while not paused answers 409 not_paused and changes nothing', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 10));
    const stateBefore = await app.state();
    const storedBefore = await app.storedText();

    await expectError(await resume(app), 409, 'not_paused');

    expect(await app.state()).toEqual(stateBefore);
    expect(await app.storedText()).toBe(storedBefore);
  });

  test('a second resume answers 409 not_paused', async () => {
    const app = await open();
    await pause(app, { minutes: 30 });
    expect((await resume(app)).status).toBe(204);

    await expectError(await resume(app), 409, 'not_paused');
  });

  test('a body other than {} answers 400 invalid_request and keeps the pause', async () => {
    const app = await open();
    await pause(app, { minutes: 30 });

    await expectError(await resume(app, { now: true }), 400, 'invalid_request');

    expect(instant((await app.state()).pause?.until)).toBe(
      minutesAfter(sessionStart, 30).getTime(),
    );
  });

  test('with no reminder open, the next one is due resume + intervalMinutes', async () => {
    const app = await open();
    await pause(app, { minutes: 120 });
    const resumedAt = minutesAfter(sessionStart, 75);
    app.clock.set(resumedAt);

    await resume(app);

    const state = await app.state();
    expect(state.openReminder).toBeNull();
    expect(instant(state.nextDueAt ?? undefined)).toBe(
      minutesAfter(resumedAt, 60).getTime(),
    );
  });

  test('an open pending reminder re-fires at resume', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 60));
    await app.reminders.tick();
    const fired = await openReminder(app);
    await pause(app, { minutes: 30 });
    const resumedAt = minutesAfter(sessionStart, 80);
    app.clock.set(resumedAt);

    await resume(app);

    const refired = await openReminder(app);
    expect(refired.id).toBe(fired.id);
    expect(refired.status).toBe('pending');
    expect(instant(refired.firedAt)).toBe(resumedAt.getTime());
  });
});

describe('the pause is not stored (AC 9, SPEC §3.4)', () => {
  test('pausing, replacing the pause and resuming with no reminder open leave the data file as it was', async () => {
    const app = await open();
    const before = await app.storedText();

    await pause(app, { minutes: 30 });
    expect(await app.storedText()).toBe(before);
    await pause(app, { minutes: 60 });
    expect(await app.storedText()).toBe(before);
    app.clock.set(minutesAfter(sessionStart, 10));
    await resume(app);

    expect(await app.storedText()).toBe(before);
  });
});

// AC 17: the #3 check order puts the security baseline first, then the body,
// then what the service checks.
describe('check order (AC 17)', () => {
  test('a resume body other than {} while not paused answers 400 invalid_request, not 409', async () => {
    const app = await open();

    await expectError(
      await resume(app, { minutes: 30 }),
      400,
      'invalid_request',
    );
  });

  test('a pause from a foreign Origin with an invalid body answers 403 forbidden_origin', async () => {
    const app = await open();

    const response = await app.send('/api/pause', {
      method: 'POST',
      body: { minutes: 0 },
      headers: { origin: 'http://evil.example' },
    });

    await expectError(response, 403, 'forbidden_origin');
    expect((await app.state()).pause).toBeNull();
  });

  test('a resume from a foreign Origin while paused answers 403 forbidden_origin and keeps the pause', async () => {
    const app = await open();
    await pause(app, { minutes: 30 });

    const response = await app.send('/api/resume', {
      method: 'POST',
      body: {},
      headers: { origin: 'http://evil.example' },
    });

    await expectError(response, 403, 'forbidden_origin');
    expect((await app.state()).pause).not.toBeNull();
  });

  test('a pause body that is not JSON answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(await pause(app, '{"minutes":'), 400, 'invalid_request');
  });
});
