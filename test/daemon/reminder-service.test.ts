import { afterEach, describe, expect, test, vi } from 'vitest';

import { ReminderSchema } from '../../src/api/contract.js';
import { createEventHub } from '../../src/api/sse.js';
import { SCHEDULER_TICK_MS } from '../../src/config.js';
import {
  createReminderService,
  type ReminderService,
} from '../../src/daemon/reminder-service.js';
import { startScheduler } from '../../src/daemon/scheduler.js';
import type { MeetingCheck, Repository } from '../../src/domain/ports.js';
import {
  DataFileSchema,
  MAX_REMINDERS,
  type DataFile,
  type Reminder,
} from '../../src/domain/types.js';
import { openJsonStore } from '../../src/storage/json-store.js';
import {
  instant,
  MINUTE,
  minutesAfter,
  openTestApp,
  sessionStart,
  testConfig,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import {
  dataFile,
  entry,
  exercise,
  makeTempDir,
  readDataFile,
  reminder,
  removeTempDir,
  writeDataFile,
} from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';
import { FakeNotifier, FakeSoundPlayer } from '../helpers/fake-desktop.js';
import { RecordingLogger } from '../helpers/recording-logger.js';
import {
  changedKinds,
  connectTab,
  settle,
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

const stopSchedulers: (() => void)[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const stop of stopSchedulers.splice(0)) stop();
  await harness?.makeWritable();
  await harness?.close();
  harness = undefined;
  for (const folder of folders.splice(0)) await removeTempDir(folder);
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
    // Nags far apart keep it open past these ticks (GH-8 AC 4, AC 7).
    const app = await open({
      config: { ...testConfig, nagRepeatMinutes: 60, maxNags: 10 },
    });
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

// GH-21 ACs 6–8 and 10 (FR-4, A5, decision Q3). The scheduler runs on the
// fake clock from the session start, so its ticks fall every 15 s from then.

function runScheduler(app: TestApp): void {
  stopSchedulers.push(
    startScheduler({
      clock: app.clock,
      reminders: app.reminders,
      logger: app.logger,
    }),
  );
}

async function scheduledApp(options: TestAppOptions = {}): Promise<TestApp> {
  const app = await open(options);
  runScheduler(app);
  return app;
}

function pause(app: TestApp, body: unknown): Promise<Response> {
  return app.send('/api/pause', { method: 'POST', body });
}

async function pauseFor(app: TestApp, minutes: number): Promise<void> {
  expect((await pause(app, { minutes })).status).toBe(200);
}

async function resume(app: TestApp): Promise<void> {
  expect(
    (await app.send('/api/resume', { method: 'POST', body: {} })).status,
  ).toBe(204);
}

async function snooze(app: TestApp, id: string): Promise<void> {
  const response = await app.send(`/api/reminders/${id}/snooze`, {
    method: 'POST',
    body: {},
  });
  expect(response.status).toBe(200);
}

async function nextDue(app: TestApp): Promise<number | undefined> {
  return instant((await app.state()).nextDueAt ?? undefined);
}

describe('a pause ends on its own at until (AC 6)', () => {
  test('on the first tick at until', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 30);

    await app.clock.runFor(30 * MINUTE - SCHEDULER_TICK_MS);
    expect((await app.state()).pause).not.toBeNull();

    await app.clock.runFor(SCHEDULER_TICK_MS);
    const state = await app.state();
    expect(state.pause).toBeNull();
    expect(instant(state.nextDueAt ?? undefined)).toBe(
      minutesAfter(sessionStart, 100).getTime(),
    );
  });

  test('an until between two ticks ends on the next tick, which is the resume time', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(10 * MINUTE);
    const until = new Date(minutesAfter(sessionStart, 40).getTime() + 5_000);
    expect((await pause(app, { until: until.toISOString() })).status).toBe(200);

    await app.clock.runFor(30 * MINUTE);
    expect((await app.state()).pause).not.toBeNull();

    await app.clock.runFor(SCHEDULER_TICK_MS);
    const resumedAt = minutesAfter(sessionStart, 40).getTime() + 15_000;
    expect((await app.state()).pause).toBeNull();
    expect(await nextDue(app)).toBe(resumedAt + 60 * MINUTE);
  });
});

describe('while paused (AC 7, FR-4)', () => {
  test('a reminder that comes due is not created', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(50 * MINUTE);
    await pauseFor(app, 60);

    await app.clock.runFor(60 * MINUTE - SCHEDULER_TICK_MS);

    expect((await app.stored()).reminders).toEqual([]);
    const state = await app.state();
    expect(state.openReminder).toBeNull();
    expect(state.nextDueAt).toBeNull();
  });

  test('a snoozed reminder whose snoozedUntil passes is not re-fired', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);
    await pauseFor(app, 30);

    await app.clock.runFor(30 * MINUTE - SCHEDULER_TICK_MS);

    const [stored] = (await app.stored()).reminders;
    expect(stored?.status).toBe('snoozed');
    expect(instant(stored?.snoozedUntil)).toBe(
      minutesAfter(sessionStart, 70).getTime(),
    );
    expect(stored?.firedAt).toBe(fired.firedAt);
  });

  test('pausing with a pending reminder open keeps it pending and unchanged', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    const before = await app.storedText();

    await pauseFor(app, 30);
    await app.clock.runFor(10 * MINUTE);

    expect(await openReminder(app)).toEqual(fired);
    expect(await app.storedText()).toBe(before);
  });

  test.each([
    ['done', {}],
    ['skip', { reason: 'busy' }],
    ['snooze', {}],
  ])('%s on the open reminder works as usual', async (action, body) => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await pauseFor(app, 30);
    await app.clock.runFor(5 * MINUTE);

    const response = await app.send(`/api/reminders/${fired.id}/${action}`, {
      method: 'POST',
      body,
    });

    expect(response.status).toBe(200);
    const [stored] = (await app.stored()).reminders;
    expect(stored?.status).toBe(
      { done: 'done', skip: 'skipped', snooze: 'snoozed' }[action],
    );
  });

  test('POST /api/entries works as usual and resolves the open reminder (FR-6)', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await pauseFor(app, 30);
    await app.clock.runFor(5 * MINUTE);

    const response = await app.send('/api/entries', {
      method: 'POST',
      body: { entries: [{ exerciseId: pushUps.id, amount: 12 }] },
    });

    expect(response.status).toBe(201);
    const stored = await app.stored();
    expect(stored.entries.map(({ amount }) => amount)).toEqual([12]);
    expect(stored.reminders.find(({ id }) => id === fired.id)?.status).toBe(
      'done',
    );
  });

  test('a reminder done during the pause leaves no next due time until the resume, which sets the interval start', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await pauseFor(app, 60);
    await app.clock.runFor(10 * MINUTE);
    await app.send(`/api/reminders/${fired.id}/done`, {
      method: 'POST',
      body: {},
    });
    expect((await app.state()).nextDueAt).toBeNull();
    await app.clock.runFor(20 * MINUTE);

    await resume(app);

    expect(await nextDue(app)).toBe(minutesAfter(sessionStart, 150).getTime());
  });

  test('an entry logged during the pause with none open, then the resume at until: next due resume + intervalMinutes', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 60);
    await app.clock.runFor(20 * MINUTE);
    const response = await app.send('/api/entries', {
      method: 'POST',
      body: { entries: [{ exerciseId: pushUps.id, amount: 12 }] },
    });
    expect(response.status).toBe(201);
    expect((await app.state()).nextDueAt).toBeNull();

    await app.clock.runFor(40 * MINUTE);

    expect((await app.state()).pause).toBeNull();
    expect(await nextDue(app)).toBe(minutesAfter(sessionStart, 130).getTime());
  });
});

describe('at resume (AC 8, FR-4, A5)', () => {
  test('with no reminder open, none is created at resume though its due time passed, and the next is due resume + intervalMinutes', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(30 * MINUTE);
    await pauseFor(app, 60);

    await app.clock.runFor(60 * MINUTE);
    expect((await app.state()).pause).toBeNull();
    expect((await app.stored()).reminders).toEqual([]);
    expect(await nextDue(app)).toBe(minutesAfter(sessionStart, 150).getTime());

    await app.clock.runFor(60 * MINUTE - SCHEDULER_TICK_MS);
    expect((await app.stored()).reminders).toEqual([]);
    await app.clock.runFor(SCHEDULER_TICK_MS);
    const [created] = (await app.stored()).reminders;
    expect(instant(created?.scheduledFor)).toBe(
      minutesAfter(sessionStart, 150).getTime(),
    );
  });

  test('a manual resume with no reminder open creates none, before or at the next tick', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(30 * MINUTE);
    await pauseFor(app, 120);
    await app.clock.runFor(45 * MINUTE);

    await resume(app);
    await app.clock.runFor(SCHEDULER_TICK_MS);

    expect((await app.stored()).reminders).toEqual([]);
    expect(await nextDue(app)).toBe(minutesAfter(sessionStart, 135).getTime());
  });

  // A pending reminder left with nags, so the reset shows.
  const nagged = reminder({
    scheduledFor: minutesAfter(sessionStart, -10).toISOString(),
    fireTime: minutesAfter(sessionStart, -10).toISOString(),
    firedAt: minutesAfter(sessionStart, -5).toISOString(),
    status: 'pending',
    snoozeCount: 1,
    nagCount: 2,
    suggestion: { exerciseId: pushUps.id, amount: 15, reason: 'Push-ups' },
  });

  test.each([
    ['a manual resume', true],
    ['the resume at until', false],
  ])(
    'at %s an open pending reminder re-fires: firedAt the resume time, nagCount 0, the rest kept',
    async (_name, manual) => {
      const app = await scheduledApp({
        data: dataFile({ exercises: [pushUps], reminders: [nagged] }),
      });
      await app.clock.runFor(5 * MINUTE);
      await pauseFor(app, manual ? 60 : 20);
      await app.clock.runFor(20 * MINUTE);
      if (manual) await resume(app);

      const resumedAt = minutesAfter(sessionStart, 25).getTime();
      const [stored] = (await app.stored()).reminders;
      expect(stored).toBeDefined();
      expect(stored?.status).toBe('pending');
      expect(instant(stored?.firedAt)).toBe(resumedAt);
      expect(stored?.nagCount).toBe(0);
      expect(stored?.scheduledFor).toBe(nagged.scheduledFor);
      expect(stored?.fireTime).toBe(nagged.fireTime);
      expect(stored?.suggestion).toEqual(nagged.suggestion);
      expect(stored?.snoozeCount).toBe(1);
      expect(instant((await openReminder(app)).firedAt)).toBe(resumedAt);
    },
  );

  test('a snoozed reminder whose snoozedUntil passed during the pause re-fires at the resume at until', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);
    await pauseFor(app, 30);

    await app.clock.runFor(30 * MINUTE);

    const [stored] = (await app.stored()).reminders;
    expect(stored?.status).toBe('pending');
    expect(instant(stored?.firedAt)).toBe(
      minutesAfter(sessionStart, 90).getTime(),
    );
    expect(stored?.nagCount).toBe(0);
    expect(stored).toBeDefined();
    expect(stored?.snoozedUntil).toBeUndefined();
    expect(stored?.snoozeCount).toBe(1);
    expect(stored?.scheduledFor).toBe(fired.scheduledFor);
    expect(stored?.fireTime).toBe(fired.fireTime);
    expect(stored?.suggestion).toEqual(fired.suggestion);
  });

  test('a snoozed reminder whose snoozedUntil passed re-fires at a manual resume, before the next tick', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);
    await pauseFor(app, 60);
    await app.clock.runFor(30 * MINUTE);

    await resume(app);

    const refired = await openReminder(app);
    expect(refired.status).toBe('pending');
    expect(instant(refired.firedAt)).toBe(
      minutesAfter(sessionStart, 90).getTime(),
    );
  });

  test('a snoozed reminder that re-fired at resume fires only once', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);
    await pauseFor(app, 30);

    await app.clock.runFor(60 * MINUTE);

    const reminders = (await app.stored()).reminders;
    expect(reminders).toHaveLength(1);
    expect(instant(reminders[0]?.firedAt)).toBe(
      minutesAfter(sessionStart, 90).getTime(),
    );
  });

  test('a snoozed reminder whose snoozedUntil is still ahead at resume stays snoozed and re-fires then', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);
    await pauseFor(app, 5);

    await app.clock.runFor(5 * MINUTE);
    expect((await app.state()).pause).toBeNull();
    const waiting = await openReminder(app);
    expect(waiting.status).toBe('snoozed');
    expect(instant(waiting.snoozedUntil)).toBe(
      minutesAfter(sessionStart, 70).getTime(),
    );

    await app.clock.runFor(5 * MINUTE);
    const refired = await openReminder(app);
    expect(refired.status).toBe('pending');
    expect(instant(refired.firedAt)).toBe(
      minutesAfter(sessionStart, 70).getTime(),
    );
  });
});

describe('the paused check and the resumed hook (AC 10, decision Q1)', () => {
  test('isPaused follows pause, manual resume and the resume at until', async () => {
    const app = await scheduledApp();
    expect(app.reminders.isPaused()).toBe(false);

    await pauseFor(app, 30);
    expect(app.reminders.isPaused()).toBe(true);
    await resume(app);
    expect(app.reminders.isPaused()).toBe(false);

    await pauseFor(app, 30);
    await app.clock.runFor(30 * MINUTE - SCHEDULER_TICK_MS);
    expect(app.reminders.isPaused()).toBe(true);
    await app.clock.runFor(SCHEDULER_TICK_MS);
    expect(app.reminders.isPaused()).toBe(false);
  });

  // What the hook sees when it runs: the resume's changes are already made.
  interface HookCall {
    paused: boolean;
    openReminder: Reminder | undefined;
    nextDueAt: Date | undefined;
  }

  function recordResumes(service: ReminderService): HookCall[] {
    const calls: HookCall[] = [];
    service.onResumed(() => {
      const { openReminder: open, nextDueAt } = service.state();
      calls.push({
        paused: service.isPaused(),
        openReminder: open,
        nextDueAt,
      });
    });
    return calls;
  }

  test('runs once at a manual resume, after the resume changes', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const calls = recordResumes(app.reminders);
    await pauseFor(app, 60);
    await app.clock.runFor(10 * MINUTE);

    await resume(app);
    await app.clock.runFor(5 * MINUTE);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.paused).toBe(false);
    expect(calls[0]?.openReminder?.status).toBe('pending');
    expect(instant(calls[0]?.openReminder?.firedAt)).toBe(
      minutesAfter(sessionStart, 70).getTime(),
    );
  });

  test('runs once at the resume at until, after the resume changes', async () => {
    const app = await scheduledApp();
    const calls = recordResumes(app.reminders);
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 30);

    await app.clock.runFor(60 * MINUTE);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.paused).toBe(false);
    expect(calls[0]?.nextDueAt?.getTime()).toBe(
      minutesAfter(sessionStart, 100).getTime(),
    );
  });

  test('does not run at a pause, a replaced pause or a refused resume', async () => {
    const app = await scheduledApp();
    const calls = recordResumes(app.reminders);

    expect(
      (await app.send('/api/resume', { method: 'POST', body: {} })).status,
    ).toBe(409);
    await pauseFor(app, 30);
    await pauseFor(app, 60);
    await app.clock.runFor(45 * MINUTE);

    expect(calls).toEqual([]);
  });

  test('runs once per resume across several pauses', async () => {
    const app = await scheduledApp();
    const calls = recordResumes(app.reminders);

    await pauseFor(app, 30);
    await resume(app);
    await pauseFor(app, 10);
    await app.clock.runFor(20 * MINUTE);

    expect(calls).toHaveLength(2);
  });
});

// GH-21 AC 14 (FR-27, decision Q2): one function marks every open reminder
// missed at a given time, in one write.
describe('marking the open reminders missed (AC 14, FR-27)', () => {
  const startup = minutesAfter(sessionStart, 3);

  const pending = reminder({
    scheduledFor: '2026-11-18T15:00:00.000Z',
    fireTime: '2026-11-18T15:00:00.000Z',
    firedAt: '2026-11-18T15:05:00.000Z',
    status: 'pending',
    nagCount: 1,
    suggestion: { exerciseId: pushUps.id, amount: 15, reason: 'Push-ups' },
  });
  const snoozed = reminder({
    scheduledFor: '2026-11-18T16:00:00.000Z',
    fireTime: '2026-11-18T16:00:00.000Z',
    firedAt: '2026-11-18T16:00:00.000Z',
    status: 'snoozed',
    snoozedUntil: '2026-11-18T16:10:00.000Z',
    snoozeCount: 1,
  });
  const deferred = reminder({
    scheduledFor: '2026-11-18T17:00:00.000Z',
    fireTime: '2026-11-18T17:00:00.000Z',
    status: 'deferred',
    deferredBecause: 'meeting',
  });
  const done = reminder({
    scheduledFor: '2026-11-18T10:00:00.000Z',
    fireTime: '2026-11-18T10:00:00.000Z',
    firedAt: '2026-11-18T10:00:00.000Z',
    status: 'done',
    resolvedAt: '2026-11-18T10:02:00.000Z',
  });
  const skipped = reminder({
    scheduledFor: '2026-11-18T11:00:00.000Z',
    fireTime: '2026-11-18T11:00:00.000Z',
    firedAt: '2026-11-18T11:00:00.000Z',
    status: 'skipped',
    resolvedAt: '2026-11-18T11:01:00.000Z',
  });
  const missed = reminder({
    scheduledFor: '2026-11-18T12:00:00.000Z',
    fireTime: '2026-11-18T12:00:00.000Z',
    firedAt: '2026-11-18T12:00:00.000Z',
    status: 'missed',
    missedAt: '2026-11-18T12:20:00.000Z',
  });

  const contents = dataFile({
    exercises: [pushUps],
    reminders: [done, pending, skipped, snoozed, missed, deferred],
  });

  // A service on a temporary data folder whose repository counts the writes.
  async function countingService(): Promise<{
    service: ReminderService;
    writes: () => number;
    stored: () => Promise<DataFile>;
  }> {
    const dataDir = await makeTempDir();
    folders.push(dataDir);
    await writeDataFile(dataDir, contents);
    const clock = new FakeClock(startup);
    const store = await openJsonStore({ dataDir, clock });
    let writes = 0;
    const repository: Repository = {
      data: () => store.data(),
      update: (change) => {
        writes += 1;
        return store.update(change);
      },
      settled: () => store.settled(),
    };
    const service = createReminderService({
      repository,
      clock,
      config: () => testConfig,
      startedAt: startup,
      events: createEventHub({ clock, onNoTabAfterGrace: () => undefined }),
      notifier: new FakeNotifier(),
      sound: new FakeSoundPlayer(),
      logger: new RecordingLogger(),
    });
    return {
      service,
      writes: () => writes,
      stored: async () => DataFileSchema.parse(await readDataFile(dataDir)),
    };
  }

  function storedById(data: DataFile, id: string): Reminder | undefined {
    return data.reminders.find((stored) => stored.id === id);
  }

  test('pending, snoozed and deferred reminders become missed with missedAt the given time', async () => {
    const { service, stored } = await countingService();

    await service.markOpenRemindersMissed(startup);

    const data = await stored();
    for (const open of [pending, snoozed, deferred]) {
      const marked = storedById(data, open.id);
      expect(marked?.status, open.status).toBe('missed');
      expect(instant(marked?.missedAt), open.status).toBe(startup.getTime());
    }
  });

  test('a marked reminder keeps its other fields; a snoozed one loses snoozedUntil (SPEC §3.1)', async () => {
    const { service, stored } = await countingService();

    await service.markOpenRemindersMissed(startup);

    // missedAt is checked as an instant above; toEqual reads an undefined
    // field as an absent one.
    const data = await stored();
    expect({ ...storedById(data, pending.id), missedAt: undefined }).toEqual({
      ...pending,
      status: 'missed',
    });
    expect({ ...storedById(data, snoozed.id), missedAt: undefined }).toEqual({
      ...snoozed,
      status: 'missed',
      snoozedUntil: undefined,
    });
  });

  test('done, skipped and missed reminders are not touched', async () => {
    const { service, stored } = await countingService();

    await service.markOpenRemindersMissed(startup);

    const data = await stored();
    expect(storedById(data, done.id)).toEqual(done);
    expect(storedById(data, skipped.id)).toEqual(skipped);
    expect(storedById(data, missed.id)).toEqual(missed);
  });

  test('marks them all in one write', async () => {
    const { service, writes } = await countingService();

    await service.markOpenRemindersMissed(startup);

    expect(writes()).toBe(1);
  });

  test('leaves no open reminder in the state', async () => {
    const { service } = await countingService();

    await service.markOpenRemindersMissed(startup);

    expect(service.state().openReminder).toBeUndefined();
  });
});

// GH-21 AC 16 (GH-22 decision Q3 and AC 7, SPEC §7): every pause change sends
// `state`; a re-fire at resume also sends `changed: reminders`. The pause is
// kept in memory only (AC 9), so a pause change alone changes no stored data
// and sends no `changed`.
describe('events of pause changes (AC 16)', () => {
  const streams: EventStream[] = [];

  afterEach(async () => {
    for (const stream of streams.splice(0)) await stream.close();
  });

  async function tab(app: TestApp): Promise<EventStream> {
    const stream = await connectTab(app);
    streams.push(stream);
    return stream;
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

  test('a pause sends state with the pause and no changed', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(10 * MINUTE);
    const stream = await tab(app);

    await pauseFor(app, 30);

    const events = await stream.eventsSoFar();
    await expectStateSent(app, events);
    expect(instant(stateEvents(events).at(-1)?.pause?.until)).toBe(
      minutesAfter(sessionStart, 40).getTime(),
    );
    expect(changedKinds(events)).toEqual([]);
  });

  test('a pause replaced sends state with the new until', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 30);
    const stream = await tab(app);

    await pauseFor(app, 90);

    const events = await stream.eventsSoFar();
    await expectStateSent(app, events);
    expect(instant(stateEvents(events).at(-1)?.pause?.until)).toBe(
      minutesAfter(sessionStart, 100).getTime(),
    );
    expect(changedKinds(events)).toEqual([]);
  });

  test('a manual resume with no reminder open sends state without the pause and no changed', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 60);
    await app.clock.runFor(20 * MINUTE);
    const stream = await tab(app);

    await resume(app);

    const events = await stream.eventsSoFar();
    await expectStateSent(app, events);
    expect(stateEvents(events).at(-1)?.pause).toBeNull();
    expect(changedKinds(events)).toEqual([]);
  });

  test('the resume at until with no reminder open sends state without the pause and no changed', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 30);
    await app.clock.runFor(30 * MINUTE - SCHEDULER_TICK_MS);
    const stream = await tab(app);

    await app.clock.runFor(SCHEDULER_TICK_MS);

    const events = await stream.eventsSoFar();
    await expectStateSent(app, events);
    expect(stateEvents(events).at(-1)?.pause).toBeNull();
    expect(changedKinds(events)).toEqual([]);
  });

  test('a manual resume that re-fires the open pending reminder sends state and changed: reminders', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    await openReminder(app);
    await pauseFor(app, 60);
    await app.clock.runFor(20 * MINUTE);
    const stream = await tab(app);

    await resume(app);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    await expectStateSent(app, events);
    const sent = stateEvents(events).at(-1);
    expect(sent?.pause).toBeNull();
    expect(instant(sent?.openReminder?.firedAt)).toBe(
      minutesAfter(sessionStart, 80).getTime(),
    );
  });

  test('the resume at until that re-fires a snoozed reminder sends state and changed: reminders', async () => {
    const app = await scheduledApp();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);
    await pauseFor(app, 30);
    await app.clock.runFor(30 * MINUTE - SCHEDULER_TICK_MS);
    const stream = await tab(app);

    await app.clock.runFor(SCHEDULER_TICK_MS);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    await expectStateSent(app, events);
    const sent = stateEvents(events).at(-1);
    expect(sent?.pause).toBeNull();
    expect(sent?.openReminder?.status).toBe('pending');
    expect(instant(sent?.openReminder?.firedAt)).toBe(
      minutesAfter(sessionStart, 90).getTime(),
    );
  });
});

// GH-4 ACs 6 and 10–15: the notification and sound of a fire, the actions
// chosen on the notification and its lifecycle (FR-4, FR-7–FR-11, FR-28,
// SR-13), at the Notifier and SoundPlayer ports.

// The service acts on a notification's outcome once its promise settles:
// let that run, and any write it started finish.
async function outcomeHandled(app: TestApp): Promise<void> {
  await settle();
  await app.repository.settled();
  await settle();
}

async function fireFirst(app: TestApp): Promise<Reminder> {
  await tickAt(app, firstDue);
  await settle();
  return openReminder(app);
}

async function storedReminder(app: TestApp, id: string): Promise<Reminder> {
  const found = (await app.stored()).reminders.find(
    (stored) => stored.id === id,
  );
  if (found === undefined) throw new Error(`reminder ${id} is not stored`);
  return found;
}

async function changeExercise(
  app: TestApp,
  change: (exercises: DataFile['exercises']) => DataFile['exercises'],
): Promise<void> {
  await app.repository.update((data) => ({
    ...data,
    exercises: change(data.exercises),
  }));
}

describe('a fire shows a notification and plays the sound (GH-4 AC 6, FR-7)', () => {
  test('the first fire shows one notification with the usable suggestion and the snoozeMinutes it fired with, and plays the sound once', async () => {
    const app = await open();

    await fireFirst(app);

    expect(app.notifier.shown.map(({ notice }) => notice)).toEqual([
      {
        suggestion: { exerciseName: 'Push-ups', amount: 15, unit: 'reps' },
        snoozeMinutes: 10,
      },
    ]);
    expect(app.sound.plays).toBe(1);
  });

  test('the suggestion carries the unit of its exercise', async () => {
    const plank = exercise({
      name: 'Plank',
      unit: 'seconds',
      defaultTarget: 45,
    });
    const app = await open({ data: dataFile({ exercises: [plank] }) });

    await fireFirst(app);

    expect(app.notifier.last().notice.suggestion).toEqual({
      exerciseName: 'Plank',
      amount: 45,
      unit: 'seconds',
    });
  });

  test('with no suggestion the notification has none, so no Done (FR-8)', async () => {
    const app = await open({ data: dataFile() });

    await fireFirst(app);

    expect(app.notifier.last().notice).toEqual({
      suggestion: undefined,
      snoozeMinutes: 10,
    });
  });

  test('the snoozeMinutes of the config at the fire', async () => {
    const app = await open({ config: { ...testConfig, snoozeMinutes: 25 } });

    await fireFirst(app);

    expect(app.notifier.last().notice.snoozeMinutes).toBe(25);
  });

  test('a tick before the due time shows nothing and plays nothing', async () => {
    const app = await open();

    await tickAt(app, new Date(firstDue.getTime() - 15_000));
    await settle();

    expect(app.notifier.shown).toEqual([]);
    expect(app.sound.plays).toBe(0);
  });

  test('later ticks before its first nag is due show nothing more', async () => {
    const app = await open();
    await fireFirst(app);

    await tickAt(app, minutesAfter(firstDue, 1));
    await tickAt(app, minutesAfter(firstDue, 4.75));
    await settle();

    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.plays).toBe(1);
  });

  test('a re-fire after a snooze shows a new notification and plays the sound again', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.snooze(fired.id);

    await tickAt(app, minutesAfter(firstDue, 10));
    await settle();

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
    expect(app.sound.plays).toBe(2);
  });

  test('the re-fire keeps the snoozeMinutes the reminder fired with, not a changed config (FR-28)', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    app.setConfig({ ...testConfig, snoozeMinutes: 25 });
    await app.reminders.snooze(fired.id);

    await tickAt(app, minutesAfter(firstDue, 10));
    await settle();

    expect(app.notifier.last().notice.snoozeMinutes).toBe(10);
  });

  test('a suggested exercise archived during the snooze leaves the re-fire without a suggestion', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.snooze(fired.id);
    await changeExercise(app, (exercises) =>
      exercises.map((stored) =>
        stored.id === pushUps.id ? { ...stored, active: false } : stored,
      ),
    );

    await tickAt(app, minutesAfter(firstDue, 10));
    await settle();

    expect(app.notifier.last().notice.suggestion).toBeUndefined();
  });

  test('a suggested exercise deleted during the snooze leaves the re-fire without a suggestion', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.snooze(fired.id);
    await changeExercise(app, (exercises) =>
      exercises.filter((stored) => stored.id !== pushUps.id),
    );

    await tickAt(app, minutesAfter(firstDue, 10));
    await settle();

    expect(app.notifier.last().notice.suggestion).toBeUndefined();
  });

  test('a suggested exercise disabled during the snooze is still usable (A2)', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.snooze(fired.id);
    await changeExercise(app, (exercises) =>
      exercises.map((stored) =>
        stored.id === pushUps.id ? { ...stored, disabled: true } : stored,
      ),
    );

    await tickAt(app, minutesAfter(firstDue, 10));
    await settle();

    expect(app.notifier.last().notice.suggestion).toEqual({
      exerciseName: 'Push-ups',
      amount: 15,
      unit: 'reps',
    });
  });
});

describe('actions chosen on the notification (GH-4 ACs 10–12)', () => {
  test('Done resolves the reminder as POST done does, logging the suggestion (FR-8)', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    app.notifier.last().finish('done');
    await outcomeHandled(app);

    const stored = await app.stored();
    expect(stored.reminders.find(({ id }) => id === fired.id)?.status).toBe(
      'done',
    );
    expect(
      stored.entries.map(({ exerciseId, amount, reminderId }) => ({
        exerciseId,
        amount,
        reminderId,
      })),
    ).toEqual([{ exerciseId: pushUps.id, amount: 15, reminderId: fired.id }]);
  });

  test('Done after the exercise was archived changes nothing and is logged (A23)', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await changeExercise(app, (exercises) =>
      exercises.map((stored) =>
        stored.id === pushUps.id ? { ...stored, active: false } : stored,
      ),
    );

    app.notifier.last().finish('done');
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('pending');
    expect((await app.stored()).entries).toEqual([]);
    expect(
      app.logger.lines.some(({ message }) =>
        message.includes('exercise_archived'),
      ),
    ).toBe(true);
  });

  test('Done after the exercise was deleted changes nothing and is logged (A23)', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await changeExercise(app, (exercises) =>
      exercises.filter((stored) => stored.id !== pushUps.id),
    );

    app.notifier.last().finish('done');
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('pending');
    expect((await app.stored()).entries).toEqual([]);
    expect(
      app.logger.lines.some(({ message }) => message.includes('no_suggestion')),
    ).toBe(true);
  });

  test('Snooze snoozes the reminder for the snoozeMinutes it fired with (FR-10)', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    app.notifier.last().finish('snooze');
    await outcomeHandled(app);

    const stored = await storedReminder(app, fired.id);
    expect(stored.status).toBe('snoozed');
    expect(stored.snoozeCount).toBe(1);
    expect(instant(stored.snoozedUntil)).toBe(
      minutesAfter(firstDue, 10).getTime(),
    );
  });

  test('Skip skips the reminder without a reason (FR-11)', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    app.notifier.last().finish('skip');
    await outcomeHandled(app);

    const stored = await storedReminder(app, fired.id);
    expect(stored.status).toBe('skipped');
    expect(stored.skipReason).toBeUndefined();
  });

  test('a body click with tabs connected opens the log form for the reminder in every tab (FR-9)', async () => {
    const app = await open();
    const first = await connectTab(app);
    const second = await connectTab(app);
    const fired = await fireFirst(app);
    await first.eventsSoFar();
    await second.eventsSoFar();

    app.notifier.last().finish('default');
    await outcomeHandled(app);

    for (const stream of [first, second]) {
      const opened = (await stream.eventsSoFar()).flatMap((event) =>
        event.name === 'openLogForm' ? [event.data] : [],
      );
      expect(opened).toEqual([{ reminderId: fired.id }]);
    }
    expect(app.notifier.noTabHints).toBe(0);
    expect((await storedReminder(app, fired.id)).status).toBe('pending');
  });

  test('a body click with no tab connected shows the no-tab hint and sets no_tab_connected (A31)', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    app.notifier.last().finish('default');
    await outcomeHandled(app);

    expect(app.notifier.noTabHints).toBe(1);
    expect((await app.state()).warnings.map(({ code }) => code)).toContain(
      'no_tab_connected',
    );
    expect((await storedReminder(app, fired.id)).status).toBe('pending');
  });
});

describe('stale and dismissed notifications (GH-4 AC 13, SR-13)', () => {
  test('a dismissed notification changes nothing and none is shown again before the next nag', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const before = await storedReminder(app, fired.id);

    app.notifier.last().finish();
    await outcomeHandled(app);
    await tickAt(app, minutesAfter(firstDue, 1));
    await tickAt(app, minutesAfter(firstDue, 4.75));
    await settle();

    expect(await storedReminder(app, fired.id)).toEqual(before);
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.plays).toBe(1);
  });

  test('a notification that could not be shown leaves the reminder pending, the sound played and no warning (AC 9)', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    app.notifier.last().failToShow();
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('pending');
    expect(app.sound.plays).toBe(1);
    expect((await app.state()).warnings).toEqual([]);
    expect(
      app.logger.messages('info').filter((line) => line.includes(fired.id)),
    ).toEqual([]);
  });

  test('a dismissed notification is logged at info with the reminder id and no exercise data (AC 13, SR-19)', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const linesBefore = app.logger.lines.length;

    app.notifier.last().finish();
    await outcomeHandled(app);

    const logged = app.logger.lines.slice(linesBefore);
    expect(logged.map(({ level }) => level)).toEqual(['info']);
    expect(logged[0]?.message).toContain(fired.id);
    expect(logged[0]?.message).not.toContain('Push-ups');
  });

  test('an action from a notification closed because the reminder was skipped in the web UI changes nothing', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.skip(fired.id);

    app.notifier.last().finish('done');
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('skipped');
    expect((await app.stored()).entries).toEqual([]);
  });

  test('an action from a notification replaced by a re-fire changes nothing', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const replaced = app.notifier.last();
    await app.reminders.snooze(fired.id);
    await tickAt(app, minutesAfter(firstDue, 10));
    await settle();

    replaced.finish('skip');
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('pending');
  });

  test('an action from a notification the pause closed changes nothing, though the reminder is still pending', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await pauseFor(app, 30);

    app.notifier.last().finish('done');
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('pending');
    expect((await app.stored()).entries).toEqual([]);
  });

  test('a body click from a closed notification opens no log form and shows no hint', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.skip(fired.id);

    app.notifier.last().finish('default');
    await outcomeHandled(app);

    expect(app.notifier.noTabHints).toBe(0);
    expect((await app.state()).warnings).toEqual([]);
  });
});

// Ways a pending reminder leaves pending outside its notification.
const leavingPending: [
  string,
  (app: TestApp, id: string) => Promise<unknown>,
][] = [
  ['done in the web UI', (app, id) => app.reminders.done(id)],
  ['skipped in the web UI', (app, id) => app.reminders.skip(id)],
  ['snoozed in the web UI', (app, id) => app.reminders.snooze(id)],
  [
    'resolved by an entry without a reminderId (FR-6)',
    (app) =>
      app.reminders.log({ entries: [{ exerciseId: pullUps.id, amount: 5 }] }),
  ],
  [
    'resolved by an entry with its reminderId',
    (app, id) =>
      app.reminders.log({
        entries: [{ exerciseId: pullUps.id, amount: 5 }],
        reminderId: id,
      }),
  ],
];

describe('the notification closes when the reminder leaves pending (GH-4 AC 14)', () => {
  test.each(leavingPending)('%s', async (_path, leave) => {
    const app = await open();
    const fired = await fireFirst(app);
    app.clock.set(minutesAfter(firstDue, 2));

    await leave(app, fired.id);
    await settle();

    expect(app.notifier.last().closed).toBe(true);
    expect(app.notifier.open()).toEqual([]);
  });

  test('missed after a long sleep (FR-5)', async () => {
    const app = await open();
    await fireFirst(app);
    app.clock.advance(90 * MINUTE);

    await app.reminders.wake(90 * MINUTE);
    await settle();

    expect(app.notifier.last().closed).toBe(true);
  });

  test('a short sleep leaves it open', async () => {
    const app = await open();
    await fireFirst(app);
    app.clock.advance(5 * MINUTE);

    await app.reminders.wake(5 * MINUTE);
    await settle();

    expect(app.notifier.last().open).toBe(true);
  });

  test('resolving a missed reminder leaves the open one notified (FR-28, A4)', async () => {
    const earlier = reminder({
      scheduledFor: '2026-11-19T07:00:00.000Z',
      fireTime: '2026-11-19T07:00:00.000Z',
      status: 'missed',
      missedAt: '2026-11-19T07:20:00.000Z',
    });
    const app = await open({
      data: dataFile({ exercises: [pushUps, pullUps], reminders: [earlier] }),
    });
    await fireFirst(app);

    await app.reminders.skip(earlier.id);
    await settle();

    expect(app.notifier.last().open).toBe(true);
  });

  test('at most one notification is open at any time, across fire, snooze, re-fire, pause and resume', async () => {
    const app = await open();
    const openCounts: number[] = [];
    const fired = await fireFirst(app);
    openCounts.push(app.notifier.open().length);
    await app.reminders.snooze(fired.id);
    openCounts.push(app.notifier.open().length);
    await tickAt(app, minutesAfter(firstDue, 10));
    await settle();
    openCounts.push(app.notifier.open().length);
    await pauseFor(app, 30);
    await settle();
    openCounts.push(app.notifier.open().length);
    app.clock.set(minutesAfter(firstDue, 15));
    await resume(app);
    await settle();
    openCounts.push(app.notifier.open().length);

    expect(openCounts).toEqual([1, 0, 1, 0, 1]);
  });
});

describe('pause and resume (GH-4 AC 15, FR-4)', () => {
  test('a pause closes the open notification at once', async () => {
    const app = await open();
    await fireFirst(app);

    await pauseFor(app, 30);
    await settle();

    expect(app.notifier.last().closed).toBe(true);
  });

  test('while paused a due reminder shows nothing and plays nothing', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 50));
    await pauseFor(app, 60);

    await tickAt(app, firstDue);
    await tickAt(app, minutesAfter(firstDue, 30));
    await settle();

    expect(app.notifier.shown).toEqual([]);
    expect(app.sound.plays).toBe(0);
  });

  test('a resume re-fires the open pending reminder with a new notification and sound', async () => {
    const app = await open();
    await fireFirst(app);
    await pauseFor(app, 30);
    app.clock.set(minutesAfter(firstDue, 10));

    await resume(app);
    await settle();

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
    expect(app.notifier.last().notice).toEqual({
      suggestion: { exerciseName: 'Push-ups', amount: 15, unit: 'reps' },
      snoozeMinutes: 10,
    });
    expect(app.sound.plays).toBe(2);
  });

  test('reaching until re-fires the open pending reminder with a new notification and sound', async () => {
    const app = await open();
    await fireFirst(app);
    await pauseFor(app, 30);

    await tickAt(app, minutesAfter(firstDue, 30));
    await settle();

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
    expect(app.sound.plays).toBe(2);
  });

  test('a snoozed reminder whose snoozedUntil passed during the pause fires at resume', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.snooze(fired.id);
    await pauseFor(app, 30);
    app.clock.set(minutesAfter(firstDue, 20));

    await resume(app);
    await settle();

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
    expect(app.sound.plays).toBe(2);
  });

  test('a snoozed reminder whose snoozedUntil is still ahead does not fire at resume', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await app.reminders.snooze(fired.id);
    await pauseFor(app, 30);
    app.clock.set(minutesAfter(firstDue, 5));

    await resume(app);
    await settle();

    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.plays).toBe(1);
  });

  test('a resume with no open reminder shows nothing', async () => {
    const app = await open();
    await pauseFor(app, 30);
    app.clock.set(minutesAfter(sessionStart, 10));

    await resume(app);
    await settle();

    expect(app.notifier.shown).toEqual([]);
    expect(app.sound.plays).toBe(0);
  });
});

// GH-8 (FR-12, FR-28, SPEC §5 lifecycle, SR-13): a pending reminder nags
// every nagRepeatMinutes, up to maxNags times, then becomes missed. With
// testConfig a reminder fired at firstDue nags at +5, +10 and +15 minutes and
// becomes missed at +20.

const NAG_MINUTES = testConfig.nagRepeatMinutes;
const TICK_BEFORE = SCHEDULER_TICK_MS;

function justBefore(time: Date): Date {
  return new Date(time.getTime() - TICK_BEFORE);
}

// Ticks at firstDue + each of the minutes, in order.
async function tickMinutes(
  app: TestApp,
  minutes: readonly number[],
): Promise<void> {
  for (const minute of minutes) {
    await tickAt(app, minutesAfter(firstDue, minute));
  }
  await settle();
}

async function storedOpen(app: TestApp, id: string): Promise<Reminder> {
  await app.repository.settled();
  return storedReminder(app, id);
}

describe('when a nag is due (GH-8 AC 1, FR-12, FR-28)', () => {
  test('no nag before nagRepeatMinutes after firedAt', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    await tickAt(app, justBefore(minutesAfter(firstDue, NAG_MINUTES)));
    await settle();

    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('the first nag comes nagRepeatMinutes after firedAt', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    await tickMinutes(app, [NAG_MINUTES]);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.nagCount).toBe(1);
  });

  test('later nags come nagRepeatMinutes after the last nag, up to maxNags', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    await tickMinutes(app, [5, 9.75]);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
    await tickMinutes(app, [10]);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(2);
    await tickMinutes(app, [14.75]);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(2);
    await tickMinutes(app, [15]);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.nagCount).toBe(3);
    expect(app.sound.nagPlays).toBe(3);
  });

  test('a nag found late by a tick counts the next one from its own time, not from the due time', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    await tickMinutes(app, [7]);
    await tickMinutes(app, [11.75]);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
    await tickMinutes(app, [12]);

    expect((await storedOpen(app, fired.id)).nagCount).toBe(2);
  });

  test('a tick on which several nags would have been due nags once', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    await tickMinutes(app, [14]);

    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
    expect(app.sound.nagPlays).toBe(1);
  });

  test('follows nagRepeatMinutes from the config', async () => {
    const app = await open({ config: { ...testConfig, nagRepeatMinutes: 12 } });
    const fired = await fireFirst(app);

    await tickMinutes(app, [5, 11.75]);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);
    await tickMinutes(app, [12]);

    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
  });

  test('a nagRepeatMinutes change while it is open does not move its nags', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    app.setConfig({ ...testConfig, nagRepeatMinutes: 30 });

    await tickMinutes(app, [NAG_MINUTES]);

    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
  });

  test('a maxNags change while it is open does not change how often it nags', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    app.setConfig({ ...testConfig, maxNags: 1 });

    await tickMinutes(app, [5, 10, 15]);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.nagCount).toBe(3);
  });

  test('the next reminder nags with the changed values', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    app.setConfig({ ...testConfig, nagRepeatMinutes: 30 });
    await app.reminders.skip(fired.id);
    const next = minutesAfter(firstDue, 60);
    await tickAt(app, next);
    const second = await openReminder(app);

    await tickAt(app, minutesAfter(next, NAG_MINUTES));
    expect((await storedOpen(app, second.id)).nagCount).toBe(0);
    await tickAt(app, minutesAfter(next, 30));

    expect((await storedOpen(app, second.id)).nagCount).toBe(1);
  });

  test('after a snooze re-fire the first nag counts from the re-fire, not from fireTime (FR-28 example)', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    app.clock.set(minutesAfter(firstDue, 2));
    await app.reminders.snooze(fired.id);
    const refire = minutesAfter(firstDue, 12);
    await tickAt(app, refire);

    await tickAt(app, justBefore(minutesAfter(refire, NAG_MINUTES)));
    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);
    await tickAt(app, minutesAfter(refire, NAG_MINUTES));

    const stored = await storedOpen(app, fired.id);
    expect(instant(stored.fireTime)).toBe(firstDue.getTime());
    expect(stored.nagCount).toBe(1);
  });
});

describe('a nag (GH-8 AC 2, FR-12, SPEC §5, SR-13)', () => {
  test('closes the open notification and shows a new one with the texts of the first fire', async () => {
    const app = await open();
    await fireFirst(app);
    const first = app.notifier.last();

    await tickMinutes(app, [NAG_MINUTES]);

    expect(first.closed).toBe(true);
    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
    expect(app.notifier.last().notice).toEqual(first.notice);
  });

  test('plays the nag sound once, not the reminder sound', async () => {
    const app = await open();
    await fireFirst(app);

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.sound.nagPlays).toBe(1);
    expect(app.sound.plays).toBe(1);
  });

  test('keeps the snoozeMinutes the reminder fired with, not a changed config (FR-28)', async () => {
    const app = await open();
    await fireFirst(app);
    app.setConfig({ ...testConfig, snoozeMinutes: 25 });

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().notice.snoozeMinutes).toBe(10);
  });

  test('without a usable suggestion shows no Done: the exercise was archived since the fire (A23)', async () => {
    const app = await open();
    await fireFirst(app);
    await changeExercise(app, (exercises) =>
      exercises.map((stored) =>
        stored.id === pushUps.id ? { ...stored, active: false } : stored,
      ),
    );

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.notifier.last().notice).toEqual({
      suggestion: undefined,
      snoozeMinutes: 10,
    });
  });

  test('a reminder without a suggestion nags without one', async () => {
    const app = await open({ data: dataFile() });
    await fireFirst(app);

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().notice).toEqual({
      suggestion: undefined,
      snoozeMinutes: 10,
    });
  });

  test('increments nagCount by 1 in one storage write and changes nothing else', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const before = await storedOpen(app, fired.id);
    const update = vi.spyOn(app.repository, 'update');

    await tickMinutes(app, [NAG_MINUTES]);

    expect(update).toHaveBeenCalledTimes(1);
    expect(await storedOpen(app, fired.id)).toEqual({
      ...before,
      nagCount: 1,
    });
  });

  test('at most one notification is open at any time across the nags', async () => {
    const app = await open();
    const openCounts: number[] = [];
    await fireFirst(app);
    openCounts.push(app.notifier.open().length);

    for (const minute of [5, 10, 15]) {
      await tickMinutes(app, [minute]);
      openCounts.push(app.notifier.open().length);
    }

    expect(openCounts).toEqual([1, 1, 1, 1]);
    expect(app.notifier.shown).toHaveLength(4);
  });

  test('closes the old notification before it shows the new one', async () => {
    const app = await open();
    await fireFirst(app);

    await tickMinutes(app, [5, 10, 15]);

    expect(app.notifier.openAtShow).toEqual([0, 0, 0, 0]);
  });

  test('an action chosen on the nag notification acts on the reminder', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [NAG_MINUTES]);
    expect(app.notifier.shown).toHaveLength(2);

    app.notifier.last().finish('skip');
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('skipped');
  });

  test('an action from the notification a nag replaced changes nothing', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const replaced = app.notifier.last();
    await tickMinutes(app, [NAG_MINUTES]);

    replaced.finish('done');
    await outcomeHandled(app);

    expect((await storedReminder(app, fired.id)).status).toBe('pending');
    expect((await app.stored()).entries).toEqual([]);
  });
});

describe('a notification gone without a resolution is shown again by the next nag (GH-8 AC 3)', () => {
  test('after a dismissal', async () => {
    const app = await open();
    await fireFirst(app);
    app.notifier.last().finish();
    await outcomeHandled(app);

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
    expect(app.sound.nagPlays).toBe(1);
  });

  test('after a Done from the notification that failed, without the Done button (A23)', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await changeExercise(app, (exercises) =>
      exercises.map((stored) =>
        stored.id === pushUps.id ? { ...stored, active: false } : stored,
      ),
    );
    app.notifier.last().finish('done');
    await outcomeHandled(app);
    expect((await storedReminder(app, fired.id)).status).toBe('pending');

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
    expect(app.notifier.last().notice.suggestion).toBeUndefined();
  });

  test('after a body click with no tab connected', async () => {
    const app = await open();
    await fireFirst(app);
    app.notifier.last().finish('default');
    await outcomeHandled(app);
    expect(app.notifier.noTabHints).toBe(1);

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.last().open).toBe(true);
  });

  test('after a notification that never reached the screen', async () => {
    const app = await open();
    await fireFirst(app);
    app.notifier.last().failToShow();
    await outcomeHandled(app);

    await tickMinutes(app, [NAG_MINUTES]);

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.sound.nagPlays).toBe(1);
  });
});

describe('after the last nag the reminder becomes missed (GH-8 AC 4, FR-12, FR-2)', () => {
  const missedTime = minutesAfter(firstDue, 4 * NAG_MINUTES);

  async function nagToTheEnd(app: TestApp): Promise<Reminder> {
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10, 15]);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(3);
    return fired;
  }

  test('stays pending until nagRepeatMinutes after the last nag', async () => {
    const app = await open();
    const fired = await nagToTheEnd(app);

    await tickAt(app, justBefore(missedTime));

    expect((await storedOpen(app, fired.id)).status).toBe('pending');
  });

  test('becomes missed with missedAt now, keeping its other fields', async () => {
    const app = await open();
    const fired = await nagToTheEnd(app);
    const before = await storedOpen(app, fired.id);

    await tickAt(app, missedTime);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(missedTime.getTime());
    expect({ ...stored, missedAt: undefined }).toEqual({
      ...before,
      status: 'missed',
    });
  });

  test('closes its notification, shows none and plays no sound', async () => {
    const app = await open();
    await nagToTheEnd(app);

    await tickAt(app, missedTime);
    await settle();

    expect(app.notifier.open()).toEqual([]);
    expect(app.notifier.last().closed).toBe(true);
    expect(app.notifier.shown).toHaveLength(4);
    expect(app.sound.nagPlays).toBe(3);
    expect(app.sound.plays).toBe(1);
  });

  test('a missed found late by a tick has missedAt the tick time', async () => {
    const app = await open();
    const fired = await nagToTheEnd(app);
    const late = minutesAfter(firstDue, 27);

    await tickAt(app, late);

    expect(instant((await storedOpen(app, fired.id)).missedAt)).toBe(
      late.getTime(),
    );
  });

  test('the next reminder is due missedAt + intervalMinutes', async () => {
    const app = await open();
    await nagToTheEnd(app);
    await tickAt(app, missedTime);

    const state = await app.state();
    expect(state.openReminder).toBeNull();
    expect(instant(state.nextDueAt ?? undefined)).toBe(
      minutesAfter(missedTime, 60).getTime(),
    );

    await tickAt(app, justBefore(minutesAfter(missedTime, 60)));
    expect((await app.stored()).reminders).toHaveLength(1);
    await tickAt(app, minutesAfter(missedTime, 60));
    expect((await app.stored()).reminders).toHaveLength(2);
  });

  test('with maxNags 0 it becomes missed nagRepeatMinutes after firedAt, without a nag', async () => {
    const app = await open({ config: { ...testConfig, maxNags: 0 } });
    const fired = await fireFirst(app);

    await tickAt(app, justBefore(minutesAfter(firstDue, NAG_MINUTES)));
    expect((await storedOpen(app, fired.id)).status).toBe('pending');
    await tickAt(app, minutesAfter(firstDue, NAG_MINUTES));
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(stored.nagCount).toBe(0);
    expect(instant(stored.missedAt)).toBe(
      minutesAfter(firstDue, NAG_MINUTES).getTime(),
    );
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.notifier.open()).toEqual([]);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('a missed reminder takes no further step on later ticks', async () => {
    const app = await open();
    const fired = await nagToTheEnd(app);
    await tickAt(app, missedTime);
    const missedReminder = await storedOpen(app, fired.id);

    await tickAt(app, minutesAfter(missedTime, 5));
    await tickAt(app, minutesAfter(missedTime, 30));
    await settle();

    expect(await storedOpen(app, fired.id)).toEqual(missedReminder);
    expect(app.notifier.shown).toHaveLength(4);
  });
});

describe('only pending reminders nag (GH-8 AC 5, FR-28)', () => {
  test('a snoozed reminder neither nags nor becomes missed while snoozed', async () => {
    const app = await open({ config: { ...testConfig, snoozeMinutes: 60 } });
    const fired = await fireFirst(app);
    app.clock.set(minutesAfter(firstDue, 1));
    await app.reminders.snooze(fired.id);

    await tickMinutes(app, [6, 11, 16, 21, 30, 45, 60.75]);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('snoozed');
    expect(stored.nagCount).toBe(0);
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('a deferred reminder neither nags nor becomes missed', async () => {
    const deferred = reminder({
      scheduledFor: '2026-11-19T07:30:00.000Z',
      fireTime: '2026-11-19T07:30:00.000Z',
      firedAt: '2026-11-19T07:30:00.000Z',
      status: 'deferred',
      deferredBecause: 'meeting',
    });
    const app = await open({
      data: dataFile({ exercises: [pushUps], reminders: [deferred] }),
    });

    for (const minute of [5, 10, 15, 20, 25, 40]) {
      await tickAt(app, minutesAfter(sessionStart, minute));
    }
    await settle();

    expect(await storedOpen(app, deferred.id)).toEqual(deferred);
    expect(app.notifier.shown).toEqual([]);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('a snooze re-fire resets nagCount to 0 and nags from the re-fire', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10]);
    app.clock.set(minutesAfter(firstDue, 11));
    await app.reminders.snooze(fired.id);
    const refire = minutesAfter(firstDue, 21);
    await tickAt(app, refire);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);

    for (const minute of [5, 10, 15]) {
      await tickAt(app, minutesAfter(refire, minute));
    }
    expect((await storedOpen(app, fired.id)).status).toBe('pending');
    expect((await storedOpen(app, fired.id)).nagCount).toBe(3);
    await tickAt(app, minutesAfter(refire, 20));

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(minutesAfter(refire, 20).getTime());
  });
});

describe('nags and a pause (GH-8 AC 6, FR-4)', () => {
  test('while paused a pending reminder neither nags nor becomes missed', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    app.clock.set(minutesAfter(firstDue, 1));
    await pauseFor(app, 60);

    await tickMinutes(app, [5, 10, 15, 20, 25, 40, 60.75]);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.nagCount).toBe(0);
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('a pause after nags keeps the reminder pending past its missed time', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10, 15]);
    app.clock.set(minutesAfter(firstDue, 16));
    await pauseFor(app, 30);

    await tickMinutes(app, [20, 30, 45.75]);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.nagCount).toBe(3);
  });

  test('after a manual resume the nags count from the re-fire, with nagCount reset', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10]);
    app.clock.set(minutesAfter(firstDue, 11));
    await pauseFor(app, 60);
    const resumedAt = minutesAfter(firstDue, 30);
    app.clock.set(resumedAt);
    await resume(app);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);

    await tickAt(app, justBefore(minutesAfter(resumedAt, NAG_MINUTES)));
    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);
    await tickAt(app, minutesAfter(resumedAt, NAG_MINUTES));

    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
  });

  test('after the resume at until the nags count from the re-fire', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    app.clock.set(minutesAfter(firstDue, 1));
    await pauseFor(app, 30);
    const until = minutesAfter(firstDue, 31);
    await tickAt(app, until);

    await tickAt(app, justBefore(minutesAfter(until, NAG_MINUTES)));
    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);
    await tickAt(app, minutesAfter(until, NAG_MINUTES));

    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
  });
});

// GH-8 AC 7 (amended to SPEC §4.1 timing): the missed time is when the
// reminder would have become missed with no gap, the later of firedAt and its
// last nag plus nagRepeatMinutes for each nag left and once more.
describe('nags after a short sleep (GH-8 AC 7, FR-5, SPEC §4.1 timing)', () => {
  async function sleepUntil(app: TestApp, wakeAt: Date): Promise<void> {
    const slept = wakeAt.getTime() - app.clock.now().getTime();
    app.clock.set(wakeAt);
    await app.reminders.wake(slept);
    await settle();
  }

  test('a sleep across several nag times but not the missed time nags once on wake', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    await sleepUntil(app, minutesAfter(firstDue, 17));

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.nagCount).toBe(1);
    expect(app.notifier.shown).toHaveLength(2);
    expect(app.sound.nagPlays).toBe(1);
  });

  test('later nags count from the wake nag', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const wakeAt = minutesAfter(firstDue, 17);
    await sleepUntil(app, wakeAt);

    await tickAt(app, justBefore(minutesAfter(wakeAt, NAG_MINUTES)));
    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
    await tickAt(app, minutesAfter(wakeAt, NAG_MINUTES));

    expect((await storedOpen(app, fired.id)).nagCount).toBe(2);
  });

  test('when the wake nag is the last one, the missed step counts from it', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10]);
    const wakeAt = minutesAfter(firstDue, 19);
    await sleepUntil(app, wakeAt);
    expect((await storedOpen(app, fired.id)).nagCount).toBe(3);

    await tickAt(app, justBefore(minutesAfter(wakeAt, NAG_MINUTES)));
    expect((await storedOpen(app, fired.id)).status).toBe('pending');
    await tickAt(app, minutesAfter(wakeAt, NAG_MINUTES));

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(
      minutesAfter(wakeAt, NAG_MINUTES).getTime(),
    );
  });

  test('the missed time counts from the last nag, not from firedAt', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    // A late tick: the first nag comes at +8, so the missed time is +23.
    await tickMinutes(app, [8]);

    await sleepUntil(app, minutesAfter(firstDue, 21));

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.nagCount).toBe(2);
  });

  test('a sleep across the missed time of a never-nagged reminder marks it missed without a nag', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const wakeAt = minutesAfter(firstDue, 30);

    await sleepUntil(app, wakeAt);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(wakeAt.getTime());
    expect(stored.nagCount).toBe(0);
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.notifier.open()).toEqual([]);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('a sleep across the missed time of a reminder with nags left marks it missed without a nag', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10]);
    const wakeAt = minutesAfter(firstDue, 40);

    await sleepUntil(app, wakeAt);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(wakeAt.getTime());
    expect(stored.nagCount).toBe(2);
    expect(app.notifier.shown).toHaveLength(3);
    expect(app.notifier.open()).toEqual([]);
    expect(app.notifier.last().closed).toBe(true);
    expect(app.sound.nagPlays).toBe(2);
  });

  test('after a missed marking on wake the next reminder is due wake + intervalMinutes', async () => {
    const app = await open();
    await fireFirst(app);
    const wakeAt = minutesAfter(firstDue, 30);

    await sleepUntil(app, wakeAt);

    const state = await app.state();
    expect(state.openReminder).toBeNull();
    expect(instant(state.nextDueAt ?? undefined)).toBe(
      minutesAfter(wakeAt, 60).getTime(),
    );
  });

  test('with maxNags 0 a sleep across nagRepeatMinutes after firedAt marks it missed without a nag', async () => {
    const app = await open({ config: { ...testConfig, maxNags: 0 } });
    const fired = await fireFirst(app);
    const wakeAt = minutesAfter(firstDue, 12);

    await sleepUntil(app, wakeAt);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(wakeAt.getTime());
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('a reminder that nagged maxNags times becomes missed on wake, missedAt the wake time', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10, 15]);
    const wakeAt = minutesAfter(firstDue, 50);

    await sleepUntil(app, wakeAt);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(wakeAt.getTime());
    expect(instant((await app.state()).nextDueAt ?? undefined)).toBe(
      minutesAfter(wakeAt, 60).getTime(),
    );
  });

  test('a sleep whose wake comes before the next nag time takes no step', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    await sleepUntil(app, minutesAfter(firstDue, 4));

    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);
    expect(app.notifier.shown).toHaveLength(1);
  });
});

describe('events of nags and missed (GH-8 AC 8, SPEC §7)', () => {
  const streams: EventStream[] = [];

  afterEach(async () => {
    for (const stream of streams.splice(0)) await stream.close();
  });

  async function tab(app: TestApp): Promise<EventStream> {
    const stream = await connectTab(app);
    streams.push(stream);
    return stream;
  }

  test('a nag sends state with the nagged open reminder and changed: reminders', async () => {
    const app = await open();
    await fireFirst(app);
    const stream = await tab(app);

    await tickMinutes(app, [NAG_MINUTES]);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toEqual(['reminders']);
    const sent = stateEvents(events);
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.openReminder?.nagCount).toBe(1);
  });

  test('marking missed sends state without the open reminder and changed: reminders', async () => {
    const app = await open();
    await fireFirst(app);
    await tickMinutes(app, [5, 10, 15]);
    const stream = await tab(app);

    await tickMinutes(app, [20]);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toEqual(['reminders']);
    const sent = stateEvents(events);
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.openReminder).toBeNull();
    expect(instant(sent.at(-1)?.nextDueAt ?? undefined)).toBe(
      minutesAfter(firstDue, 80).getTime(),
    );
  });

  test('a tick before a nag is due sends nothing', async () => {
    const app = await open();
    await fireFirst(app);
    const stream = await tab(app);

    await tickAt(app, justBefore(minutesAfter(firstDue, NAG_MINUTES)));
    await settle();

    expect(await stream.eventsSoFar()).toEqual([]);
  });
});

describe('a nag or missed write that fails (GH-8 AC 9, SPEC §3.5)', () => {
  test.skipIf(process.getuid?.() === 0)(
    'a failed nag leaves the reminder unchanged, shows nothing and plays nothing',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await app.makeReadOnly();

      await expect(
        tickAt(app, minutesAfter(firstDue, NAG_MINUTES)),
      ).resolves.toBeUndefined();
      await settle();

      const state = await app.state();
      expect(state.openReminder?.status).toBe('pending');
      expect(state.openReminder?.nagCount).toBe(0);
      expect(state.warnings.map(({ code }) => code)).toEqual([
        'storage_write_failed',
      ]);
      expect((await storedReminder(app, fired.id)).nagCount).toBe(0);
      expect(app.notifier.shown).toHaveLength(1);
      expect(app.sound.nagPlays).toBe(0);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a failed nag is logged with the reminder id and no exercise data (SR-19)',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await app.makeReadOnly();
      const linesBefore = app.logger.lines.length;

      await tickAt(app, minutesAfter(firstDue, NAG_MINUTES));
      await settle();

      const logged = app.logger.lines.slice(linesBefore);
      expect(logged.some(({ message }) => message.includes(fired.id))).toBe(
        true,
      );
      expect(
        logged.filter(({ message }) =>
          /Push-ups|starting amount/.test(message),
        ),
      ).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a failed nag is retried on a later tick once the write succeeds',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await app.makeReadOnly();
      await tickMinutes(app, [NAG_MINUTES]);
      await app.makeWritable();

      await tickAt(app, minutesAfter(firstDue, NAG_MINUTES + 0.25));
      await settle();

      expect((await storedReminder(app, fired.id)).nagCount).toBe(1);
      expect(app.notifier.shown).toHaveLength(2);
      expect(app.notifier.last().open).toBe(true);
      expect(app.sound.nagPlays).toBe(1);
      expect((await app.state()).warnings).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a failed missed write leaves the reminder pending with no next due time',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await tickMinutes(app, [5, 10, 15]);
      await app.makeReadOnly();

      await tickMinutes(app, [20]);

      const state = await app.state();
      expect(state.openReminder?.status).toBe('pending');
      expect(state.openReminder?.nagCount).toBe(3);
      expect(state.nextDueAt).toBeNull();
      expect((await storedReminder(app, fired.id)).status).toBe('pending');
      expect(app.sound.nagPlays).toBe(3);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a failed missed write is retried on a later tick, with missedAt the time it succeeds',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await tickMinutes(app, [5, 10, 15]);
      await app.makeReadOnly();
      await tickMinutes(app, [20]);
      await app.makeWritable();
      const retry = minutesAfter(firstDue, 20.25);

      await tickAt(app, retry);
      await settle();

      const stored = await storedReminder(app, fired.id);
      expect(stored.status).toBe('missed');
      expect(instant(stored.missedAt)).toBe(retry.getTime());
      expect(app.notifier.open()).toEqual([]);
      expect(app.sound.nagPlays).toBe(3);
    },
  );

  // Amended AC 9 (review minor 2): a write that keeps failing is logged once,
  // not on every tick, until a write succeeds again.
  function linesAboutSince(app: TestApp, from: number, id: string): number {
    return app.logger.lines
      .slice(from)
      .filter(({ message }) => message.includes(id)).length;
  }

  test.skipIf(process.getuid?.() === 0)(
    'a nag write that keeps failing is logged once, not on every retry',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await app.makeReadOnly();
      const linesBefore = app.logger.lines.length;

      await tickMinutes(app, [NAG_MINUTES]);
      expect(linesAboutSince(app, linesBefore, fired.id)).toBe(1);
      await tickMinutes(app, [5.25, 5.5, 5.75, 10, 15]);

      expect(linesAboutSince(app, linesBefore, fired.id)).toBe(1);
      expect((await storedReminder(app, fired.id)).nagCount).toBe(0);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a missed write that keeps failing is logged once, not on every retry',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await tickMinutes(app, [5, 10, 15]);
      await app.makeReadOnly();
      const linesBefore = app.logger.lines.length;

      await tickMinutes(app, [20]);
      expect(linesAboutSince(app, linesBefore, fired.id)).toBe(1);
      await tickMinutes(app, [20.25, 20.5, 25, 40]);

      expect(linesAboutSince(app, linesBefore, fired.id)).toBe(1);
      expect((await storedReminder(app, fired.id)).status).toBe('pending');
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'after a nag write succeeds again, a new failure is logged again',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await app.makeReadOnly();
      await tickMinutes(app, [NAG_MINUTES, 5.25]);
      await app.makeWritable();
      await tickMinutes(app, [5.5]);
      expect((await storedReminder(app, fired.id)).nagCount).toBe(1);
      await app.makeReadOnly();
      const linesBefore = app.logger.lines.length;

      await tickMinutes(app, [10.5]);
      expect(linesAboutSince(app, linesBefore, fired.id)).toBe(1);
      await tickMinutes(app, [10.75, 11]);

      expect(linesAboutSince(app, linesBefore, fired.id)).toBe(1);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'after a nag write succeeds again, a failed missed write is logged again',
    async () => {
      const app = await open();
      const fired = await fireFirst(app);
      await tickMinutes(app, [5, 10]);
      await app.makeReadOnly();
      await tickMinutes(app, [15, 15.25]);
      await app.makeWritable();
      await tickMinutes(app, [15.5]);
      expect((await storedReminder(app, fired.id)).nagCount).toBe(3);
      await app.makeReadOnly();
      const linesBefore = app.logger.lines.length;

      await tickMinutes(app, [20.5]);

      expect(linesAboutSince(app, linesBefore, fired.id)).toBe(1);
      expect((await storedReminder(app, fired.id)).status).toBe('pending');
    },
  );
});

describe('log lines of nags and missed (GH-8 AC 10, SR-19)', () => {
  function linesAbout(app: TestApp, from: number, id: string) {
    return app.logger.lines
      .slice(from)
      .filter(({ message }) => message.includes(id));
  }

  test('each nag logs one info line with the reminder id and the nag number', async () => {
    const app = await open();
    const fired = await fireFirst(app);

    for (const nag of [1, 2, 3]) {
      const from = app.logger.lines.length;
      await tickMinutes(app, [nag * NAG_MINUTES]);
      const logged = app.logger.lines.slice(from);
      expect(
        logged.map(({ level }) => level),
        `nag ${String(nag)}`,
      ).toEqual(['info']);
      expect(logged[0]?.message).toContain(fired.id);
      expect(logged[0]?.message).toContain(`nag ${String(nag)}`);
    }
  });

  test('a missed reminder logs one info line with its id', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    await tickMinutes(app, [5, 10, 15]);
    const from = app.logger.lines.length;

    await tickMinutes(app, [20]);

    const logged = app.logger.lines.slice(from);
    expect(logged.map(({ level }) => level)).toEqual(['info']);
    expect(logged[0]?.message).toContain(fired.id);
    expect(logged[0]?.message).toContain('missed');
  });

  test('nag and missed lines hold no exercise name, amount or suggestion reason', async () => {
    const app = await open();
    const fired = await fireFirst(app);
    const from = app.logger.lines.length;

    await tickMinutes(app, [5, 10, 15, 20]);

    const logged = linesAbout(app, from, fired.id);
    expect(logged).toHaveLength(4);
    for (const { message } of logged) {
      expect(message).not.toContain('Push-ups');
      expect(message).not.toContain('starting amount');
    }
  });
});

// GH-12 ACs 5–11 (SPEC §6, MR-1, MR-2, MR-6, MR-7, FR-4, FR-27, FR-28): the
// meeting state and the deferral. The mic source's checks reach the service
// through meetingCheck, at the fake clock's time; ticks are driven by hand.

const busyMic: MeetingCheck = { busy: true, reason: 'chrome' };
const freeMic: MeetingCheck = { busy: false };

// SPEC §3.2 defaults, set here so a changed default cannot move them.
const meetingConfig = {
  ...testConfig,
  nagRepeatMinutes: 5,
  maxNags: 3,
  meetings: {
    ...testConfig.meetings,
    resumeDelayMinutes: 2,
    mic: { ...testConfig.meetings.mic, releaseMinutes: 2 },
  },
};

function withMeetingTimes(
  releaseMinutes: number,
  resumeDelayMinutes: number,
): typeof meetingConfig {
  return {
    ...meetingConfig,
    meetings: {
      ...meetingConfig.meetings,
      resumeDelayMinutes,
      mic: { ...meetingConfig.meetings.mic, releaseMinutes },
    },
  };
}

// Minutes after the first reminder's due time.
function at(minutes: number): Date {
  return minutesAfter(firstDue, minutes);
}

const notInMeeting = { inMeeting: false, since: null, source: null };

async function meetingApp(options: TestAppOptions = {}): Promise<TestApp> {
  return open({ config: meetingConfig, ...options });
}

async function checkAt(
  app: TestApp,
  time: Date,
  check: MeetingCheck,
): Promise<void> {
  app.clock.set(time);
  await app.reminders.meetingCheck(check);
  await settle();
}

async function meetingOf(app: TestApp) {
  return (await app.state()).meeting;
}

async function expectInMeetingSince(app: TestApp, since: Date): Promise<void> {
  const meeting = await meetingOf(app);
  expect(meeting.inMeeting).toBe(true);
  expect(instant(meeting.since ?? undefined)).toBe(since.getTime());
  expect(meeting.source).toBe('mic');
}

// A reminder fired at firstDue, then deferred by a meeting starting at +1.
async function deferredByMeeting(app: TestApp): Promise<Reminder> {
  const fired = await fireFirst(app);
  await checkAt(app, at(1), busyMic);
  return fired;
}

function infoLinesFrom(app: TestApp, from: number): string[] {
  return app.logger.lines
    .slice(from)
    .filter(({ level }) => level === 'info')
    .map(({ message }) => message);
}

describe('the meeting state (GH-12 AC 5, MR-2, SPEC §6)', () => {
  test('without a busy check the daemon is not in a meeting', async () => {
    const app = await meetingApp();

    expect(await meetingOf(app)).toEqual(notInMeeting);
  });

  test('a free check starts no meeting', async () => {
    const app = await meetingApp();

    await checkAt(app, at(-30), freeMic);

    expect(await meetingOf(app)).toEqual(notInMeeting);
  });

  test('the first busy check starts a meeting, since that check, source mic', async () => {
    const app = await meetingApp();

    await checkAt(app, at(-30), busyMic);

    await expectInMeetingSince(app, at(-30));
  });

  test('later busy checks keep since at the first busy check', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-30), busyMic);

    await checkAt(app, at(-29.5), busyMic);
    await checkAt(app, at(-29), busyMic);

    await expectInMeetingSince(app, at(-30));
  });

  test('the meeting goes on through the release time, since unchanged', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-30), busyMic);
    await checkAt(app, at(-20), freeMic);

    await tickAt(app, minutesAfter(at(-20), 2 - 0.25));

    await expectInMeetingSince(app, at(-30));
  });

  test('the meeting ends once the mic has been free for releaseMinutes', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-30), busyMic);
    await checkAt(app, at(-20), freeMic);
    await checkAt(app, at(-19.5), freeMic);

    await tickAt(app, at(-18));

    expect(await meetingOf(app)).toEqual(notInMeeting);
  });

  test('a busy check during the release time keeps the meeting; the release counts from the next free check', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-30), busyMic);
    await checkAt(app, at(-20), freeMic);
    await checkAt(app, at(-19), busyMic);
    await checkAt(app, at(-18.5), freeMic);

    await tickAt(app, at(-18));
    await expectInMeetingSince(app, at(-30));
    await tickAt(app, minutesAfter(at(-18.5), 2 - 0.25));
    await expectInMeetingSince(app, at(-30));
    await tickAt(app, minutesAfter(at(-18.5), 2));

    expect(await meetingOf(app)).toEqual(notInMeeting);
  });

  test('with releaseMinutes 0 the first free check ends the meeting', async () => {
    const app = await meetingApp({ config: withMeetingTimes(0, 2) });
    await checkAt(app, at(-30), busyMic);

    await checkAt(app, at(-20), freeMic);

    expect(await meetingOf(app)).toEqual(notInMeeting);
  });

  test('a meeting after one that ended has its own since', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-40), busyMic);
    await checkAt(app, at(-35), freeMic);
    await tickAt(app, at(-33));

    await checkAt(app, at(-30), busyMic);

    await expectInMeetingSince(app, at(-30));
  });

  test('the meeting state does not change the next due time', async () => {
    const app = await meetingApp();

    await checkAt(app, at(-30), busyMic);

    expect(await nextDue(app)).toBe(firstDue.getTime());
  });
});

describe('a reminder that comes due during a meeting (GH-12 AC 6, MR-1)', () => {
  test('is created deferred because of the meeting, with fireTime its scheduledFor and no firedAt', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);

    await tickAt(app, at(0.25));
    await settle();

    const [created] = (await app.stored()).reminders;
    expect(created?.status).toBe('deferred');
    expect(created?.deferredBecause).toBe('meeting');
    expect(instant(created?.scheduledFor)).toBe(firstDue.getTime());
    expect(instant(created?.fireTime)).toBe(firstDue.getTime());
    expect(created?.firedAt).toBeUndefined();
    expect(created?.nagCount).toBe(0);
  });

  test('shows no notification and plays no sound', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);

    await tickAt(app, firstDue);
    await settle();

    expect(app.notifier.shown).toEqual([]);
    expect(app.sound.plays).toBe(0);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('carries its suggestion (A24)', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);

    await tickAt(app, firstDue);

    const [created] = (await app.stored()).reminders;
    expect(created?.suggestion?.exerciseId).toBe(pushUps.id);
  });

  test('is the open reminder in the state', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);

    await tickAt(app, firstDue);

    const state = await app.state();
    expect(state.openReminder?.status).toBe('deferred');
    expect(state.nextDueAt).toBeNull();
  });

  test('due during the release time is deferred too', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);
    await checkAt(app, at(-1), freeMic);

    await tickAt(app, firstDue);
    await settle();

    expect((await openReminder(app)).status).toBe('deferred');
    expect(app.notifier.shown).toEqual([]);
  });

  test('due after the meeting ended fires as usual', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-10), busyMic);
    await checkAt(app, at(-5), freeMic);
    await tickAt(app, at(-3));

    await tickAt(app, firstDue);
    await settle();

    expect((await openReminder(app)).status).toBe('pending');
    expect(app.notifier.shown).toHaveLength(1);
  });

  test('neither nags nor becomes missed while the meeting lasts', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);
    await tickAt(app, firstDue);

    for (let minute = 0.5; minute <= 180; minute += 0.5) {
      await checkAt(app, at(minute), busyMic);
      await tickAt(app, at(minute));
    }
    await settle();

    const stored = await openReminder(app);
    expect(stored.status).toBe('deferred');
    expect(stored.nagCount).toBe(0);
    expect(app.notifier.shown).toEqual([]);
    expect(app.sound.plays + app.sound.nagPlays).toBe(0);
  });

  test('is logged at info with its id', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);
    const from = app.logger.lines.length;

    await tickAt(app, firstDue);

    const created = await openReminder(app);
    expect(
      infoLinesFrom(app, from).filter((line) => line.includes(created.id)),
    ).toHaveLength(1);
  });
});

describe('a meeting starts while a reminder is pending (GH-12 AC 7, MR-6)', () => {
  test('the reminder becomes deferred because of the meeting; firedAt, fireTime and nagCount stay', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    await tickAt(app, at(5));
    const nagged = await storedOpen(app, fired.id);
    expect(nagged.nagCount).toBe(1);

    await checkAt(app, at(7), busyMic);

    expect(await storedOpen(app, fired.id)).toEqual({
      ...nagged,
      status: 'deferred',
      deferredBecause: 'meeting',
    });
  });

  test('its notification is closed', async () => {
    const app = await meetingApp();
    await fireFirst(app);
    const notification = app.notifier.last();

    await checkAt(app, at(1), busyMic);

    expect(notification.closed).toBe(true);
    expect(app.notifier.open()).toEqual([]);
  });

  test('nagging stops: no nag and no missed marking while deferred', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);

    for (let minute = 1.25; minute <= 60; minute += 0.25) {
      await tickAt(app, at(minute));
    }
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('deferred');
    expect(stored.nagCount).toBe(0);
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.nagPlays).toBe(0);
  });

  test('a snoozed reminder stays snoozed when a meeting starts', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await app.reminders.snooze(fired.id);

    await checkAt(app, at(2), busyMic);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('snoozed');
    expect(stored.deferredBecause).toBeUndefined();
  });

  test('the deferral is logged at info with the reminder id', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    const from = app.logger.lines.length;

    await checkAt(app, at(1), busyMic);

    expect(
      infoLinesFrom(app, from).filter((line) => line.includes(fired.id)),
    ).toHaveLength(1);
  });

  test('a deferred reminder can still be skipped', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);
    app.clock.set(at(2));

    const response = await app.send(`/api/reminders/${fired.id}/skip`, {
      method: 'POST',
      body: {},
    });

    expect(response.status).toBe(200);
    expect((await storedOpen(app, fired.id)).status).toBe('skipped');
  });
});

describe('a deferred reminder re-fires after the meeting (GH-12 AC 8, MR-2, MR-7, FR-28)', () => {
  // Busy at +1, free from +10: the meeting ends at +12, the re-fire is due
  // at +14.
  async function meetingEndedAt12(app: TestApp): Promise<Reminder> {
    const fired = await deferredByMeeting(app);
    await checkAt(app, at(10), freeMic);
    await tickAt(app, at(12));
    return fired;
  }

  test('not before resumeDelayMinutes after the meeting ended', async () => {
    const app = await meetingApp();
    const fired = await meetingEndedAt12(app);

    await tickAt(app, at(14 - 0.25));
    await settle();

    expect((await storedOpen(app, fired.id)).status).toBe('deferred');
    expect(app.notifier.shown).toHaveLength(1);
  });

  test('resumeDelayMinutes after the meeting ended it is pending again: firedAt now, nagCount 0, deferredBecause cleared, fireTime and scheduledFor kept', async () => {
    const app = await meetingApp();
    const fired = await meetingEndedAt12(app);
    await tickAt(app, at(5));

    await tickAt(app, at(14));

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(instant(stored.firedAt)).toBe(at(14).getTime());
    expect(stored.nagCount).toBe(0);
    expect(stored.deferredBecause).toBeUndefined();
    expect(stored.fireTime).toBe(fired.fireTime);
    expect(stored.scheduledFor).toBe(fired.scheduledFor);
    expect(stored.suggestion).toEqual(fired.suggestion);
  });

  test('the re-fire shows a new notification and plays the reminder sound', async () => {
    const app = await meetingApp();
    await meetingEndedAt12(app);

    await tickAt(app, at(14));
    await settle();

    expect(app.notifier.shown).toHaveLength(2);
    expect(app.notifier.open()).toEqual([app.notifier.last()]);
    expect(app.sound.plays).toBe(2);
  });

  test('a reminder created deferred fires for the first time at the re-fire', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);
    await tickAt(app, firstDue);
    await checkAt(app, at(10), freeMic);
    await tickAt(app, at(12));

    await tickAt(app, at(14));
    await settle();

    const stored = await openReminder(app);
    expect(stored.status).toBe('pending');
    expect(instant(stored.firedAt)).toBe(at(14).getTime());
    expect(instant(stored.fireTime)).toBe(firstDue.getTime());
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.plays).toBe(1);
  });

  test('by default it fires 4 minutes after the mic was released, also without a tick at the meeting end', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);
    await checkAt(app, at(10), freeMic);

    await tickAt(app, at(14));

    expect((await storedOpen(app, fired.id)).status).toBe('pending');
  });

  test('with releaseMinutes and resumeDelayMinutes 0 it fires at the first tick after the free check', async () => {
    const app = await meetingApp({ config: withMeetingTimes(0, 0) });
    const fired = await deferredByMeeting(app);
    await checkAt(app, at(10), freeMic);

    await tickAt(app, at(10.25));

    expect((await storedOpen(app, fired.id)).status).toBe('pending');
  });

  test('nags count from the re-fire, not from the first fire (FR-28)', async () => {
    const app = await meetingApp();
    const fired = await meetingEndedAt12(app);
    await tickAt(app, at(14));

    await tickAt(app, at(19 - 0.25));
    expect((await storedOpen(app, fired.id)).nagCount).toBe(0);
    await tickAt(app, at(19));
    await settle();

    expect((await storedOpen(app, fired.id)).nagCount).toBe(1);
    expect(app.sound.nagPlays).toBe(1);
  });

  test('a meeting that starts again before the re-fire keeps it deferred, until resumeDelayMinutes after that meeting', async () => {
    const app = await meetingApp();
    const fired = await meetingEndedAt12(app);
    await checkAt(app, at(13), busyMic);

    await tickAt(app, at(14));
    expect((await storedOpen(app, fired.id)).status).toBe('deferred');
    await checkAt(app, at(20), freeMic);
    await tickAt(app, at(22));
    await tickAt(app, at(24 - 0.25));
    expect((await storedOpen(app, fired.id)).status).toBe('deferred');
    await tickAt(app, at(24));
    await settle();

    expect((await storedOpen(app, fired.id)).status).toBe('pending');
    expect(app.notifier.shown).toHaveLength(2);
  });

  test('a snooze that ends during a meeting defers the reminder instead of firing (MR-7)', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await app.reminders.snooze(fired.id);
    await checkAt(app, at(5), busyMic);

    await tickAt(app, at(11));
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('deferred');
    expect(stored.deferredBecause).toBe('meeting');
    expect(stored.snoozedUntil).toBeUndefined();
    expect(stored.snoozeCount).toBe(1);
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.plays).toBe(1);
  });

  test('a snooze that ends during the release time defers the reminder too', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await app.reminders.snooze(fired.id);
    await checkAt(app, at(5), busyMic);
    await checkAt(app, at(10), freeMic);

    await tickAt(app, at(11));

    expect((await storedOpen(app, fired.id)).status).toBe('deferred');
  });

  test('a reminder a snooze deferred re-fires after the meeting', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await app.reminders.snooze(fired.id);
    await checkAt(app, at(5), busyMic);
    await tickAt(app, at(11));
    await checkAt(app, at(20), freeMic);

    await tickAt(app, at(24));
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(instant(stored.firedAt)).toBe(at(24).getTime());
    expect(app.notifier.shown).toHaveLength(2);
  });
});

describe('pause and meetings (GH-12 AC 9, FR-4, MR-7)', () => {
  test('meeting tracking goes on while paused', async () => {
    const app = await meetingApp();
    app.clock.set(at(-30));
    await pauseFor(app, 60);

    await checkAt(app, at(-20), busyMic);

    await expectInMeetingSince(app, at(-20));
    expect((await app.state()).pause).not.toBeNull();
  });

  test('a meeting ends while paused', async () => {
    const app = await meetingApp();
    app.clock.set(at(-30));
    await pauseFor(app, 60);
    await checkAt(app, at(-20), busyMic);
    await checkAt(app, at(-10), freeMic);

    await tickAt(app, at(-8));

    expect(await meetingOf(app)).toEqual(notInMeeting);
  });

  test('a meeting that starts while paused does not defer the pending reminder', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await pauseFor(app, 30);
    const from = app.logger.lines.length;

    await checkAt(app, at(2), busyMic);
    await tickAt(app, at(3));

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.deferredBecause).toBeUndefined();
    expect(
      infoLinesFrom(app, from).filter((line) => line.includes(fired.id)),
    ).toEqual([]);
  });

  test('at a manual resume during a meeting, the pending reminder is deferred instead of re-firing', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await pauseFor(app, 30);
    await checkAt(app, at(2), busyMic);
    app.clock.set(at(10));

    await resume(app);
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('deferred');
    expect(stored.deferredBecause).toBe('meeting');
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.plays).toBe(1);
  });

  test('at the resume at until during a meeting, the pending reminder is deferred', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await pauseFor(app, 30);
    await checkAt(app, at(2), busyMic);

    await tickAt(app, at(31));
    await settle();

    expect((await app.state()).pause).toBeNull();
    expect((await storedOpen(app, fired.id)).status).toBe('deferred');
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.sound.plays).toBe(1);
  });

  test('at resume during a meeting, a snoozed reminder whose snooze ran out during the pause is deferred', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await app.reminders.snooze(fired.id);
    app.clock.set(at(2));
    await pauseFor(app, 30);
    await checkAt(app, at(3), busyMic);
    app.clock.set(at(20));

    await resume(app);
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('deferred');
    expect(stored.snoozedUntil).toBeUndefined();
    expect(app.sound.plays).toBe(1);
  });

  test('a deferred reminder whose re-fire time passes during the pause does not fire while paused', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);
    app.clock.set(at(2));
    await pauseFor(app, 30);
    await checkAt(app, at(10), freeMic);

    await tickAt(app, at(12));
    await tickAt(app, at(14));
    await tickAt(app, at(20));
    await settle();

    expect((await storedOpen(app, fired.id)).status).toBe('deferred');
    expect(app.notifier.shown).toHaveLength(1);
  });

  test('a deferred reminder whose re-fire time passed during the pause fires at resume', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);
    app.clock.set(at(2));
    await pauseFor(app, 30);
    await checkAt(app, at(10), freeMic);
    await tickAt(app, at(14));
    app.clock.set(at(20));

    await resume(app);
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(instant(stored.firedAt)).toBe(at(20).getTime());
    expect(stored.deferredBecause).toBeUndefined();
    expect(app.notifier.shown).toHaveLength(2);
    expect(app.sound.plays).toBe(2);
  });

  test('a deferred reminder still in a meeting at resume stays deferred', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);
    app.clock.set(at(2));
    await pauseFor(app, 30);
    app.clock.set(at(20));

    await resume(app);
    await settle();

    expect((await storedOpen(app, fired.id)).status).toBe('deferred');
    expect(app.notifier.shown).toHaveLength(1);
  });

  test('a deferred reminder whose re-fire time is still ahead at resume fires then', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);
    app.clock.set(at(2));
    await pauseFor(app, 30);
    await checkAt(app, at(10), freeMic);
    app.clock.set(at(13));
    await resume(app);
    expect((await storedOpen(app, fired.id)).status).toBe('deferred');

    await tickAt(app, at(14));
    await settle();

    expect((await storedOpen(app, fired.id)).status).toBe('pending');
    expect(app.notifier.shown).toHaveLength(2);
  });
});

describe('a deferred reminder made missed (GH-12 AC 10, FR-27, FR-5)', () => {
  test('by the startup marking keeps deferredBecause', async () => {
    const deferred = reminder({
      scheduledFor: '2026-11-18T17:00:00.000Z',
      fireTime: '2026-11-18T17:00:00.000Z',
      status: 'deferred',
      deferredBecause: 'meeting',
    });
    const app = await meetingApp({
      data: dataFile({ exercises: [pushUps], reminders: [deferred] }),
    });

    await app.reminders.markOpenRemindersMissed(sessionStart);

    const stored = await storedReminder(app, deferred.id);
    expect(stored.status).toBe('missed');
    expect(stored.deferredBecause).toBe('meeting');
  });

  test('by a long sleep keeps deferredBecause', async () => {
    const app = await meetingApp();
    const fired = await deferredByMeeting(app);
    app.clock.set(at(1 + 60));

    await app.reminders.wake(60 * MINUTE);

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('missed');
    expect(instant(stored.missedAt)).toBe(at(61).getTime());
    expect(stored.deferredBecause).toBe('meeting');
  });
});

describe('events and log lines of meetings (GH-12 AC 5, AC 11, SPEC §7)', () => {
  const streams: EventStream[] = [];

  afterEach(async () => {
    for (const stream of streams.splice(0)) await stream.close();
  });

  async function tab(app: TestApp): Promise<EventStream> {
    const stream = await connectTab(app);
    streams.push(stream);
    return stream;
  }

  async function expectLatestState(
    app: TestApp,
    events: readonly SentEvent[],
  ): Promise<void> {
    expect(stateEvents(events).at(-1)).toEqual(await app.state());
  }

  test('a meeting starting sends state with the meeting', async () => {
    const app = await meetingApp();
    const stream = await tab(app);

    await checkAt(app, at(-30), busyMic);

    const events = await stream.eventsSoFar();
    expect(stateEvents(events).at(-1)?.meeting.inMeeting).toBe(true);
    await expectLatestState(app, events);
  });

  test('a meeting ending sends state without the meeting', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-30), busyMic);
    await checkAt(app, at(-20), freeMic);
    const stream = await tab(app);

    await tickAt(app, at(-18));

    const events = await stream.eventsSoFar();
    expect(stateEvents(events).at(-1)?.meeting).toEqual(notInMeeting);
    await expectLatestState(app, events);
  });

  test('a pending reminder deferred by a meeting sends changed: reminders and state', async () => {
    const app = await meetingApp();
    await fireFirst(app);
    const stream = await tab(app);

    await checkAt(app, at(1), busyMic);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    expect(stateEvents(events).at(-1)?.openReminder?.status).toBe('deferred');
    await expectLatestState(app, events);
  });

  test('a reminder created deferred sends changed: reminders and state', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-5), busyMic);
    const stream = await tab(app);

    await tickAt(app, firstDue);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    expect(stateEvents(events).at(-1)?.openReminder?.status).toBe('deferred');
    await expectLatestState(app, events);
  });

  test('a snooze ending in a meeting sends changed: reminders and state', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await app.reminders.snooze(fired.id);
    await checkAt(app, at(5), busyMic);
    const stream = await tab(app);

    await tickAt(app, at(11));

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    expect(stateEvents(events).at(-1)?.openReminder?.status).toBe('deferred');
    await expectLatestState(app, events);
  });

  test('a deferred reminder re-firing sends changed: reminders and state', async () => {
    const app = await meetingApp();
    await deferredByMeeting(app);
    await checkAt(app, at(10), freeMic);
    await tickAt(app, at(12));
    const stream = await tab(app);

    await tickAt(app, at(14));

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    expect(stateEvents(events).at(-1)?.openReminder?.status).toBe('pending');
    await expectLatestState(app, events);
  });

  test('a meeting start is logged once at info, naming no more than the matched name', async () => {
    const app = await meetingApp();
    const from = app.logger.lines.length;

    await checkAt(app, at(-30), busyMic);
    await checkAt(app, at(-29.5), busyMic);
    await checkAt(app, at(-29), busyMic);

    const logged = app.logger.lines.slice(from);
    expect(logged.map(({ level }) => level)).toEqual(['info']);
    expect(logged[0]?.message).toMatch(/meeting/i);
  });

  test('a meeting end is logged once at info', async () => {
    const app = await meetingApp();
    await checkAt(app, at(-30), busyMic);
    await checkAt(app, at(-20), freeMic);
    const from = app.logger.lines.length;

    await tickAt(app, at(-18));
    await tickAt(app, at(-17.75));
    await checkAt(app, at(-17.5), freeMic);

    const logged = app.logger.lines.slice(from);
    expect(logged.map(({ level }) => level)).toEqual(['info']);
    expect(logged[0]?.message).toMatch(/meeting/i);
  });

  test('a free check outside a meeting logs nothing', async () => {
    const app = await meetingApp();
    const from = app.logger.lines.length;

    await checkAt(app, at(-30), freeMic);
    await checkAt(app, at(-29.5), freeMic);

    expect(app.logger.lines.slice(from)).toEqual([]);
  });
});

// GH-12 review round 1, backend 1 (decisions.md): the meeting's end counts
// at resume even when no tick fell between the end and the resume.
describe('a resume after a meeting ended, before any tick (review round 1)', () => {
  test('the pending reminder re-fires at resume instead of being deferred', async () => {
    const app = await meetingApp();
    const fired = await fireFirst(app);
    app.clock.set(at(1));
    await pauseFor(app, 60);
    await checkAt(app, at(2), busyMic);
    await checkAt(app, at(10), freeMic);
    // The meeting ended at +12; no tick ran since the free check.
    app.clock.set(at(12 + 6 / 60));

    await resume(app);
    await settle();

    const stored = await storedOpen(app, fired.id);
    expect(stored.status).toBe('pending');
    expect(stored.deferredBecause).toBeUndefined();
    expect(instant(stored.firedAt)).toBe(at(12 + 6 / 60).getTime());
    expect(app.notifier.shown).toHaveLength(2);
    expect(app.sound.plays).toBe(2);
    expect(await meetingOf(app)).toEqual(notInMeeting);
  });
});
