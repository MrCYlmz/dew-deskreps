import { afterEach, describe, expect, test } from 'vitest';

import { ReminderSchema } from '../../src/api/contract.js';
import { MAX_REMINDERS, type Reminder } from '../../src/domain/types.js';
import {
  instant,
  minutesAfter,
  openTestApp,
  sessionStart,
  testConfig,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import { dataFile, entry, exercise, reminder } from '../helpers/data-file.js';
import {
  changedKinds,
  connectTab,
  stateEvents,
  type EventStream,
  type SentEvent,
} from '../helpers/sse.js';

// ACs 3–7, 9 and 21 (scheduler writes): the reminder service, driven tick by
// tick with a fake clock and a temporary data folder.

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

async function tickAt(app: TestApp, time: Date): Promise<void> {
  app.clock.set(time);
  await app.reminders.tick();
}

async function openReminder(app: TestApp): Promise<Reminder> {
  const { openReminder: open } = await app.state();
  expect(open).not.toBeNull();
  return ReminderSchema.parse(open);
}

describe('first reminder (FR-1)', () => {
  test('is due intervalMinutes after the session start', async () => {
    const app = await open();

    expect(instant((await app.state()).nextDueAt ?? undefined)).toBe(
      firstDue.getTime(),
    );
  });

  test('a tick before the due time creates no reminder', async () => {
    const app = await open();

    await tickAt(app, new Date(firstDue.getTime() - 15_000));

    expect((await app.stored()).reminders).toEqual([]);
    expect((await app.state()).openReminder).toBeNull();
  });

  test('follows intervalMinutes from the config', async () => {
    const app = await open({ config: { ...testConfig, intervalMinutes: 25 } });

    await tickAt(app, minutesAfter(sessionStart, 24));
    expect((await app.stored()).reminders).toEqual([]);

    await tickAt(app, minutesAfter(sessionStart, 25));
    expect((await app.stored()).reminders).toHaveLength(1);
  });
});

describe('a reminder comes due (AC 4, FR-28)', () => {
  test('is created pending and stored with the fields of a first fire', async () => {
    const app = await open();

    await tickAt(app, firstDue);

    const [stored] = (await app.stored()).reminders;
    expect(stored).toBeDefined();
    expect(stored?.status).toBe('pending');
    expect(instant(stored?.scheduledFor)).toBe(firstDue.getTime());
    expect(instant(stored?.fireTime)).toBe(firstDue.getTime());
    expect(instant(stored?.firedAt)).toBe(firstDue.getTime());
    expect(stored?.snoozeCount).toBe(0);
    expect(stored?.nagCount).toBe(0);
  });

  test('carries the placeholder suggestion', async () => {
    const app = await open();

    await tickAt(app, firstDue);

    const [stored] = (await app.stored()).reminders;
    expect(stored?.suggestion).toEqual({
      exerciseId: pushUps.id,
      amount: 15,
      reason: 'Push-ups: starting amount → try 15.',
    });
  });

  test('found late by a tick keeps the due time as scheduledFor and fires now', async () => {
    const app = await open();
    const late = new Date(firstDue.getTime() + 10_000);

    await tickAt(app, late);

    const [stored] = (await app.stored()).reminders;
    expect(instant(stored?.scheduledFor)).toBe(firstDue.getTime());
    expect(instant(stored?.fireTime)).toBe(late.getTime());
    expect(instant(stored?.firedAt)).toBe(late.getTime());
  });

  test('is the open reminder in the state, with no next due time', async () => {
    const app = await open();

    await tickAt(app, firstDue);

    const state = await app.state();
    const [stored] = (await app.stored()).reminders;
    expect(state.openReminder).toEqual(stored);
    expect(state.nextDueAt).toBeNull();
  });

  test('while it is open, later ticks create no next reminder', async () => {
    const app = await open();
    await tickAt(app, firstDue);

    await tickAt(app, minutesAfter(firstDue, 60));
    await tickAt(app, minutesAfter(firstDue, 180));

    expect((await app.stored()).reminders).toHaveLength(1);
    expect((await app.state()).nextDueAt).toBeNull();
  });

  test('a missed reminder in the data file does not count as open', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps],
        reminders: [
          reminder({
            scheduledFor: '2026-11-18T15:00:00.000Z',
            fireTime: '2026-11-18T15:00:00.000Z',
            status: 'missed',
            missedAt: '2026-11-18T15:20:00.000Z',
          }),
        ],
      }),
    });

    await tickAt(app, firstDue);

    expect((await app.stored()).reminders).toHaveLength(2);
    expect((await app.state()).openReminder?.status).toBe('pending');
  });
});

describe('closing a reminder sets the interval start (AC 5, FR-2)', () => {
  test.each([
    ['done', {}],
    ['skip', {}],
  ])(
    'after %s, the next reminder is due intervalMinutes after the resolution time',
    async (action, body) => {
      const app = await open();
      await tickAt(app, firstDue);
      const fired = await openReminder(app);
      const resolvedAt = minutesAfter(firstDue, 20);
      app.clock.set(resolvedAt);

      const response = await app.send(`/api/reminders/${fired.id}/${action}`, {
        method: 'POST',
        body,
      });
      expect(response.status).toBe(200);

      const nextDue = minutesAfter(resolvedAt, 60);
      expect(instant((await app.state()).nextDueAt ?? undefined)).toBe(
        nextDue.getTime(),
      );
      await tickAt(app, new Date(nextDue.getTime() - 15_000));
      expect((await app.stored()).reminders).toHaveLength(1);
      await tickAt(app, nextDue);
      const reminders = (await app.stored()).reminders;
      expect(reminders).toHaveLength(2);
      const next = reminders.find(({ id }) => id !== fired.id);
      expect(instant(next?.scheduledFor)).toBe(nextDue.getTime());
    },
  );
});

describe('reminders at their limit (AC 6, A25, A49)', () => {
  function closedReminders(): Reminder[] {
    return Array.from({ length: MAX_REMINDERS }, (_, index) =>
      reminder({
        scheduledFor: new Date(
          Date.parse('2020-01-01T00:00:00.000Z') + index * 60 * 60 * 1000,
        ).toISOString(),
        fireTime: '2020-01-01T00:00:00.000Z',
        status: 'skipped',
        resolvedAt: '2020-01-01T00:00:00.000Z',
      }),
    );
  }

  test('a reminder that comes due is not created, data_limit_reached shows and nextDueAt is null', async () => {
    const app = await open({
      data: dataFile({ exercises: [pushUps], reminders: closedReminders() }),
    });

    await tickAt(app, firstDue);

    expect((await app.stored()).reminders).toHaveLength(MAX_REMINDERS);
    const state = await app.state();
    expect(state.openReminder).toBeNull();
    expect(state.nextDueAt).toBeNull();
    expect(state.warnings.map(({ code }) => code)).toEqual([
      'data_limit_reached',
    ]);
  }, 30_000);
});

describe('values a reminder fired with (AC 7, FR-28)', () => {
  test('a snoozeMinutes change while it is open does not change its snooze', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    app.setConfig({ ...testConfig, snoozeMinutes: 30 });
    app.clock.set(minutesAfter(firstDue, 5));

    const response = await app.send(`/api/reminders/${fired.id}/snooze`, {
      method: 'POST',
      body: {},
    });

    expect(response.status).toBe(200);
    const snoozed = await openReminder(app);
    expect(instant(snoozed.snoozedUntil)).toBe(
      minutesAfter(firstDue, 15).getTime(),
    );
  });

  test('keeps them across a re-fire until it closes', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    app.clock.set(minutesAfter(firstDue, 5));
    await app.send(`/api/reminders/${fired.id}/snooze`, {
      method: 'POST',
      body: {},
    });
    app.setConfig({ ...testConfig, snoozeMinutes: 30 });
    await tickAt(app, minutesAfter(firstDue, 15));
    app.clock.set(minutesAfter(firstDue, 16));

    await app.send(`/api/reminders/${fired.id}/snooze`, {
      method: 'POST',
      body: {},
    });

    const snoozed = await openReminder(app);
    expect(instant(snoozed.snoozedUntil)).toBe(
      minutesAfter(firstDue, 26).getTime(),
    );
  });

  test('the next reminder fires with the changed value', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    app.setConfig({ ...testConfig, snoozeMinutes: 30 });
    app.clock.set(minutesAfter(firstDue, 1));
    await app.send(`/api/reminders/${fired.id}/skip`, {
      method: 'POST',
      body: {},
    });
    const nextDue = minutesAfter(firstDue, 61);
    await tickAt(app, nextDue);
    const next = await openReminder(app);
    app.clock.set(minutesAfter(nextDue, 2));

    await app.send(`/api/reminders/${next.id}/snooze`, {
      method: 'POST',
      body: {},
    });

    const snoozed = await openReminder(app);
    expect(instant(snoozed.snoozedUntil)).toBe(
      minutesAfter(nextDue, 32).getTime(),
    );
  });
});

describe('a snoozed reminder re-fires (AC 9, FR-10, FR-28)', () => {
  async function snoozedAt(app: TestApp, time: Date): Promise<Reminder> {
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    app.clock.set(time);
    const response = await app.send(`/api/reminders/${fired.id}/snooze`, {
      method: 'POST',
      body: {},
    });
    expect(response.status).toBe(200);
    return fired;
  }

  test('stays snoozed before snoozedUntil', async () => {
    const app = await open();
    await snoozedAt(app, minutesAfter(firstDue, 5));

    await tickAt(app, new Date(minutesAfter(firstDue, 15).getTime() - 1));

    expect((await openReminder(app)).status).toBe('snoozed');
  });

  test('when snoozedUntil is reached it is pending again, fired now, with nagCount 0', async () => {
    const app = await open();
    await snoozedAt(app, minutesAfter(firstDue, 5));
    const refire = minutesAfter(firstDue, 15);

    await tickAt(app, refire);

    const [stored] = (await app.stored()).reminders;
    expect(stored?.status).toBe('pending');
    expect(instant(stored?.firedAt)).toBe(refire.getTime());
    expect(stored?.nagCount).toBe(0);
  });

  test('a re-fire keeps scheduledFor, fireTime, the suggestion and the snooze count', async () => {
    const app = await open();
    const fired = await snoozedAt(app, minutesAfter(firstDue, 5));

    await tickAt(app, minutesAfter(firstDue, 15));

    const [stored] = (await app.stored()).reminders;
    expect(stored?.id).toBe(fired.id);
    expect(stored?.scheduledFor).toBe(fired.scheduledFor);
    expect(stored?.fireTime).toBe(fired.fireTime);
    expect(stored?.suggestion).toEqual(fired.suggestion);
    expect(stored?.snoozeCount).toBe(1);
  });

  test('a re-fire clears snoozedUntil', async () => {
    const app = await open();
    await snoozedAt(app, minutesAfter(firstDue, 5));

    await tickAt(app, minutesAfter(firstDue, 15));

    const [stored] = (await app.stored()).reminders;
    expect(stored).toBeDefined();
    expect(stored?.snoozedUntil).toBeUndefined();
    expect((await openReminder(app)).snoozedUntil).toBeUndefined();
  });

  test('a re-fire creates no second reminder', async () => {
    const app = await open();
    await snoozedAt(app, minutesAfter(firstDue, 5));

    await tickAt(app, minutesAfter(firstDue, 15));
    await tickAt(app, minutesAfter(firstDue, 120));

    expect((await app.stored()).reminders).toHaveLength(1);
  });
});

describe('a scheduler write that fails (AC 21, SPEC §3.5)', () => {
  test.skipIf(process.getuid?.() === 0)(
    'the new reminder stays in memory with storage_write_failed, and the tick does not throw',
    async () => {
      const app = await open();
      await app.makeReadOnly();

      await expect(tickAt(app, firstDue)).resolves.toBeUndefined();

      const state = await app.state();
      expect(state.openReminder?.status).toBe('pending');
      expect(state.warnings.map(({ code }) => code)).toEqual([
        'storage_write_failed',
      ]);
      expect((await app.stored()).reminders).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'is written with the next successful write, which clears the warning',
    async () => {
      const app = await open();
      await app.makeReadOnly();
      await tickAt(app, firstDue);
      const inMemory = await openReminder(app);
      await app.makeWritable();
      app.clock.set(minutesAfter(firstDue, 5));

      // A back-dated entry touches no reminder, so only the pending
      // transition can bring the reminder into the file.
      const response = await app.send('/api/entries', {
        method: 'POST',
        body: {
          entries: [
            {
              exerciseId: pushUps.id,
              amount: 10,
              at: '2026-11-19T08:30:00.000Z',
            },
          ],
        },
      });

      expect(response.status).toBe(201);
      expect((await app.stored()).reminders).toEqual([inMemory]);
      expect((await app.state()).warnings).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a snooze re-fire whose write fails is still pending in memory',
    async () => {
      const app = await open();
      await tickAt(app, firstDue);
      const fired = await openReminder(app);
      app.clock.set(minutesAfter(firstDue, 5));
      await app.send(`/api/reminders/${fired.id}/snooze`, {
        method: 'POST',
        body: {},
      });
      await app.makeReadOnly();

      await tickAt(app, minutesAfter(firstDue, 15));

      const state = await app.state();
      expect(state.openReminder?.status).toBe('pending');
      expect(state.warnings.map(({ code }) => code)).toEqual([
        'storage_write_failed',
      ]);
      expect((await app.stored()).reminders[0]?.status).toBe('snoozed');
    },
  );
});

describe('events after changes (GH-22 AC 7, SPEC §7, A53)', () => {
  const streams: EventStream[] = [];

  afterEach(async () => {
    for (const stream of streams.splice(0)) await stream.close();
  });

  async function tab(app: TestApp): Promise<EventStream> {
    const stream = await connectTab(app);
    streams.push(stream);
    return stream;
  }

  async function post(app: TestApp, path: string, body: unknown) {
    const response = await app.send(path, { method: 'POST', body });
    expect(response.ok).toBe(true);
  }

  // The latest state sent is the GET /api/state body after the change.
  async function expectStateSent(
    app: TestApp,
    events: readonly SentEvent[],
  ): Promise<void> {
    const sent = stateEvents(events);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.at(-1)).toEqual(await app.state());
  }

  test('a reminder firing sends state and changed: reminders', async () => {
    const app = await open();
    const stream = await tab(app);

    await tickAt(app, firstDue);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    await expectStateSent(app, events);
    expect(stateEvents(events).at(-1)?.openReminder?.status).toBe('pending');
  });

  test('a snooze sends state and changed: reminders', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    const stream = await tab(app);
    app.clock.set(minutesAfter(firstDue, 5));

    await post(app, `/api/reminders/${fired.id}/snooze`, {});

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    await expectStateSent(app, events);
    expect(stateEvents(events).at(-1)?.openReminder?.status).toBe('snoozed');
  });

  test('a snoozed reminder re-firing sends state and changed: reminders', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    app.clock.set(minutesAfter(firstDue, 5));
    await post(app, `/api/reminders/${fired.id}/snooze`, {});
    const stream = await tab(app);

    await tickAt(app, minutesAfter(firstDue, 15));

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    await expectStateSent(app, events);
    expect(stateEvents(events).at(-1)?.openReminder?.status).toBe('pending');
  });

  test('a skip sends state and changed: reminders', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    const stream = await tab(app);
    app.clock.set(minutesAfter(firstDue, 5));

    await post(app, `/api/reminders/${fired.id}/skip`, {});

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    await expectStateSent(app, events);
    expect(stateEvents(events).at(-1)?.openReminder).toBeNull();
  });

  test('Done on an exercise without entries sends state and changed: reminders, entries and exercises', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    const stream = await tab(app);
    app.clock.set(minutesAfter(firstDue, 5));

    await post(app, `/api/reminders/${fired.id}/done`, {});

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toEqual(
      expect.arrayContaining(['reminders', 'entries', 'exercises']),
    );
    await expectStateSent(app, events);
  });

  test('Done on an exercise that has entries sends no changed: exercises', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps, pullUps],
        entries: [entry(pushUps.id, { at: '2026-11-18T09:00:00.000Z' })],
      }),
    });
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    const stream = await tab(app);
    app.clock.set(minutesAfter(firstDue, 5));

    await post(app, `/api/reminders/${fired.id}/done`, {});

    const kinds = changedKinds(await stream.eventsSoFar());
    expect(kinds).toEqual(expect.arrayContaining(['reminders', 'entries']));
    expect(kinds).not.toContain('exercises');
  });

  test('the first entry of an exercise sends changed: entries and exercises', async () => {
    const app = await open();
    const stream = await tab(app);
    app.clock.set(minutesAfter(sessionStart, 30));

    await post(app, '/api/entries', {
      entries: [{ exerciseId: pullUps.id, amount: 5 }],
    });

    expect(changedKinds(await stream.eventsSoFar())).toEqual(
      expect.arrayContaining(['entries', 'exercises']),
    );
  });

  test('an entry of an exercise that has entries sends changed: entries but not exercises', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps, pullUps],
        entries: [entry(pullUps.id, { at: '2026-11-18T09:00:00.000Z' })],
      }),
    });
    const stream = await tab(app);
    app.clock.set(minutesAfter(sessionStart, 30));

    await post(app, '/api/entries', {
      entries: [{ exerciseId: pullUps.id, amount: 5 }],
    });

    const kinds = changedKinds(await stream.eventsSoFar());
    expect(kinds).toContain('entries');
    expect(kinds).not.toContain('exercises');
  });

  test('an entry resolving the open reminder sends state and changed: reminders and entries', async () => {
    const app = await open();
    await tickAt(app, firstDue);
    const fired = await openReminder(app);
    const stream = await tab(app);
    app.clock.set(minutesAfter(firstDue, 5));

    await post(app, '/api/entries', {
      entries: [{ exerciseId: pullUps.id, amount: 5 }],
      reminderId: fired.id,
    });

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toEqual(
      expect.arrayContaining(['reminders', 'entries']),
    );
    await expectStateSent(app, events);
    expect(stateEvents(events).at(-1)?.openReminder).toBeNull();
  });

  test('an entry that moves the interval start sends state with the new next due time (FR-6)', async () => {
    const app = await open();
    const stream = await tab(app);
    const loggedAt = minutesAfter(sessionStart, 30);
    app.clock.set(loggedAt);

    await post(app, '/api/entries', {
      entries: [{ exerciseId: pullUps.id, amount: 5 }],
    });

    const events = await stream.eventsSoFar();
    await expectStateSent(app, events);
    expect(instant(stateEvents(events).at(-1)?.nextDueAt ?? undefined)).toBe(
      minutesAfter(loggedAt, 60).getTime(),
    );
  });

  test('reaching the reminder limit sends state with data_limit_reached', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps],
        reminders: Array.from({ length: MAX_REMINDERS }, (_, index) =>
          reminder({
            scheduledFor: new Date(
              Date.parse('2020-01-01T00:00:00.000Z') + index * 60 * 60 * 1000,
            ).toISOString(),
            fireTime: '2020-01-01T00:00:00.000Z',
            status: 'skipped',
            resolvedAt: '2020-01-01T00:00:00.000Z',
          }),
        ),
      }),
    });
    const stream = await tab(app);

    await tickAt(app, firstDue);

    const events = await stream.eventsSoFar();
    await expectStateSent(app, events);
    expect(
      stateEvents(events)
        .at(-1)
        ?.warnings.map(({ code }) => code),
    ).toContain('data_limit_reached');
  });

  test.skipIf(process.getuid?.() === 0)(
    'a failed scheduler write sends state with storage_write_failed',
    async () => {
      const app = await open();
      const stream = await tab(app);
      await app.makeReadOnly();

      await tickAt(app, firstDue);

      const events = await stream.eventsSoFar();
      await expectStateSent(app, events);
      expect(
        stateEvents(events)
          .at(-1)
          ?.warnings.map(({ code }) => code),
      ).toContain('storage_write_failed');
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'the next successful write sends state with storage_write_failed cleared',
    async () => {
      const app = await open();
      await app.makeReadOnly();
      await tickAt(app, firstDue);
      await app.makeWritable();
      const stream = await tab(app);
      app.clock.set(minutesAfter(firstDue, 5));

      await post(app, '/api/entries', {
        entries: [
          {
            exerciseId: pushUps.id,
            amount: 10,
            at: '2026-11-19T08:30:00.000Z',
          },
        ],
      });

      const events = await stream.eventsSoFar();
      await expectStateSent(app, events);
      expect(
        stateEvents(events)
          .at(-1)
          ?.warnings.map(({ code }) => code),
      ).not.toContain('storage_write_failed');
    },
  );
});
