import { afterEach, describe, expect, test } from 'vitest';

import {
  EntriesResponseSchema,
  ExercisesResponseSchema,
  PatchEntryResponseSchema,
  PostEntriesResponseSchema,
  ReminderSchema,
} from '../../src/api/contract.js';
import type { LogEntry, Reminder } from '../../src/domain/types.js';
import {
  expectError,
  instant,
  minutesAfter,
  openTestApp,
  sessionStart,
  type TestApp,
} from '../helpers/app.js';
import { dataFile, entry, exercise, reminder } from '../helpers/data-file.js';
import { changedKinds, connectTab, type EventStream } from '../helpers/sse.js';

// GH-7 ACs 1–4: PATCH and DELETE /api/entries/:id (SPEC §7 Entries and
// Events, FR-21, A52, A53).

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
const unknownEntryId = '6f1c2b8e-3d4a-4e5f-8a9b-0c1d2e3f4a5b';

const firstDue = minutesAfter(sessionStart, 60);

// Logged before the session started, so it does not set the interval start.
const morningPushUps = entry(pushUps.id, {
  amount: 15,
  sets: 3,
  note: 'slow',
  at: '2026-11-19T07:30:00.000Z',
});
const morningPullUps = entry(pullUps.id, {
  amount: 5,
  at: '2026-11-19T07:40:00.000Z',
});
const oldDips = entry(archived.id, {
  amount: 8,
  at: '2026-11-18T17:00:00.000Z',
});

let harness: TestApp | undefined;
const streams: EventStream[] = [];

afterEach(async () => {
  for (const stream of streams.splice(0)) await stream.close();
  await harness?.makeWritable();
  await harness?.close();
  harness = undefined;
});

async function open(
  entries: LogEntry[] = [morningPushUps, morningPullUps, oldDips],
  reminders: Reminder[] = [],
): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({
      exercises: [pushUps, pullUps, archived, disabled],
      entries,
      reminders,
    }),
  });
  return harness;
}

async function tab(app: TestApp): Promise<EventStream> {
  const stream = await connectTab(app);
  streams.push(stream);
  return stream;
}

function patchEntry(app: TestApp, id: string, body: unknown) {
  return app.send(`/api/entries/${id}`, { method: 'PATCH', body });
}

async function patched(app: TestApp, id: string, body: unknown) {
  const response = await patchEntry(app, id, body);
  expect(response.status).toBe(200);
  return PatchEntryResponseSchema.parse(await response.json());
}

function deleteEntry(app: TestApp, id: string, body: unknown = {}) {
  return app.send(`/api/entries/${id}`, { method: 'DELETE', body });
}

async function storedEntry(
  app: TestApp,
  id: string,
): Promise<LogEntry | undefined> {
  return (await app.stored()).entries.find((stored) => stored.id === id);
}

async function nextDue(app: TestApp): Promise<number | undefined> {
  return instant((await app.state()).nextDueAt ?? undefined);
}

async function hasEntries(app: TestApp): Promise<Record<string, boolean>> {
  const response = await app.send('/api/exercises');
  expect(response.status).toBe(200);
  const { exercises } = ExercisesResponseSchema.parse(await response.json());
  return Object.fromEntries(
    exercises.map((listed) => [listed.id, listed.hasEntries]),
  );
}

// Fires the first reminder at its due time and leaves the clock at `now`.
async function withPending(app: TestApp, now: Date): Promise<Reminder> {
  app.clock.set(firstDue);
  await app.reminders.tick();
  app.clock.set(now);
  return ReminderSchema.parse((await app.state()).openReminder);
}

// A reminder that fired at 06:00 and that the morning push-ups resolved.
const resolvedReminder = reminder({
  scheduledFor: '2026-11-19T06:00:00.000Z',
  fireTime: '2026-11-19T06:00:00.000Z',
  firedAt: '2026-11-19T06:00:00.000Z',
  status: 'done',
  resolvedAt: '2026-11-19T07:30:00.000Z',
});
const resolvingPushUps = entry(pushUps.id, {
  amount: 15,
  at: '2026-11-19T07:30:00.000Z',
  reminderId: resolvedReminder.id,
});

function openWithResolvedReminder(): Promise<TestApp> {
  return open([resolvingPushUps, morningPullUps], [resolvedReminder]);
}

describe('PATCH /api/entries/:id (AC 1, FR-21)', () => {
  test('changes the amount, keeps every other field and answers the stored entry', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 20));

    const body = await patched(app, morningPushUps.id, { amount: 20 });

    expect(body).toEqual({ ...morningPushUps, amount: 20 });
    expect(await storedEntry(app, morningPushUps.id)).toEqual(body);
  });

  test('changes every field at once', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 20));

    const body = await patched(app, morningPushUps.id, {
      exerciseId: pullUps.id,
      amount: 6,
      sets: 2,
      at: '2026-11-19T07:45:00.000Z',
      note: 'fast',
    });

    expect(body).toEqual({
      id: morningPushUps.id,
      exerciseId: pullUps.id,
      amount: 6,
      sets: 2,
      at: '2026-11-19T07:45:00.000Z',
      note: 'fast',
    });
    expect(await storedEntry(app, morningPushUps.id)).toEqual(body);
  });

  test('leaves the other entries as they were', async () => {
    const app = await open();

    await patched(app, morningPushUps.id, { amount: 20 });

    const { entries } = await app.stored();
    expect(entries).toContainEqual(morningPullUps);
    expect(entries).toContainEqual(oldDips);
    expect(entries).toHaveLength(3);
  });

  test('sets: null clears the sets', async () => {
    const app = await open();

    const body = await patched(app, morningPushUps.id, { sets: null });

    expect(body).not.toHaveProperty('sets');
    expect(await storedEntry(app, morningPushUps.id)).not.toHaveProperty(
      'sets',
    );
  });

  test('note: null clears the note', async () => {
    const app = await open();

    const body = await patched(app, morningPushUps.id, { note: null });

    expect(body).not.toHaveProperty('note');
    expect(await storedEntry(app, morningPushUps.id)).not.toHaveProperty(
      'note',
    );
  });

  test('an empty note is stored as an empty note', async () => {
    const app = await open();

    const body = await patched(app, morningPullUps.id, { note: '' });

    expect(body.note).toBe('');
    expect((await storedEntry(app, morningPullUps.id))?.note).toBe('');
  });

  test('moves an entry to a disabled exercise (A2)', async () => {
    const app = await open();

    const body = await patched(app, morningPushUps.id, {
      exerciseId: disabled.id,
    });

    expect(body.exerciseId).toBe(disabled.id);
  });

  test('moves an entry to another day in the past', async () => {
    const app = await open();

    const body = await patched(app, morningPushUps.id, {
      at: '2026-11-17T18:00:00.000Z',
    });

    expect(instant(body.at)).toBe(Date.parse('2026-11-17T18:00:00.000Z'));
  });

  // SR-5: a timestamp from a client is stored the way toISOString() writes it.
  test.each([
    [
      'a very long fraction',
      `2026-11-19T07:45:00.123${'4'.repeat(30_000)}Z`,
      '2026-11-19T07:45:00.123Z',
    ],
    ['no fraction', '2026-11-19T07:45:00Z', '2026-11-19T07:45:00.000Z'],
  ])('an at with %s is stored in normal form', async (_name, at, normal) => {
    const app = await open();

    await patched(app, morningPushUps.id, { at });

    expect((await storedEntry(app, morningPushUps.id))?.at).toBe(normal);
  });

  test('accepts an at equal to now', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 20);
    app.clock.set(now);

    const body = await patched(app, morningPushUps.id, {
      at: now.toISOString(),
    });

    expect(instant(body.at)).toBe(now.getTime());
  });

  test('an at in the future answers 400 invalid_request and changes nothing', async () => {
    const app = await open();
    const now = minutesAfter(sessionStart, 20);
    app.clock.set(now);
    const before = await app.storedText();

    await expectError(
      await patchEntry(app, morningPushUps.id, {
        amount: 20,
        at: new Date(now.getTime() + 1000).toISOString(),
      }),
      400,
      'invalid_request',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('an exerciseId that names no exercise answers 400 unknown_exercise and changes nothing', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(
      await patchEntry(app, morningPushUps.id, {
        exerciseId: unknownExerciseId,
        amount: 20,
      }),
      400,
      'unknown_exercise',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('a move to an archived exercise answers 409 exercise_archived and changes nothing', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(
      await patchEntry(app, morningPushUps.id, {
        exerciseId: archived.id,
        amount: 20,
      }),
      409,
      'exercise_archived',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('an entry of an archived exercise can be edited and stays on it', async () => {
    const app = await open();

    const body = await patched(app, oldDips.id, { amount: 10, note: 'ok' });

    expect(body).toEqual({ ...oldDips, amount: 10, note: 'ok' });
  });

  test('an entry of an archived exercise can name that exercise again', async () => {
    const app = await open();

    const body = await patched(app, oldDips.id, {
      exerciseId: archived.id,
      amount: 10,
    });

    expect(body).toEqual({ ...oldDips, amount: 10 });
  });

  test('an entry of an archived exercise can move to an active one', async () => {
    const app = await open();

    const body = await patched(app, oldDips.id, { exerciseId: pushUps.id });

    expect(body.exerciseId).toBe(pushUps.id);
  });

  test('a malformed id answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(
      await patchEntry(app, 'not-a-uuid', { amount: 20 }),
      400,
      'invalid_request',
    );
  });

  test('a well-formed unknown id answers 404 not_found', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(
      await patchEntry(app, unknownEntryId, { amount: 20 }),
      404,
      'not_found',
    );
    expect(await app.storedText()).toBe(before);
  });
});

describe('PATCH /api/entries/:id on a reminder-linked entry (AC 1, A52)', () => {
  test('keeps the reminderId and leaves the reminder done', async () => {
    const app = await openWithResolvedReminder();

    const body = await patched(app, resolvingPushUps.id, { amount: 20 });

    expect(body.reminderId).toBe(resolvedReminder.id);
    expect((await app.stored()).reminders).toEqual([resolvedReminder]);
  });

  test('may move the entry before the reminder’s fire time', async () => {
    const app = await openWithResolvedReminder();

    const body = await patched(app, resolvingPushUps.id, {
      at: '2026-11-19T05:00:00.000Z',
    });

    expect(instant(body.at)).toBe(Date.parse('2026-11-19T05:00:00.000Z'));
    expect(body.reminderId).toBe(resolvedReminder.id);
    expect((await app.stored()).reminders).toEqual([resolvedReminder]);
  });
});

describe('PATCH /api/entries/:id bodies (AC 1, SPEC §3.3, A32)', () => {
  test.each([
    ['an empty body', {}, ''],
    ['an amount of 0', { amount: 0 }, 'amount'],
    ['an amount of 10 001', { amount: 10_001 }, 'amount'],
    ['a fractional amount', { amount: 1.5 }, 'amount'],
    ['an amount of null', { amount: null }, 'amount'],
    ['sets of 0', { sets: 0 }, 'sets'],
    ['sets of 101', { sets: 101 }, 'sets'],
    ['a note of 501 chars', { note: 'x'.repeat(501) }, 'note'],
    ['a note with a newline', { note: 'a\nb' }, 'note'],
    ['a note with a control character', { note: 'a\u0007b' }, 'note'],
    ['an at without Z', { at: '2026-11-19T07:00:00' }, 'at'],
    ['an at before 2000', { at: '1999-12-31T23:59:59.000Z' }, 'at'],
    ['an at of null', { at: null }, 'at'],
    ['a malformed exerciseId', { exerciseId: 'push-ups' }, 'exerciseId'],
    ['an exerciseId of null', { exerciseId: null }, 'exerciseId'],
    ['a reminderId', { reminderId: unknownExerciseId }, 'reminderId'],
    ['an id', { id: unknownEntryId }, 'id'],
    ['an unknown field', { amount: 20, reps: 5 }, 'reps'],
  ])(
    '%s answers 400 invalid_request naming the field and changes nothing',
    async (_name, body, field) => {
      const app = await open();
      const before = await app.storedText();

      const message = await expectError(
        await patchEntry(app, morningPushUps.id, body),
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
      await patchEntry(app, morningPushUps.id, {
        note: 'my-private-note\u0007',
      }),
      400,
      'invalid_request',
    );

    expect(message).not.toContain('my-private-note');
  });

  test('a body that is not JSON answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(
      await patchEntry(app, morningPushUps.id, '{"amount": '),
      400,
      'invalid_request',
    );
  });

  test('a JSON array instead of an object answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(
      await patchEntry(app, morningPushUps.id, []),
      400,
      'invalid_request',
    );
  });
});

describe('a PATCH that changes nothing (AC 4, as in GH-6)', () => {
  test.each([
    ['the same amount', { amount: 15 }],
    ['the same exercise', { exerciseId: pushUps.id }],
    ['the same at in another form', { at: '2026-11-19T07:30:00Z' }],
    ['the same sets and note', { sets: 3, note: 'slow' }],
  ])('%s answers 200 with the entry as stored', async (_name, body) => {
    const app = await open();

    expect(await patched(app, morningPushUps.id, body)).toEqual(morningPushUps);
  });

  test.each([
    ['sets: null', { sets: null }],
    ['note: null', { note: null }],
  ])(
    '%s on an entry without it answers 200 with the entry as stored',
    async (_name, body) => {
      const app = await open();

      expect(await patched(app, morningPullUps.id, body)).toEqual(
        morningPullUps,
      );
    },
  );

  test('the current archived exercise answers 200 with the entry as stored', async () => {
    const app = await open();

    expect(await patched(app, oldDips.id, { exerciseId: archived.id })).toEqual(
      oldDips,
    );
  });

  // A write needs the data folder: with it read-only, a write would answer
  // 500 storage_error.
  test.skipIf(process.getuid?.() === 0)(
    'writes nothing: it answers 200 while the data folder is read-only',
    async () => {
      const app = await open();
      await app.makeReadOnly();

      const response = await patchEntry(app, morningPushUps.id, {
        amount: 15,
        note: 'slow',
      });

      expect(response.status).toBe(200);
      expect((await app.state()).warnings).toEqual([]);
    },
  );

  test('sends no event', async () => {
    const app = await open();
    const stream = await tab(app);

    await patched(app, morningPushUps.id, { amount: 15 });

    expect(await stream.eventsSoFar()).toEqual([]);
  });

  // The data file allows an `at` without milliseconds (§3.3, A33); the same
  // instant is no change, whatever form either side writes it in.
  test.each([
    ['the stored form', '2026-11-19T07:30:00Z'],
    ['normal form', '2026-11-19T07:30:00.000Z'],
  ])(
    'the same at in %s, on an entry stored without milliseconds, writes nothing and sends no event',
    async (_name, at) => {
      const storedWithoutFraction = entry(pushUps.id, {
        at: '2026-11-19T07:30:00Z',
      });
      const app = await open([storedWithoutFraction]);
      const stream = await tab(app);
      const before = await app.storedText();

      const body = await patched(app, storedWithoutFraction.id, { at });

      expect(instant(body.at)).toBe(Date.parse('2026-11-19T07:30:00.000Z'));
      expect(await app.storedText()).toBe(before);
      expect(await stream.eventsSoFar()).toEqual([]);
    },
  );
});

describe('DELETE /api/entries/:id (AC 2, FR-21)', () => {
  test('answers 204 with no body and removes only that entry', async () => {
    const app = await open();

    const response = await deleteEntry(app, morningPushUps.id);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    const { entries } = await app.stored();
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(expect.arrayContaining([morningPullUps, oldDips]));
  });

  test('the entry is gone from GET /api/entries', async () => {
    const app = await open();

    await deleteEntry(app, morningPushUps.id);

    const response = await app.send('/api/entries');
    const { entries, total } = EntriesResponseSchema.parse(
      await response.json(),
    );
    expect(entries.map(({ id }) => id)).not.toContain(morningPushUps.id);
    expect(total).toBe(2);
  });

  test('deletes an entry of an archived exercise', async () => {
    const app = await open();

    expect((await deleteEntry(app, oldDips.id)).status).toBe(204);
    expect(await storedEntry(app, oldDips.id)).toBeUndefined();
  });

  test('deleting an entry that resolved a reminder leaves the reminder done (A52)', async () => {
    const app = await openWithResolvedReminder();

    expect((await deleteEntry(app, resolvingPushUps.id)).status).toBe(204);

    const stored = await app.stored();
    expect(stored.reminders).toEqual([resolvedReminder]);
    expect(stored.entries).toEqual([morningPullUps]);
  });

  test('a second delete of the same entry answers 404 not_found', async () => {
    const app = await open();
    await deleteEntry(app, morningPushUps.id);

    await expectError(
      await deleteEntry(app, morningPushUps.id),
      404,
      'not_found',
    );
  });

  test('a well-formed unknown id answers 404 not_found and deletes nothing', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(await deleteEntry(app, unknownEntryId), 404, 'not_found');
    expect(await app.storedText()).toBe(before);
  });

  test('a malformed id answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(
      await deleteEntry(app, 'not-a-uuid'),
      400,
      'invalid_request',
    );
  });

  test('a body with a field answers 400 invalid_request naming it and deletes nothing', async () => {
    const app = await open();
    const before = await app.storedText();

    const message = await expectError(
      await deleteEntry(app, morningPushUps.id, { confirm: true }),
      400,
      'invalid_request',
    );

    expect(message).toContain('confirm');
    expect(await app.storedText()).toBe(before);
  });

  test('a body that is not JSON answers 400 invalid_request and deletes nothing', async () => {
    const app = await open();
    const before = await app.storedText();

    await expectError(
      await deleteEntry(app, morningPushUps.id, '{'),
      400,
      'invalid_request',
    );
    expect(await app.storedText()).toBe(before);
  });
});

// SPEC §7: a request with several problems is answered for the first in the
// order path id, body schema, entry exists (404), unknown exercise, archived
// exercise, then the `at` check.
describe('a request with several problems (AC 1, AC 2, check order)', () => {
  const future = minutesAfter(sessionStart, 1).toISOString();

  test.each([
    [
      'a malformed id before an archived exercise',
      400,
      'invalid_request',
      'not-a-uuid',
      { exerciseId: archived.id },
    ],
    [
      'a malformed id before an unknown exercise',
      400,
      'invalid_request',
      'not-a-uuid',
      { exerciseId: unknownExerciseId },
    ],
    [
      'a bad body before an unknown entry',
      400,
      'invalid_request',
      unknownEntryId,
      { amount: 0 },
    ],
    [
      'an empty body before an unknown entry',
      400,
      'invalid_request',
      unknownEntryId,
      {},
    ],
    [
      'an unknown entry before an unknown exercise',
      404,
      'not_found',
      unknownEntryId,
      { exerciseId: unknownExerciseId },
    ],
    [
      'an unknown entry before an archived exercise',
      404,
      'not_found',
      unknownEntryId,
      { exerciseId: archived.id },
    ],
    [
      'an unknown entry before an at in the future',
      404,
      'not_found',
      unknownEntryId,
      { at: future },
    ],
    [
      'an unknown exercise before an at in the future',
      400,
      'unknown_exercise',
      morningPushUps.id,
      { exerciseId: unknownExerciseId, at: future },
    ],
    [
      'an archived exercise before an at in the future',
      409,
      'exercise_archived',
      morningPushUps.id,
      { exerciseId: archived.id, at: future },
    ],
  ] as const)(
    'PATCH: %s answers %i %s and changes nothing',
    async (_name, status, code, id, body) => {
      const app = await open();
      const before = await app.storedText();

      await expectError(await patchEntry(app, id, body), status, code);

      expect(await app.storedText()).toBe(before);
    },
  );

  test('DELETE: a bad body before an unknown entry answers 400 invalid_request', async () => {
    const app = await open();

    await expectError(
      await deleteEntry(app, unknownEntryId, { confirm: true }),
      400,
      'invalid_request',
    );
  });
});

describe('neither route reschedules (AC 3, FR-21, SPEC §7)', () => {
  test('a PATCH moving an entry after the interval start leaves the next due time', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 30));

    await patched(app, morningPushUps.id, {
      at: minutesAfter(sessionStart, 20).toISOString(),
    });

    expect(await nextDue(app)).toBe(firstDue.getTime());
  });

  test('after such a PATCH the reminder still fires at the old due time', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 30));
    await patched(app, morningPushUps.id, {
      at: minutesAfter(sessionStart, 20).toISOString(),
    });

    app.clock.set(firstDue);
    await app.reminders.tick();

    expect((await app.state()).openReminder?.status).toBe('pending');
  });

  test('deleting the entry that set the interval start leaves the next due time', async () => {
    const app = await open([morningPullUps]);
    const loggedAt = minutesAfter(sessionStart, 30);
    app.clock.set(loggedAt);
    const response = await app.send('/api/entries', {
      method: 'POST',
      body: { entries: [{ exerciseId: pushUps.id, amount: 15 }] },
    });
    expect(response.status).toBe(201);
    const [logged] = PostEntriesResponseSchema.parse(
      await response.json(),
    ).entries;
    const dueAfterLog = minutesAfter(loggedAt, 60).getTime();
    expect(await nextDue(app)).toBe(dueAfterLog);
    app.clock.set(minutesAfter(loggedAt, 5));

    expect((await deleteEntry(app, logged?.id ?? unknownEntryId)).status).toBe(
      204,
    );

    expect(await nextDue(app)).toBe(dueAfterLog);
  });

  test('a PATCH moving an entry after an open reminder’s fire time leaves it open', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 10));

    const body = await patched(app, morningPushUps.id, {
      at: minutesAfter(firstDue, 5).toISOString(),
    });

    expect(body.reminderId).toBeUndefined();
    const state = await app.state();
    expect(state.openReminder).toEqual(fired);
    expect(state.nextDueAt).toBeNull();
  });

  test('a DELETE while a reminder is open leaves it open', async () => {
    const app = await open();
    const fired = await withPending(app, minutesAfter(firstDue, 10));

    expect((await deleteEntry(app, morningPushUps.id)).status).toBe(204);

    const state = await app.state();
    expect(state.openReminder).toEqual(fired);
    expect(state.nextDueAt).toBeNull();
  });

  test.each([
    [
      'a PATCH',
      (app: TestApp) => patchEntry(app, resolvingPushUps.id, { amount: 3 }),
    ],
    ['a DELETE', (app: TestApp) => deleteEntry(app, resolvingPushUps.id)],
  ])(
    '%s of a reminder-linked entry changes no reminder and leaves the next due time',
    async (_name, write) => {
      const app = await openWithResolvedReminder();
      app.clock.set(minutesAfter(sessionStart, 30));
      const reminders = (await app.stored()).reminders;

      expect((await write(app)).ok).toBe(true);

      expect((await app.stored()).reminders).toEqual(reminders);
      expect(await nextDue(app)).toBe(firstDue.getTime());
    },
  );
});

describe('events (AC 4, SPEC §7 Events, A53)', () => {
  test('a PATCH sends changed: entries', async () => {
    const app = await open();
    const stream = await tab(app);

    await patched(app, morningPushUps.id, { amount: 20 });

    expect(changedKinds(await stream.eventsSoFar())).toContain('entries');
  });

  test('a PATCH that changes no exercise’s hasEntries sends no changed: exercises', async () => {
    const extraPushUps = entry(pushUps.id, { at: '2026-11-19T07:50:00.000Z' });
    const app = await open([morningPushUps, extraPushUps, morningPullUps]);
    const stream = await tab(app);

    await patched(app, morningPushUps.id, { exerciseId: pullUps.id });

    const kinds = changedKinds(await stream.eventsSoFar());
    expect(kinds).toContain('entries');
    expect(kinds).not.toContain('exercises');
  });

  test('a PATCH moving an exercise’s last entry away sends changed: entries and exercises', async () => {
    const app = await open([morningPushUps, morningPullUps]);
    const stream = await tab(app);

    await patched(app, morningPushUps.id, { exerciseId: pullUps.id });

    expect(changedKinds(await stream.eventsSoFar())).toEqual(
      expect.arrayContaining(['entries', 'exercises']),
    );
    expect((await hasEntries(app))[pushUps.id]).toBe(false);
  });

  test('a PATCH moving an entry to an exercise without entries sends changed: entries and exercises', async () => {
    const extraPushUps = entry(pushUps.id, { at: '2026-11-19T07:50:00.000Z' });
    const app = await open([morningPushUps, extraPushUps]);
    const stream = await tab(app);

    await patched(app, morningPushUps.id, { exerciseId: pullUps.id });

    expect(changedKinds(await stream.eventsSoFar())).toEqual(
      expect.arrayContaining(['entries', 'exercises']),
    );
    expect((await hasEntries(app))[pullUps.id]).toBe(true);
  });

  test('a DELETE sends changed: entries', async () => {
    const extraPushUps = entry(pushUps.id, { at: '2026-11-19T07:50:00.000Z' });
    const app = await open([morningPushUps, extraPushUps]);
    const stream = await tab(app);

    await deleteEntry(app, morningPushUps.id);

    const kinds = changedKinds(await stream.eventsSoFar());
    expect(kinds).toContain('entries');
    expect(kinds).not.toContain('exercises');
  });

  test('deleting an exercise’s last entry sends changed: entries and exercises', async () => {
    const app = await open([morningPushUps, morningPullUps]);
    const stream = await tab(app);

    await deleteEntry(app, morningPushUps.id);

    expect(changedKinds(await stream.eventsSoFar())).toEqual(
      expect.arrayContaining(['entries', 'exercises']),
    );
    expect((await hasEntries(app))[pushUps.id]).toBe(false);
  });

  test.each([
    [
      'a refused PATCH',
      (app: TestApp) =>
        patchEntry(app, morningPushUps.id, { exerciseId: archived.id }),
      409,
    ],
    [
      'a PATCH of an unknown entry',
      (app: TestApp) => patchEntry(app, unknownEntryId, { amount: 20 }),
      404,
    ],
    [
      'a DELETE of an unknown entry',
      (app: TestApp) => deleteEntry(app, unknownEntryId),
      404,
    ],
  ])('%s sends no changed event', async (_name, write, status) => {
    const app = await open();
    const stream = await tab(app);

    expect((await write(app)).status).toBe(status);

    expect(changedKinds(await stream.eventsSoFar())).toEqual([]);
  });
});

describe('a route write that fails (AC 4, SPEC §3.5)', () => {
  test.skipIf(process.getuid?.() === 0)(
    'a PATCH answers 500 storage_error with no path, changes nothing and sends no changed event',
    async () => {
      const app = await open();
      const stream = await tab(app);
      const before = await app.storedText();
      await app.makeReadOnly();

      const message = await expectError(
        await patchEntry(app, morningPushUps.id, { amount: 20 }),
        500,
        'storage_error',
      );

      expect(message).not.toContain(app.dataDir);
      expect(await app.storedText()).toBe(before);
      const response = await app.send('/api/entries');
      expect(
        EntriesResponseSchema.parse(await response.json()).entries,
      ).toContainEqual(morningPushUps);
      expect(changedKinds(await stream.eventsSoFar())).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a DELETE answers 500 storage_error with no path, deletes nothing and sends no changed event',
    async () => {
      const app = await open();
      const stream = await tab(app);
      const before = await app.storedText();
      await app.makeReadOnly();

      const message = await expectError(
        await deleteEntry(app, morningPushUps.id),
        500,
        'storage_error',
      );

      expect(message).not.toContain(app.dataDir);
      expect(await app.storedText()).toBe(before);
      const response = await app.send('/api/entries');
      expect(EntriesResponseSchema.parse(await response.json()).total).toBe(3);
      expect(changedKinds(await stream.eventsSoFar())).toEqual([]);
    },
  );
});
