import { afterEach, describe, expect, test } from 'vitest';

import {
  DoneResponseSchema,
  ReminderSchema,
  RemindersResponseSchema,
  SkipResponseSchema,
  SnoozeResponseSchema,
} from '../../src/api/contract.js';
import { MAX_ENTRIES, type Reminder } from '../../src/domain/types.js';
import {
  expectError,
  instant,
  localTime,
  minutesAfter,
  openTestApp,
  sessionStart,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import { dataFile, entry, exercise, reminder } from '../helpers/data-file.js';

// ACs 8–12, 19 (GET /api/reminders) and 21 (path ids, failed writes) for the
// reminder routes of SPEC §7 and the FR-28 table.

const pushUps = exercise({
  name: 'Push-ups',
  defaultTarget: 15,
  createdAt: '2026-11-01T08:00:00.000Z',
});
const pullUps = exercise({
  name: 'Pull-ups',
  category: 'pull',
  defaultTarget: 5,
  createdAt: '2026-11-02T08:00:00.000Z',
});

const firstDue = minutesAfter(sessionStart, 60);

// Yesterday's missed reminder, suggesting 6 pull-ups.
function missedReminder(overrides: Partial<Reminder> = {}): Reminder {
  return reminder({
    scheduledFor: '2026-11-18T15:00:00.000Z',
    fireTime: '2026-11-18T15:00:00.000Z',
    firedAt: '2026-11-18T15:00:00.000Z',
    status: 'missed',
    nagCount: 3,
    missedAt: '2026-11-18T15:20:00.000Z',
    suggestion: {
      exerciseId: pullUps.id,
      amount: 6,
      reason: 'Pull-ups: you did 5, 5, 6 → try 6.',
    },
    ...overrides,
  });
}

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.makeWritable();
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({ exercises: [pushUps, pullUps] }),
    ...options,
  });
  return harness;
}

// Fires the first reminder at its due time and leaves the clock at `now`.
async function withPending(app: TestApp, now: Date): Promise<Reminder> {
  app.clock.set(firstDue);
  await app.reminders.tick();
  app.clock.set(now);
  return ReminderSchema.parse((await app.state()).openReminder);
}

function post(app: TestApp, path: string, body: unknown = {}) {
  return app.send(path, { method: 'POST', body });
}

async function snooze(app: TestApp, id: string): Promise<void> {
  const response = await post(app, `/api/reminders/${id}/snooze`);
  expect(response.status).toBe(200);
}

describe('POST /api/reminders/:id/done (AC 8, FR-8)', () => {
  test('on a pending reminder logs the suggestion at now with the reminder id and answers { reminder, entries }', async () => {
    const app = await open();
    const now = minutesAfter(firstDue, 3);
    const fired = await withPending(app, now);

    const response = await post(app, `/api/reminders/${fired.id}/done`);

    expect(response.status).toBe(200);
    const body = DoneResponseSchema.parse(await response.json());
    expect(body.reminder.id).toBe(fired.id);
    expect(body.reminder.status).toBe('done');
    expect(instant(body.reminder.resolvedAt)).toBe(now.getTime());
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({
      exerciseId: pushUps.id,
      amount: 15,
      reminderId: fired.id,
    });
    expect(instant(body.entries[0]?.at)).toBe(now.getTime());
  });

  test('stores the entry and the done reminder', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 3));

    const response = await post(app, `/api/reminders/${fired.id}/done`);
    const body = DoneResponseSchema.parse(await response.json());

    const stored = await app.stored();
    expect(stored.entries).toEqual(body.entries);
    expect(stored.reminders).toEqual([body.reminder]);
    expect((await app.state()).openReminder).toBeNull();
  });

  test('on a snoozed reminder resolves it', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));
    await snooze(app, fired.id);

    const response = await post(app, `/api/reminders/${fired.id}/done`);

    expect(response.status).toBe(200);
    const body = DoneResponseSchema.parse(await response.json());
    expect(body.reminder.status).toBe('done');
    expect(body.entries).toHaveLength(1);
  });

  test('on a missed reminder logs its suggestion and keeps missedAt', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });
    const now = minutesAfter(sessionStart, 10);
    app.clock.set(now);

    const response = await post(app, `/api/reminders/${missed.id}/done`);

    expect(response.status).toBe(200);
    const body = DoneResponseSchema.parse(await response.json());
    expect(body.reminder.status).toBe('done');
    expect(body.reminder.missedAt).toBe(missed.missedAt);
    expect(instant(body.reminder.resolvedAt)).toBe(now.getTime());
    expect(body.entries[0]).toMatchObject({
      exerciseId: pullUps.id,
      amount: 6,
      reminderId: missed.id,
    });
  });

  test('logs a disabled exercise (A2)', async () => {
    const disabled = { ...pullUps, disabled: true };
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, disabled], reminders: [missed] }),
    });

    const response = await post(app, `/api/reminders/${missed.id}/done`);

    expect(response.status).toBe(200);
    expect((await app.stored()).entries).toHaveLength(1);
  });

  test('a reminder with no suggestion answers 409 no_suggestion and changes nothing', async () => {
    const withoutSuggestion = reminder({
      scheduledFor: '2026-11-18T15:00:00.000Z',
      fireTime: '2026-11-18T15:00:00.000Z',
      status: 'missed',
      missedAt: '2026-11-18T15:20:00.000Z',
    });
    const app = await open({
      data: dataFile({
        exercises: [pushUps, pullUps],
        reminders: [withoutSuggestion],
      }),
    });
    const before = await app.storedText();

    await expectError(
      await post(app, `/api/reminders/${withoutSuggestion.id}/done`),
      409,
      'no_suggestion',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('a reminder whose suggested exercise was deleted answers 409 no_suggestion (A23)', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps], reminders: [missed] }),
    });
    const before = await app.storedText();

    await expectError(
      await post(app, `/api/reminders/${missed.id}/done`),
      409,
      'no_suggestion',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('a reminder whose suggested exercise is archived answers 409 exercise_archived', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({
        exercises: [pushUps, { ...pullUps, active: false }],
        reminders: [missed],
      }),
    });
    const before = await app.storedText();

    await expectError(
      await post(app, `/api/reminders/${missed.id}/done`),
      409,
      'exercise_archived',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('a pending reminder with no suggestion stays pending after 409 no_suggestion', async () => {
    const app = await open({
      data: dataFile({ exercises: [{ ...pushUps, disabled: true }] }),
    });
    const fired = await withPending(app, minutesAfter(firstDue, 1));
    expect(fired.suggestion).toBeUndefined();

    await expectError(
      await post(app, `/api/reminders/${fired.id}/done`),
      409,
      'no_suggestion',
    );
    expect((await app.state()).openReminder?.status).toBe('pending');
  });

  test('with entries at their limit answers 409 limit_reached and the reminder stays open (A25)', async () => {
    const entries = Array.from({ length: MAX_ENTRIES }, () =>
      entry(pushUps.id, { at: '2026-11-01T09:00:00.000Z' }),
    );
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], entries }),
    });
    const fired = await withPending(app, minutesAfter(firstDue, 1));

    await expectError(
      await post(app, `/api/reminders/${fired.id}/done`),
      409,
      'limit_reached',
    );
    expect((await app.state()).openReminder?.status).toBe('pending');
    expect((await app.stored()).entries).toHaveLength(MAX_ENTRIES);
  }, 60_000);
});

describe('POST /api/reminders/:id/snooze (AC 9, FR-10)', () => {
  test('on a pending reminder sets snoozed, counts it and sets snoozedUntil now + snoozeMinutes', async () => {
    const app = await open();
    const now = minutesAfter(firstDue, 4);
    const fired = await withPending(app, now);

    const response = await post(app, `/api/reminders/${fired.id}/snooze`);

    expect(response.status).toBe(200);
    const body = SnoozeResponseSchema.parse(await response.json());
    expect(body.reminder.id).toBe(fired.id);
    expect(body.reminder.status).toBe('snoozed');
    expect(body.reminder.snoozeCount).toBe(1);
    expect(instant(body.reminder.snoozedUntil)).toBe(
      minutesAfter(now, 10).getTime(),
    );
    expect((await app.stored()).reminders).toEqual([body.reminder]);
  });

  test('a second snooze after the re-fire counts 2', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 1));
    await snooze(app, fired.id);
    app.clock.set(minutesAfter(firstDue, 11));
    await app.reminders.tick();

    const response = await post(app, `/api/reminders/${fired.id}/snooze`);

    const body = SnoozeResponseSchema.parse(await response.json());
    expect(body.reminder.snoozeCount).toBe(2);
  });

  test('keeps the reminder open: no next due time', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 1));

    await snooze(app, fired.id);

    const state = await app.state();
    expect(state.openReminder?.status).toBe('snoozed');
    expect(state.nextDueAt).toBeNull();
  });
});

describe('POST /api/reminders/:id/skip (AC 10, FR-11)', () => {
  test('on a pending reminder with a reason sets skipped, resolvedAt and skipReason', async () => {
    const app = await open();
    const now = minutesAfter(firstDue, 2);
    const fired = await withPending(app, now);

    const response = await post(app, `/api/reminders/${fired.id}/skip`, {
      reason: 'busy',
    });

    expect(response.status).toBe(200);
    const body = SkipResponseSchema.parse(await response.json());
    expect(body.reminder.status).toBe('skipped');
    expect(instant(body.reminder.resolvedAt)).toBe(now.getTime());
    expect(body.reminder.skipReason).toBe('busy');
    expect((await app.stored()).reminders).toEqual([body.reminder]);
    expect((await app.state()).openReminder).toBeNull();
  });

  test('without a reason stores no skipReason', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));

    const response = await post(app, `/api/reminders/${fired.id}/skip`);

    const body = SkipResponseSchema.parse(await response.json());
    expect(body.reminder.status).toBe('skipped');
    expect(body.reminder.skipReason).toBeUndefined();
  });

  test('logs no entry', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));

    await post(app, `/api/reminders/${fired.id}/skip`);

    expect((await app.stored()).entries).toEqual([]);
  });

  test('on a snoozed reminder sets skipped', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));
    await snooze(app, fired.id);

    const response = await post(app, `/api/reminders/${fired.id}/skip`);

    const body = SkipResponseSchema.parse(await response.json());
    expect(body.reminder.status).toBe('skipped');
  });

  test('on a missed reminder sets skipped and keeps missedAt', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });

    const response = await post(app, `/api/reminders/${missed.id}/skip`, {
      reason: 'injury',
    });

    expect(response.status).toBe(200);
    const body = SkipResponseSchema.parse(await response.json());
    expect(body.reminder.status).toBe('skipped');
    expect(body.reminder.missedAt).toBe(missed.missedAt);
    expect(body.reminder.skipReason).toBe('injury');
  });

  test.each([
    ['1 char', 'x'],
    ['100 chars', 'x'.repeat(100)],
    ['a reason not in the presets', 'pull-up bar broken'],
  ])('accepts a reason of %s', async (_name, reason) => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));

    const response = await post(app, `/api/reminders/${fired.id}/skip`, {
      reason,
    });

    expect(response.status).toBe(200);
  });

  test.each([
    ['empty', ''],
    ['101 chars', 'x'.repeat(101)],
    ['a newline', 'too\ntired'],
    ['an escape character', 'too\u001btired'],
    ['a C1 control character', 'too\u0085tired'],
  ])(
    'a reason that is %s answers 400 invalid_request naming reason, and nothing changes',
    async (_name, reason) => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 2));
      const before = await app.storedText();

      const message = await expectError(
        await post(app, `/api/reminders/${fired.id}/skip`, { reason }),
        400,
        'invalid_request',
      );

      expect(message).toContain('reason');
      expect(await app.storedText()).toBe(before);
      expect((await app.state()).openReminder?.status).toBe('pending');
    },
  );

  test('a bad reason is named in the message, never quoted (A57)', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));

    const message = await expectError(
      await post(app, `/api/reminders/${fired.id}/skip`, {
        reason: `secret-injury-${'x'.repeat(100)}`,
      }),
      400,
      'invalid_request',
    );

    expect(message).not.toContain('secret-injury');
  });
});

describe('resolving a missed reminder (AC 11, A4)', () => {
  test('Done never touches the open reminder and does not move the schedule', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });
    const current = await withPending(app, minutesAfter(firstDue, 5));

    const response = await post(app, `/api/reminders/${missed.id}/done`);

    expect(response.status).toBe(200);
    const state = await app.state();
    expect(state.openReminder).toEqual(current);
    expect(state.nextDueAt).toBeNull();
    const stored = await app.stored();
    expect(stored.reminders.find(({ id }) => id === current.id)).toEqual(
      current,
    );
  });

  test('Skip never touches the open reminder', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });
    const current = await withPending(app, minutesAfter(firstDue, 5));

    await post(app, `/api/reminders/${missed.id}/skip`);

    expect((await app.state()).openReminder).toEqual(current);
  });

  test('Skip with no reminder open does not move the interval start', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });
    app.clock.set(minutesAfter(sessionStart, 30));

    await post(app, `/api/reminders/${missed.id}/skip`);

    expect(instant((await app.state()).nextDueAt ?? undefined)).toBe(
      firstDue.getTime(),
    );
  });

  test('Done with no reminder open moves the interval start to the entry time (FR-6)', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });
    const now = minutesAfter(sessionStart, 30);
    app.clock.set(now);

    await post(app, `/api/reminders/${missed.id}/done`);

    expect(instant((await app.state()).nextDueAt ?? undefined)).toBe(
      minutesAfter(now, 60).getTime(),
    );
  });
});

describe('actions the FR-28 table does not allow (AC 12)', () => {
  async function expectRefused(
    app: TestApp,
    id: string,
    action: string,
  ): Promise<void> {
    const before = await app.storedText();
    const stateBefore = await app.state();

    await expectError(
      await post(app, `/api/reminders/${id}/${action}`),
      409,
      'reminder_not_open',
    );

    expect(await app.storedText()).toBe(before);
    expect(await app.state()).toEqual(stateBefore);
  }

  test('snooze on a snoozed reminder', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 1));
    await snooze(app, fired.id);

    await expectRefused(app, fired.id, 'snooze');
  });

  test('snooze on a missed reminder', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });

    await expectRefused(app, missed.id, 'snooze');
  });

  describe.each(['done', 'skipped'] as const)('on a %s reminder', (status) => {
    test.each(['done', 'snooze', 'skip'])('%s', async (action) => {
      const closed = missedReminder({
        status,
        resolvedAt: '2026-11-18T15:30:00.000Z',
      });
      const app = await open({
        data: dataFile({ exercises: [pushUps, pullUps], reminders: [closed] }),
      });

      await expectRefused(app, closed.id, action);
    });
  });

  test('a reminder closed in this session refuses a second done', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 1));
    await post(app, `/api/reminders/${fired.id}/done`);

    await expectRefused(app, fired.id, 'done');
    expect((await app.stored()).entries).toHaveLength(1);
  });

  test('of two Done requests sent at once, one logs and one gets reminder_not_open', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 1));

    const responses = await Promise.all([
      post(app, `/api/reminders/${fired.id}/done`),
      post(app, `/api/reminders/${fired.id}/done`),
    ]);

    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect((await app.stored()).entries).toHaveLength(1);
  });

  test.each([
    ['done', 'skip'],
    ['skip', 'done'],
  ])(
    'of %s and %s sent at once, one succeeds and one gets reminder_not_open',
    async (first, second) => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 1));

      const responses = await Promise.all([
        post(app, `/api/reminders/${fired.id}/${first}`),
        post(app, `/api/reminders/${fired.id}/${second}`),
      ]);

      const statuses = responses.map(({ status }) => status).sort();
      expect(statuses).toEqual([200, 409]);
      const refused = responses.find(({ status }) => status === 409);
      if (refused === undefined) throw new Error('no refused request');
      await expectError(refused, 409, 'reminder_not_open');
      const [stored] = (await app.stored()).reminders;
      const [firstResponse] = responses;
      const winner = firstResponse.status === 200 ? first : second;
      expect(stored?.status).toBe(winner === 'done' ? 'done' : 'skipped');
    },
  );
});

describe('path ids (AC 21, A34)', () => {
  test.each(['done', 'snooze', 'skip'])(
    'a malformed id on %s answers 400 invalid_request',
    async (action) => {
      const app = await open();

      await expectError(
        await post(app, `/api/reminders/not-a-uuid/${action}`),
        400,
        'invalid_request',
      );
    },
  );

  test.each(['done', 'snooze', 'skip'])(
    'a well-formed unknown id on %s answers 404 not_found',
    async (action) => {
      const app = await open();

      await expectError(
        await post(
          app,
          `/api/reminders/1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b/${action}`,
        ),
        404,
        'not_found',
      );
    },
  );
});

describe('request bodies (AC 21, SPEC §7)', () => {
  test.each(['done', 'snooze'])(
    '%s with an unknown field answers 400 invalid_request naming it',
    async (action) => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 1));

      const message = await expectError(
        await post(app, `/api/reminders/${fired.id}/${action}`, {
          extra: true,
        }),
        400,
        'invalid_request',
      );

      expect(message).toContain('extra');
      expect((await app.state()).openReminder?.status).toBe('pending');
    },
  );

  test.each(['done', 'snooze', 'skip'])(
    '%s with a body that is not JSON answers 400 invalid_request',
    async (action) => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 1));

      await expectError(
        await post(app, `/api/reminders/${fired.id}/${action}`, '{"reason":'),
        400,
        'invalid_request',
      );
    },
  );

  test.each(['done', 'snooze', 'skip'])(
    '%s with a JSON array instead of an object answers 400 invalid_request',
    async (action) => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 1));

      await expectError(
        await post(app, `/api/reminders/${fired.id}/${action}`, []),
        400,
        'invalid_request',
      );
    },
  );
});

// AC 21: a request with several problems is answered for the first in the
// order path id, body schema, reminder exists, reminder state, then the
// exercise and suggestion checks.
describe('a request with several problems (AC 21, check order)', () => {
  const dips = exercise({
    name: 'Dips',
    active: false,
    createdAt: '2026-11-03T08:00:00.000Z',
  });
  const closedAt = {
    status: 'done',
    resolvedAt: '2026-11-18T15:30:00.000Z',
  } as const;

  async function expectAnswered(
    app: TestApp,
    path: string,
    body: unknown,
    status: number,
    code: 'invalid_request' | 'reminder_not_open',
  ): Promise<void> {
    const before = await app.storedText();

    await expectError(await post(app, path, body), status, code);

    expect(await app.storedText()).toBe(before);
  }

  test.each(['done', 'snooze', 'skip'])(
    '%s: a bad body before an unknown reminder answers 400 invalid_request',
    async (action) => {
      const app = await open();

      await expectAnswered(
        app,
        `/api/reminders/1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b/${action}`,
        { extra: true },
        400,
        'invalid_request',
      );
    },
  );

  test.each(['done', 'snooze', 'skip'])(
    '%s: a bad body before a closed reminder answers 400 invalid_request',
    async (action) => {
      const closed = missedReminder(closedAt);
      const app = await open({
        data: dataFile({ exercises: [pushUps, pullUps], reminders: [closed] }),
      });

      await expectAnswered(
        app,
        `/api/reminders/${closed.id}/${action}`,
        { extra: true },
        400,
        'invalid_request',
      );
    },
  );

  test('done: a closed reminder with no suggestion answers 409 reminder_not_open', async () => {
    const closed = reminder({
      scheduledFor: '2026-11-18T15:00:00.000Z',
      fireTime: '2026-11-18T15:00:00.000Z',
      ...closedAt,
    });
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [closed] }),
    });

    await expectAnswered(
      app,
      `/api/reminders/${closed.id}/done`,
      {},
      409,
      'reminder_not_open',
    );
  });

  test('done: a closed reminder whose suggested exercise was deleted answers 409 reminder_not_open', async () => {
    const closed = missedReminder({
      ...closedAt,
      suggestion: {
        exerciseId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
        amount: 6,
        reason: 'Earlier suggestion.',
      },
    });
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [closed] }),
    });

    await expectAnswered(
      app,
      `/api/reminders/${closed.id}/done`,
      {},
      409,
      'reminder_not_open',
    );
  });

  test('done: a closed reminder whose suggested exercise is archived answers 409 reminder_not_open', async () => {
    const closed = missedReminder({
      ...closedAt,
      suggestion: { exerciseId: dips.id, amount: 6, reason: 'Dips.' },
    });
    const app = await open({
      data: dataFile({
        exercises: [pushUps, pullUps, dips],
        reminders: [closed],
      }),
    });

    await expectAnswered(
      app,
      `/api/reminders/${closed.id}/done`,
      {},
      409,
      'reminder_not_open',
    );
  });
});

describe('a route write that fails (AC 21, SPEC §3.5)', () => {
  test.skipIf(process.getuid?.() === 0)(
    'answers 500 storage_error with a fixed message holding no path, and nothing changes',
    async () => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 1));
      const before = await app.storedText();
      await app.makeReadOnly();

      const message = await expectError(
        await post(app, `/api/reminders/${fired.id}/snooze`),
        500,
        'storage_error',
      );

      expect(message).not.toContain(app.dataDir);
      expect(message).not.toContain('data.json');
      expect(await app.storedText()).toBe(before);
      expect((await app.state()).openReminder).toEqual(fired);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'two failures answer the same message',
    async () => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 1));
      await app.makeReadOnly();

      const first = await expectError(
        await post(app, `/api/reminders/${fired.id}/snooze`),
        500,
        'storage_error',
      );
      const second = await expectError(
        await post(app, `/api/reminders/${fired.id}/done`),
        500,
        'storage_error',
      );

      expect(second).toBe(first);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'shows storage_write_failed until the next successful write',
    async () => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 1));
      await app.makeReadOnly();
      await post(app, `/api/reminders/${fired.id}/snooze`);

      expect((await app.state()).warnings.map(({ code }) => code)).toEqual([
        'storage_write_failed',
      ]);

      await app.makeWritable();
      const response = await post(app, `/api/reminders/${fired.id}/snooze`);

      expect(response.status).toBe(200);
      expect((await app.state()).warnings).toEqual([]);
    },
  );
});

describe('GET /api/reminders (AC 19, SPEC §3.4, §7)', () => {
  // One reminder per local day around 2026-11-19, a skipped one at 23:59 and
  // a done one at 00:00, so day boundaries decide the result.
  const lateOn18 = missedReminder({
    scheduledFor: localTime(2026, 11, 18, 23, 59),
    status: 'skipped',
    resolvedAt: localTime(2026, 11, 19, 0, 5),
  });
  const startOf19 = missedReminder({
    scheduledFor: localTime(2026, 11, 19, 0, 0),
    status: 'missed',
  });
  const lateOn19 = missedReminder({
    scheduledFor: localTime(2026, 11, 19, 23, 59),
    status: 'done',
    resolvedAt: localTime(2026, 11, 20, 0, 1),
  });
  const startOf20 = missedReminder({
    scheduledFor: localTime(2026, 11, 20, 0, 0),
    status: 'missed',
  });
  // Stored out of order, so the answer's order comes from scheduledFor.
  const reminders = [startOf19, startOf20, lateOn18, lateOn19];

  async function list(app: TestApp, query: string) {
    const response = await app.send(`/api/reminders${query}`);
    expect(response.status).toBe(200);
    return RemindersResponseSchema.parse(await response.json());
  }

  async function openWithReminders(): Promise<TestApp> {
    return open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders }),
    });
  }

  test('answers every reminder newest scheduledFor first, with total', async () => {
    const app = await openWithReminders();

    const body = await list(app, '');

    expect(body.reminders.map(({ id }) => id)).toEqual([
      startOf20.id,
      lateOn19.id,
      startOf19.id,
      lateOn18.id,
    ]);
    expect(body.total).toBe(4);
  });

  test('from and to select by the local day of scheduledFor, both inclusive', async () => {
    const app = await openWithReminders();

    const body = await list(app, '?from=2026-11-19&to=2026-11-19');

    expect(body.reminders.map(({ id }) => id)).toEqual([
      lateOn19.id,
      startOf19.id,
    ]);
    expect(body.total).toBe(2);
  });

  test('from alone selects that day and later', async () => {
    const app = await openWithReminders();

    const body = await list(app, '?from=2026-11-19');

    expect(body.total).toBe(3);
  });

  test('to alone selects that day and earlier', async () => {
    const app = await openWithReminders();

    const body = await list(app, '?to=2026-11-18');

    expect(body.reminders.map(({ id }) => id)).toEqual([lateOn18.id]);
  });

  test('status selects by status', async () => {
    const app = await openWithReminders();

    const body = await list(app, '?status=missed');

    expect(body.reminders.map(({ id }) => id)).toEqual([
      startOf20.id,
      startOf19.id,
    ]);
    expect(body.total).toBe(2);
  });

  test('the Today view query: status=missed and today', async () => {
    const app = await openWithReminders();

    const body = await list(
      app,
      '?status=missed&from=2026-11-19&to=2026-11-19',
    );

    expect(body.reminders.map(({ id }) => id)).toEqual([startOf19.id]);
  });

  test('limit and offset page the list; total counts every match', async () => {
    const app = await openWithReminders();

    const body = await list(app, '?limit=2&offset=1');

    expect(body.reminders.map(({ id }) => id)).toEqual([
      lateOn19.id,
      startOf19.id,
    ]);
    expect(body.total).toBe(4);
  });

  test('limit defaults to 100', async () => {
    const many = Array.from({ length: 101 }, (_, index) =>
      missedReminder({
        scheduledFor: new Date(
          Date.parse('2026-11-01T00:00:00.000Z') + index * 60 * 60 * 1000,
        ).toISOString(),
      }),
    );
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: many }),
    });

    const body = await list(app, '');

    expect(body.reminders).toHaveLength(100);
    expect(body.total).toBe(101);
  });

  test('an offset past the end answers an empty page with the total', async () => {
    const app = await openWithReminders();

    const body = await list(app, '?offset=10');

    expect(body.reminders).toEqual([]);
    expect(body.total).toBe(4);
  });

  test('an empty history answers an empty list', async () => {
    const app = await open();

    const body = await list(app, '');

    expect(body).toEqual({ reminders: [], total: 0 });
  });

  test.each([
    ['limit 0', '?limit=0'],
    ['limit 501', '?limit=501'],
    ['a limit that is not a number', '?limit=ten'],
    ['an empty limit', '?limit='],
    ['offset 50 001', '?offset=50001'],
    ['a negative offset', '?offset=-1'],
    ['an unknown status', '?status=open'],
    ['a from that is not a date', '?from=2026-13-01'],
    ['a from with a time', '?from=2026-11-19T00:00:00Z'],
    ['a to that is not a date', '?to=yesterday'],
    ['from later than to', '?from=2026-11-20&to=2026-11-19'],
    ['an unknown parameter', '?sort=asc'],
    ['exerciseId, which reminders do not take', `?exerciseId=${pushUps.id}`],
  ])('%s answers 400 invalid_request', async (_name, query) => {
    const app = await openWithReminders();

    await expectError(
      await app.send(`/api/reminders${query}`),
      400,
      'invalid_request',
    );
  });

  test.each([
    ['limit 1', '?limit=1', 1],
    ['limit 500', '?limit=500', 4],
    ['offset 50 000', '?offset=50000', 0],
  ])('accepts %s', async (_name, query, count) => {
    const app = await openWithReminders();

    const body = await list(app, query);

    expect(body.reminders).toHaveLength(count);
  });
});
