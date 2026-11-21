import { afterEach, describe, expect, test } from 'vitest';

import {
  EntriesResponseSchema,
  PostEntriesResponseSchema,
  ReminderSchema,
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

// ACs 13–16, 19 (GET /api/entries) and 21 (bodies, limits, failed writes) for
// the entry routes of SPEC §7 and the FR-6 rules.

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
const archived = exercise({
  name: 'Dips',
  active: false,
  createdAt: '2026-11-03T08:00:00.000Z',
});
const disabled = exercise({
  name: 'Squats',
  category: 'legs',
  disabled: true,
  createdAt: '2026-11-04T08:00:00.000Z',
});
const unknownExerciseId = '1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b';

const firstDue = minutesAfter(sessionStart, 60);

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.makeWritable();
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({ exercises: [pushUps, pullUps, archived, disabled] }),
    ...options,
  });
  return harness;
}

function logEntries(app: TestApp, body: unknown) {
  return app.send('/api/entries', { method: 'POST', body });
}

async function logged(app: TestApp, body: unknown) {
  const response = await logEntries(app, body);
  expect(response.status).toBe(201);
  return PostEntriesResponseSchema.parse(await response.json());
}

async function nextDue(app: TestApp): Promise<number | undefined> {
  return instant((await app.state()).nextDueAt ?? undefined);
}

// Fires the first reminder at its due time and leaves the clock at `now`.
async function withPending(app: TestApp, now: Date): Promise<Reminder> {
  app.clock.set(firstDue);
  await app.reminders.tick();
  app.clock.set(now);
  return ReminderSchema.parse((await app.state()).openReminder);
}

function missedReminder(overrides: Partial<Reminder> = {}): Reminder {
  return reminder({
    scheduledFor: '2026-11-18T15:00:00.000Z',
    fireTime: '2026-11-18T15:00:00.000Z',
    firedAt: '2026-11-18T15:00:00.000Z',
    status: 'missed',
    missedAt: '2026-11-18T15:20:00.000Z',
    ...overrides,
  });
}

describe('POST /api/entries (AC 13)', () => {
  test('stores the entries and answers 201 { entries, reminder: null }', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 20);
    app.clock.set(now);

    const body = await logged(app, {
      entries: [
        { exerciseId: pushUps.id, amount: 20, sets: 2, note: 'slow' },
        { exerciseId: pullUps.id, amount: 6 },
      ],
    });

    expect(body.reminder).toBeNull();
    expect(body.entries).toHaveLength(2);
    expect(body.entries[0]).toMatchObject({
      exerciseId: pushUps.id,
      amount: 20,
      sets: 2,
      note: 'slow',
    });
    expect(body.entries[1]).toMatchObject({
      exerciseId: pullUps.id,
      amount: 6,
    });
    expect(body.entries[0]?.reminderId).toBeUndefined();
    expect((await app.stored()).entries).toEqual(body.entries);
  });

  test('gives each entry its own uuid', async () => {
    const app = await open();

    const body = await logged(app, {
      entries: [
        { exerciseId: pushUps.id, amount: 20 },
        { exerciseId: pushUps.id, amount: 20 },
      ],
    });

    expect(new Set(body.entries.map(({ id }) => id)).size).toBe(2);
  });

  test('at defaults to now', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 20);
    app.clock.set(now);

    const body = await logged(app, {
      entries: [{ exerciseId: pushUps.id, amount: 20 }],
    });

    expect(instant(body.entries[0]?.at)).toBe(now.getTime());
  });

  test('keeps an at in the past', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 20));

    const body = await logged(app, {
      entries: [
        {
          exerciseId: pushUps.id,
          amount: 20,
          at: '2026-11-18T17:00:00.000Z',
        },
      ],
    });

    expect(instant(body.entries[0]?.at)).toBe(
      Date.parse('2026-11-18T17:00:00.000Z'),
    );
  });

  // SR-5: an unbounded fraction must not grow the data file, so `at` is
  // stored the way toISOString() writes it.
  test.each([
    [
      'a very long fraction',
      `2026-11-18T17:00:00.123${'4'.repeat(30_000)}Z`,
      '2026-11-18T17:00:00.123Z',
    ],
    ['no fraction', '2026-11-18T17:00:00Z', '2026-11-18T17:00:00.000Z'],
  ])('an at with %s is stored in normal form', async (_name, at, normal) => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 20));

    await logged(app, {
      entries: [{ exerciseId: pushUps.id, amount: 20, at }],
    });

    const [stored] = (await app.stored()).entries;
    expect(stored?.at).toBe(normal);
  });

  test('accepts an at equal to now', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 20);
    app.clock.set(now);

    const response = await logEntries(app, {
      entries: [{ exerciseId: pushUps.id, amount: 20, at: now.toISOString() }],
    });

    expect(response.status).toBe(201);
  });

  test('an at in the future answers 400 invalid_request and logs nothing', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 20);
    app.clock.set(now);
    const before = await app.storedText();

    await expectError(
      await logEntries(app, {
        entries: [
          { exerciseId: pushUps.id, amount: 20 },
          {
            exerciseId: pullUps.id,
            amount: 5,
            at: new Date(now.getTime() + 1000).toISOString(),
          },
        ],
      }),
      400,
      'invalid_request',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('logs a disabled exercise (A2)', async () => {
    const app = await open();

    const body = await logged(app, {
      entries: [{ exerciseId: disabled.id, amount: 20 }],
    });

    expect(body.entries[0]?.exerciseId).toBe(disabled.id);
  });

  test('an unknown exercise answers 400 unknown_exercise and nothing is logged', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(
      await logEntries(app, {
        entries: [
          { exerciseId: pushUps.id, amount: 20 },
          { exerciseId: unknownExerciseId, amount: 5 },
        ],
      }),
      400,
      'unknown_exercise',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('an archived exercise answers 409 exercise_archived and nothing is logged', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(
      await logEntries(app, {
        entries: [
          { exerciseId: pushUps.id, amount: 20 },
          { exerciseId: archived.id, amount: 5 },
        ],
      }),
      409,
      'exercise_archived',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('a refused request leaves the schedule alone', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 20));

    await logEntries(app, {
      entries: [
        { exerciseId: pushUps.id, amount: 20 },
        { exerciseId: archived.id, amount: 5 },
      ],
    });

    expect(await nextDue(app)).toBe(firstDue.getTime());
  });

  test('with entries at their limit answers 409 limit_reached and logs nothing (A25)', async () => {
    const entries = Array.from({ length: MAX_ENTRIES }, () =>
      entry(pushUps.id, { at: '2026-11-01T09:00:00.000Z' }),
    );
    const app = await open({
      data: dataFile({ exercises: [pushUps], entries }),
    });

    await expectError(
      await logEntries(app, {
        entries: [{ exerciseId: pushUps.id, amount: 20 }],
      }),
      409,
      'limit_reached',
    );
    expect((await app.stored()).entries).toHaveLength(MAX_ENTRIES);
  }, 60_000);

  test('a request that would pass the entries limit logs none of its entries', async () => {
    const entries = Array.from({ length: MAX_ENTRIES - 1 }, () =>
      entry(pushUps.id, { at: '2026-11-01T09:00:00.000Z' }),
    );
    const app = await open({
      data: dataFile({ exercises: [pushUps], entries }),
    });

    await expectError(
      await logEntries(app, {
        entries: [
          { exerciseId: pushUps.id, amount: 20 },
          { exerciseId: pushUps.id, amount: 20 },
        ],
      }),
      409,
      'limit_reached',
    );
    expect((await app.stored()).entries).toHaveLength(MAX_ENTRIES - 1);
  }, 60_000);
});

describe('POST /api/entries bodies (AC 13, AC 21, A57)', () => {
  test.each([
    ['no entries', { entries: [] }, 'entries'],
    [
      '21 entries',
      {
        entries: Array.from({ length: 21 }, () => ({
          exerciseId: pushUps.id,
          amount: 1,
        })),
      },
      'entries',
    ],
    [
      'an amount of 0',
      { entries: [{ exerciseId: pushUps.id, amount: 0 }] },
      'entries.0.amount',
    ],
    [
      'an amount of 10 001',
      { entries: [{ exerciseId: pushUps.id, amount: 10_001 }] },
      'entries.0.amount',
    ],
    [
      'a fractional amount',
      { entries: [{ exerciseId: pushUps.id, amount: 1.5 }] },
      'entries.0.amount',
    ],
    [
      'sets of 101',
      { entries: [{ exerciseId: pushUps.id, amount: 5, sets: 101 }] },
      'entries.0.sets',
    ],
    [
      'a note of 501 chars',
      {
        entries: [{ exerciseId: pushUps.id, amount: 5, note: 'x'.repeat(501) }],
      },
      'entries.0.note',
    ],
    [
      'a note with a newline',
      { entries: [{ exerciseId: pushUps.id, amount: 5, note: 'a\nb' }] },
      'entries.0.note',
    ],
    [
      'an at without Z',
      {
        entries: [
          { exerciseId: pushUps.id, amount: 5, at: '2026-11-19T08:00:00' },
        ],
      },
      'entries.0.at',
    ],
    [
      'an at before 2000',
      {
        entries: [
          { exerciseId: pushUps.id, amount: 5, at: '1999-12-31T23:59:59.000Z' },
        ],
      },
      'entries.0.at',
    ],
    [
      'a malformed exerciseId',
      { entries: [{ exerciseId: 'push-ups', amount: 5 }] },
      'entries.0.exerciseId',
    ],
    [
      'a missing amount',
      { entries: [{ exerciseId: pushUps.id }] },
      'entries.0.amount',
    ],
    [
      'an unknown field in an entry',
      { entries: [{ exerciseId: pushUps.id, amount: 5, reps: 5 }] },
      'entries.0.reps',
    ],
    [
      'an unknown top-level field',
      { entries: [{ exerciseId: pushUps.id, amount: 5 }], when: 'now' },
      'when',
    ],
    [
      'a malformed reminderId',
      { entries: [{ exerciseId: pushUps.id, amount: 5 }], reminderId: 'x' },
      'reminderId',
    ],
    [
      'an id given by the client',
      {
        entries: [{ id: unknownExerciseId, exerciseId: pushUps.id, amount: 5 }],
      },
      'entries.0.id',
    ],
  ])(
    '%s answers 400 invalid_request naming %s, and logs nothing',
    async (_name, body, field) => {
      const app = await open();
      const before = await app.storedText();

      const message = await expectError(
        await logEntries(app, body),
        400,
        'invalid_request',
      );

      expect(message).toContain(field);
      expect(await app.storedText()).toBe(before);
    },
  );

  test('a bad note is named by its path, never quoted', async () => {
    const app = await open();

    const message = await expectError(
      await logEntries(app, {
        entries: [
          { exerciseId: pushUps.id, amount: 5, note: 'my-private-note\u0007' },
        ],
      }),
      400,
      'invalid_request',
    );

    expect(message).not.toContain('my-private-note');
  });

  test('a bad amount is named by its path, never quoted', async () => {
    const app = await open();

    const message = await expectError(
      await logEntries(app, {
        entries: [{ exerciseId: pushUps.id, amount: 987_654_321 }],
      }),
      400,
      'invalid_request',
    );

    expect(message).not.toContain('987654321');
  });

  test('a body that is not JSON answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(
      await logEntries(app, '{"entries": ['),
      400,
      'invalid_request',
    );
  });

  test('a missing body answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(
      await app.send('/api/entries', { method: 'POST' }),
      400,
      'invalid_request',
    );
  });
});

describe('no reminder open (AC 14, FR-6)', () => {
  test('an entry at now moves the interval start to now', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 30);
    app.clock.set(now);

    await logged(app, { entries: [{ exerciseId: pushUps.id, amount: 20 }] });

    expect(await nextDue(app)).toBe(minutesAfter(now, 60).getTime());
  });

  test('an entry later than the interval start moves it to the entry’s at, not now', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 30));

    await logged(app, {
      entries: [
        {
          exerciseId: pushUps.id,
          amount: 20,
          at: minutesAfter(sessionStart, 10).toISOString(),
        },
      ],
    });

    expect(await nextDue(app)).toBe(minutesAfter(sessionStart, 70).getTime());
  });

  test('an entry earlier than the interval start does not move it', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 30));

    await logged(app, {
      entries: [
        {
          exerciseId: pushUps.id,
          amount: 20,
          at: minutesAfter(sessionStart, -60).toISOString(),
        },
      ],
    });

    expect(await nextDue(app)).toBe(firstDue.getTime());
  });

  test('of several entries, the latest at sets the interval start', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 30));

    await logged(app, {
      entries: [
        {
          exerciseId: pushUps.id,
          amount: 20,
          at: minutesAfter(sessionStart, 25).toISOString(),
        },
        {
          exerciseId: pullUps.id,
          amount: 5,
          at: minutesAfter(sessionStart, 15).toISOString(),
        },
      ],
    });

    expect(await nextDue(app)).toBe(minutesAfter(sessionStart, 85).getTime());
  });

  test('the next reminder comes due at the moved time', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 30);
    app.clock.set(now);
    await logged(app, { entries: [{ exerciseId: pushUps.id, amount: 20 }] });

    app.clock.set(firstDue);
    await app.reminders.tick();
    expect((await app.stored()).reminders).toEqual([]);

    app.clock.set(minutesAfter(now, 60));
    await app.reminders.tick();
    expect((await app.stored()).reminders).toHaveLength(1);
  });

  test('an entry after a skipped reminder moves the interval start past the skip', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 5));
    await app.send(`/api/reminders/${fired.id}/skip`, {
      method: 'POST',
      body: {},
    });
    const logTime = minutesAfter(firstDue, 25);
    app.clock.set(logTime);

    await logged(app, { entries: [{ exerciseId: pushUps.id, amount: 20 }] });

    expect(await nextDue(app)).toBe(minutesAfter(logTime, 60).getTime());
  });
});

describe('a reminder open, no reminderId (AC 15, FR-6, A21)', () => {
  test('an entry at or after the fire time resolves it as done and answers it', async () => {
    const app = await open();
    const now = minutesAfter(firstDue, 10);
    const fired = await withPending(app, now);

    const body = await logged(app, {
      entries: [{ exerciseId: pullUps.id, amount: 6 }],
    });

    expect(body.reminder?.id).toBe(fired.id);
    expect(body.reminder?.status).toBe('done');
    expect(instant(body.reminder?.resolvedAt)).toBe(now.getTime());
    expect(body.entries[0]?.reminderId).toBe(fired.id);
    const stored = await app.stored();
    expect(stored.reminders).toEqual([body.reminder]);
    expect(stored.entries).toEqual(body.entries);
    expect((await app.state()).openReminder).toBeNull();
  });

  test('an entry at exactly the fire time resolves it', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 10));

    const body = await logged(app, {
      entries: [{ exerciseId: pullUps.id, amount: 6, at: fired.fireTime }],
    });

    expect(body.reminder?.status).toBe('done');
  });

  test('the next reminder is due intervalMinutes after the logging time, not the entry’s at', async () => {
    const app = await open();
    const now = minutesAfter(firstDue, 10);
    await withPending(app, now);

    const body = await logged(app, {
      entries: [
        {
          exerciseId: pullUps.id,
          amount: 6,
          at: minutesAfter(firstDue, 5).toISOString(),
        },
      ],
    });

    expect(instant(body.reminder?.resolvedAt)).toBe(now.getTime());
    expect(await nextDue(app)).toBe(minutesAfter(now, 60).getTime());
  });

  test('resolves a snoozed reminder too', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));
    await app.send(`/api/reminders/${fired.id}/snooze`, {
      method: 'POST',
      body: {},
    });
    app.clock.set(minutesAfter(firstDue, 5));

    const body = await logged(app, {
      entries: [{ exerciseId: pullUps.id, amount: 6 }],
    });

    expect(body.reminder?.id).toBe(fired.id);
    expect(body.reminder?.status).toBe('done');
  });

  test('an entry dated after the first fire but before the re-fire resolves it (A21)', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 2));
    await app.send(`/api/reminders/${fired.id}/snooze`, {
      method: 'POST',
      body: {},
    });
    app.clock.set(minutesAfter(firstDue, 12));
    await app.reminders.tick();
    app.clock.set(minutesAfter(firstDue, 14));

    const body = await logged(app, {
      entries: [
        {
          exerciseId: pullUps.id,
          amount: 6,
          at: minutesAfter(firstDue, 1).toISOString(),
        },
      ],
    });

    expect(body.reminder?.status).toBe('done');
  });

  test('an entry before the fire time is stored but changes neither the reminder nor the schedule', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 10));

    const body = await logged(app, {
      entries: [
        {
          exerciseId: pullUps.id,
          amount: 6,
          at: new Date(firstDue.getTime() - 1000).toISOString(),
        },
      ],
    });

    expect(body.reminder).toBeNull();
    expect(body.entries[0]?.reminderId).toBeUndefined();
    const state = await app.state();
    expect(state.openReminder).toEqual(fired);
    expect(state.nextDueAt).toBeNull();
    expect((await app.stored()).entries).toEqual(body.entries);
  });

  test('of entries before and after the fire time, only those at or after it get its reminderId', async () => {
    const app = await open();
    const now = minutesAfter(firstDue, 10);
    const fired = await withPending(app, now);

    const body = await logged(app, {
      entries: [
        {
          exerciseId: pushUps.id,
          amount: 10,
          at: new Date(firstDue.getTime() - 1000).toISOString(),
        },
        { exerciseId: pullUps.id, amount: 6, at: fired.fireTime },
        {
          exerciseId: pushUps.id,
          amount: 12,
          at: minutesAfter(firstDue, 5).toISOString(),
        },
      ],
    });

    expect(body.reminder?.id).toBe(fired.id);
    expect(body.reminder?.status).toBe('done');
    expect(body.entries.map(({ reminderId }) => reminderId)).toEqual([
      undefined,
      fired.id,
      fired.id,
    ]);
    expect((await app.stored()).entries).toEqual(body.entries);
    expect(await nextDue(app)).toBe(minutesAfter(now, 60).getTime());
  });
});

describe('with a reminderId (AC 16, FR-28, A22)', () => {
  test('resolves the open reminder as done, with its id on every entry', async () => {
    const app = await open();
    const now = minutesAfter(firstDue, 10);
    const fired = await withPending(app, now);

    const body = await logged(app, {
      entries: [
        { exerciseId: pullUps.id, amount: 6 },
        { exerciseId: pushUps.id, amount: 10 },
      ],
      reminderId: fired.id,
    });

    expect(body.reminder?.id).toBe(fired.id);
    expect(body.reminder?.status).toBe('done');
    expect(body.entries.map(({ reminderId }) => reminderId)).toEqual([
      fired.id,
      fired.id,
    ]);
    expect(await nextDue(app)).toBe(minutesAfter(now, 60).getTime());
  });

  test('resolves a missed reminder, keeps missedAt and leaves the open one alone', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });
    const current = await withPending(app, minutesAfter(firstDue, 10));

    const body = await logged(app, {
      entries: [{ exerciseId: pullUps.id, amount: 6 }],
      reminderId: missed.id,
    });

    expect(body.reminder?.id).toBe(missed.id);
    expect(body.reminder?.status).toBe('done');
    expect(body.reminder?.missedAt).toBe(missed.missedAt);
    expect(body.entries[0]?.reminderId).toBe(missed.id);
    const state = await app.state();
    expect(state.openReminder).toEqual(current);
    expect(state.nextDueAt).toBeNull();
  });

  test('resolving a missed reminder with no reminder open moves the interval start (FR-6)', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });
    const now = minutesAfter(sessionStart, 30);
    app.clock.set(now);

    await logged(app, {
      entries: [{ exerciseId: pullUps.id, amount: 6 }],
      reminderId: missed.id,
    });

    expect(await nextDue(app)).toBe(minutesAfter(now, 60).getTime());
  });

  test('an entry before the reminder’s fire time answers 400 invalid_request and nothing changes', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 10));
    const before = await app.storedText();

    await expectError(
      await logEntries(app, {
        entries: [
          { exerciseId: pullUps.id, amount: 6 },
          {
            exerciseId: pushUps.id,
            amount: 10,
            at: new Date(firstDue.getTime() - 1000).toISOString(),
          },
        ],
        reminderId: fired.id,
      }),
      400,
      'invalid_request',
    );
    expect(await app.storedText()).toBe(before);
    expect((await app.state()).openReminder).toEqual(fired);
  });

  test('an entry before a missed reminder’s fire time answers 400 invalid_request', async () => {
    const missed = missedReminder();
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [missed] }),
    });

    await expectError(
      await logEntries(app, {
        entries: [
          {
            exerciseId: pullUps.id,
            amount: 6,
            at: '2026-11-18T14:59:00.000Z',
          },
        ],
        reminderId: missed.id,
      }),
      400,
      'invalid_request',
    );
  });

  test('an unknown reminder answers 404 not_found and logs nothing', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(
      await logEntries(app, {
        entries: [{ exerciseId: pullUps.id, amount: 6 }],
        reminderId: '1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b',
      }),
      404,
      'not_found',
    );
    expect(await app.storedText()).toBe(before);
  });

  test.each(['done', 'skipped'] as const)(
    'a %s reminder answers 409 reminder_not_open and logs nothing',
    async (status) => {
      const closed = missedReminder({
        status,
        resolvedAt: '2026-11-18T15:30:00.000Z',
      });
      const app = await open({
        data: dataFile({ exercises: [pushUps, pullUps], reminders: [closed] }),
      });
      const before = await app.storedText();

      await expectError(
        await logEntries(app, {
          entries: [{ exerciseId: pullUps.id, amount: 6 }],
          reminderId: closed.id,
        }),
        409,
        'reminder_not_open',
      );
      expect(await app.storedText()).toBe(before);
    },
  );
});

// AC 21: a request with several problems is answered for the first in the
// order path id, body schema, reminder exists, reminder state, unknown
// exercise, archived exercise, then the `at` checks.
describe('a request with several problems (AC 21, check order)', () => {
  const unknownReminderId = '6f1c2b8e-3d4a-4e5f-8a9b-0c1d2e3f4a5b';
  const closed = missedReminder({
    status: 'done',
    resolvedAt: '2026-11-18T15:30:00.000Z',
  });
  const missed = missedReminder();
  const beforeMissedFire = '2026-11-18T14:59:00.000Z';
  const future = minutesAfter(sessionStart, 1).toISOString();

  test.each([
    [
      'a bad body before an unknown reminder',
      {
        entries: [{ exerciseId: pushUps.id, amount: 0 }],
        reminderId: unknownReminderId,
      },
      400,
      'invalid_request',
    ],
    [
      'a bad body before an unknown exercise',
      {
        entries: [
          { exerciseId: unknownExerciseId, amount: 6 },
          { exerciseId: pushUps.id, amount: 0 },
        ],
      },
      400,
      'invalid_request',
    ],
    [
      'an unknown reminder before an unknown exercise',
      {
        entries: [{ exerciseId: unknownExerciseId, amount: 6 }],
        reminderId: unknownReminderId,
      },
      404,
      'not_found',
    ],
    [
      'an unknown reminder before an archived exercise',
      {
        entries: [{ exerciseId: archived.id, amount: 6 }],
        reminderId: unknownReminderId,
      },
      404,
      'not_found',
    ],
    [
      'a closed reminder before an unknown exercise',
      {
        entries: [{ exerciseId: unknownExerciseId, amount: 6 }],
        reminderId: closed.id,
      },
      409,
      'reminder_not_open',
    ],
    [
      'a closed reminder before an archived exercise',
      {
        entries: [{ exerciseId: archived.id, amount: 6 }],
        reminderId: closed.id,
      },
      409,
      'reminder_not_open',
    ],
    [
      'a closed reminder before an at before its fire time',
      {
        entries: [{ exerciseId: pullUps.id, amount: 6, at: beforeMissedFire }],
        reminderId: closed.id,
      },
      409,
      'reminder_not_open',
    ],
    [
      'an unknown exercise before an archived one',
      {
        entries: [
          { exerciseId: archived.id, amount: 6 },
          { exerciseId: unknownExerciseId, amount: 6 },
        ],
      },
      400,
      'unknown_exercise',
    ],
    [
      'an unknown exercise before an at in the future',
      {
        entries: [
          { exerciseId: pushUps.id, amount: 6, at: future },
          { exerciseId: unknownExerciseId, amount: 6 },
        ],
      },
      400,
      'unknown_exercise',
    ],
    [
      'an unknown exercise before an at before the reminder’s fire time',
      {
        entries: [
          { exerciseId: pushUps.id, amount: 6, at: beforeMissedFire },
          { exerciseId: unknownExerciseId, amount: 6 },
        ],
        reminderId: missed.id,
      },
      400,
      'unknown_exercise',
    ],
    [
      'an archived exercise before an at in the future',
      {
        entries: [
          { exerciseId: pushUps.id, amount: 6, at: future },
          { exerciseId: archived.id, amount: 6 },
        ],
      },
      409,
      'exercise_archived',
    ],
    [
      'an archived exercise before an at before the reminder’s fire time',
      {
        entries: [
          { exerciseId: pushUps.id, amount: 6, at: beforeMissedFire },
          { exerciseId: archived.id, amount: 6 },
        ],
        reminderId: missed.id,
      },
      409,
      'exercise_archived',
    ],
  ] as const)(
    '%s answers %i %s and changes nothing',
    async (_name, body, status, code) => {
      const app = await open({
        data: dataFile({
          exercises: [pushUps, pullUps, archived, disabled],
          reminders: [closed, missed],
        }),
      });
      const before = await app.storedText();

      await expectError(await logEntries(app, body), status, code);

      expect(await app.storedText()).toBe(before);
    },
  );
});

describe('a route write that fails (AC 21, SPEC §3.5)', () => {
  test.skipIf(process.getuid?.() === 0)(
    'answers 500 storage_error with no path, logs nothing and leaves the schedule',
    async () => {
      const app = await open();
      app.clock.set(minutesAfter(sessionStart, 30));
      const before = await app.storedText();
      await app.makeReadOnly();

      const message = await expectError(
        await logEntries(app, {
          entries: [{ exerciseId: pushUps.id, amount: 20 }],
        }),
        500,
        'storage_error',
      );

      expect(message).not.toContain(app.dataDir);
      expect(await app.storedText()).toBe(before);
      const state = await app.state();
      expect(instant(state.nextDueAt ?? undefined)).toBe(firstDue.getTime());
      expect(state.warnings.map(({ code }) => code)).toEqual([
        'storage_write_failed',
      ]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'leaves an open reminder open when the resolving write fails',
    async () => {
      const app = await open();
      const fired = await withPending(app, minutesAfter(firstDue, 10));
      await app.makeReadOnly();

      await expectError(
        await logEntries(app, {
          entries: [{ exerciseId: pushUps.id, amount: 20 }],
        }),
        500,
        'storage_error',
      );

      expect((await app.state()).openReminder).toEqual(fired);
    },
  );
});

describe('GET /api/entries (AC 19, SPEC §3.4, §7)', () => {
  const lateOn18 = entry(pushUps.id, { at: localTime(2026, 11, 18, 23, 59) });
  const startOf19 = entry(pullUps.id, { at: localTime(2026, 11, 19, 0, 0) });
  const lateOn19 = entry(pushUps.id, { at: localTime(2026, 11, 19, 23, 59) });
  const startOf20 = entry(pullUps.id, { at: localTime(2026, 11, 20, 0, 0) });
  // Stored out of order, so the answer's order comes from `at`.
  const entries = [startOf19, startOf20, lateOn18, lateOn19];

  async function list(app: TestApp, query: string) {
    const response = await app.send(`/api/entries${query}`);
    expect(response.status).toBe(200);
    return EntriesResponseSchema.parse(await response.json());
  }

  function openWithEntries(): Promise<TestApp> {
    return open({ data: dataFile({ exercises: [pushUps, pullUps], entries }) });
  }

  test('answers every entry newest first, with total', async () => {
    const app = await openWithEntries();

    const body = await list(app, '');

    expect(body.entries.map(({ id }) => id)).toEqual([
      startOf20.id,
      lateOn19.id,
      startOf19.id,
      lateOn18.id,
    ]);
    expect(body.total).toBe(4);
  });

  test('answers entries as stored', async () => {
    const app = await openWithEntries();

    const body = await list(app, '');

    expect(body.entries).toContainEqual(lateOn18);
  });

  test('from and to select by the local day of at, both inclusive', async () => {
    const app = await openWithEntries();

    const body = await list(app, '?from=2026-11-19&to=2026-11-19');

    expect(body.entries.map(({ id }) => id)).toEqual([
      lateOn19.id,
      startOf19.id,
    ]);
    expect(body.total).toBe(2);
  });

  test('from alone selects that day and later', async () => {
    const app = await openWithEntries();

    expect((await list(app, '?from=2026-11-20')).entries).toEqual([startOf20]);
  });

  test('to alone selects that day and earlier', async () => {
    const app = await openWithEntries();

    expect((await list(app, '?to=2026-11-18')).entries).toEqual([lateOn18]);
  });

  test('exerciseId selects that exercise’s entries', async () => {
    const app = await openWithEntries();

    const body = await list(app, `?exerciseId=${pullUps.id}`);

    expect(body.entries.map(({ id }) => id)).toEqual([
      startOf20.id,
      startOf19.id,
    ]);
    expect(body.total).toBe(2);
  });

  test('an exerciseId that names no exercise answers an empty list', async () => {
    const app = await openWithEntries();

    const body = await list(app, `?exerciseId=${unknownExerciseId}`);

    expect(body).toEqual({ entries: [], total: 0 });
  });

  test('filters combine', async () => {
    const app = await openWithEntries();

    const body = await list(
      app,
      `?exerciseId=${pushUps.id}&from=2026-11-19&to=2026-11-20`,
    );

    expect(body.entries.map(({ id }) => id)).toEqual([lateOn19.id]);
  });

  test('limit and offset page the list; total counts every match', async () => {
    const app = await openWithEntries();

    const body = await list(app, '?limit=2&offset=1');

    expect(body.entries.map(({ id }) => id)).toEqual([
      lateOn19.id,
      startOf19.id,
    ]);
    expect(body.total).toBe(4);
  });

  test('limit defaults to 100', async () => {
    const many = Array.from({ length: 101 }, (_, index) =>
      entry(pushUps.id, {
        at: new Date(
          Date.parse('2026-11-01T00:00:00.000Z') + index * 60 * 1000,
        ).toISOString(),
      }),
    );
    const app = await open({
      data: dataFile({ exercises: [pushUps], entries: many }),
    });

    const body = await list(app, '');

    expect(body.entries).toHaveLength(100);
    expect(body.total).toBe(101);
  });

  test('an empty history answers an empty list', async () => {
    const app = await open();

    expect(await list(app, '')).toEqual({ entries: [], total: 0 });
  });

  test('includes entries of archived exercises', async () => {
    const archivedEntry = entry(archived.id, {
      at: '2026-11-18T10:00:00.000Z',
    });
    const app = await open({
      data: dataFile({ exercises: [archived], entries: [archivedEntry] }),
    });

    expect((await list(app, '')).entries).toEqual([archivedEntry]);
  });

  test.each([
    ['limit 0', '?limit=0'],
    ['limit 501', '?limit=501'],
    ['a limit that is not a number', '?limit=1e2'],
    ['an empty limit', '?limit='],
    ['offset 50 001', '?offset=50001'],
    ['a negative offset', '?offset=-1'],
    ['a from that is not a date', '?from=2026-02-30'],
    ['a to that is not a date', '?to=19.11.2026'],
    ['from later than to', '?from=2026-11-20&to=2026-11-19'],
    ['a malformed exerciseId', '?exerciseId=push-ups'],
    ['an unknown parameter', '?page=2'],
    ['status, which entries do not take', '?status=done'],
  ])('%s answers 400 invalid_request', async (_name, query) => {
    const app = await openWithEntries();

    await expectError(
      await app.send(`/api/entries${query}`),
      400,
      'invalid_request',
    );
  });

  test('a bad parameter is named, never quoted', async () => {
    const app = await openWithEntries();

    const message = await expectError(
      await app.send('/api/entries?limit=secret999'),
      400,
      'invalid_request',
    );

    expect(message).toContain('limit');
    expect(message).not.toContain('secret999');
  });
});
