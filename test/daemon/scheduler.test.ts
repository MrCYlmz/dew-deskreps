import { afterEach, describe, expect, test } from 'vitest';

import { ReminderSchema } from '../../src/api/contract.js';
import { SCHEDULER_TICK_MS, WAKE_GAP_MS } from '../../src/config.js';
import { startScheduler } from '../../src/daemon/scheduler.js';
import type { Reminder } from '../../src/domain/types.js';
import { StorageError } from '../../src/storage/errors.js';
import {
  instant,
  MINUTE,
  minutesAfter,
  openTestApp,
  sessionStart,
  testConfig,
  type TestApp,
} from '../helpers/app.js';
import { dataFile, exercise } from '../helpers/data-file.js';
import {
  changedKinds,
  connectTab,
  stateEvents,
  type EventStream,
} from '../helpers/sse.js';

// AC 3, SPEC §4.1 timing: due times are compared with the Clock on a 15 s
// tick, never with a long timer.

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(
  start = sessionStart,
  config = testConfig,
): Promise<TestApp> {
  harness = await openTestApp({
    start,
    config,
    data: dataFile({ exercises: [exercise()] }),
  });
  return harness;
}

describe('scheduler tick', () => {
  test('the tick is the fixed 15 s of SPEC §3.3', () => {
    expect(SCHEDULER_TICK_MS).toBe(15_000);
  });

  test('runs on the 15 s tick only, with no longer timer', async () => {
    const { clock, reminders, logger } = await open();
    // Timers the event hub runs (GH-22) are not the scheduler's.
    const before = clock.intervals();

    startScheduler({ clock, reminders, logger });

    expect(clock.intervals().sort()).toEqual([...before, 15_000].sort());
  });

  test('the first reminder fires on the tick that reaches intervalMinutes after the session start', async () => {
    const { clock, reminders, logger, stored } = await open();
    startScheduler({ clock, reminders, logger });

    await clock.runFor(60 * MINUTE - 1);
    expect((await stored()).reminders).toEqual([]);

    await clock.runFor(1);
    const [fired] = (await stored()).reminders;
    expect(instant(fired?.firedAt)).toBe(
      Date.parse('2026-11-19T09:00:00.000Z'),
    );
  });

  test('a due time between two ticks fires at the next tick, scheduled for the due time', async () => {
    const { clock, reminders, logger, stored } = await open();
    // Starting the scheduler 10 s after the session start puts its ticks on
    // 08:59:55 and 09:00:10, either side of the 09:00:00 due time.
    clock.advance(10_000);
    startScheduler({ clock, reminders, logger });

    await clock.runFor(61 * MINUTE);

    const [fired] = (await stored()).reminders;
    expect(instant(fired?.scheduledFor)).toBe(
      Date.parse('2026-11-19T09:00:00.000Z'),
    );
    expect(instant(fired?.firedAt)).toBe(
      Date.parse('2026-11-19T09:00:10.000Z'),
    );
  });

  test('a stopped scheduler ticks no more', async () => {
    const { clock, reminders, logger, stored } = await open();
    const before = clock.intervals();
    const stop = startScheduler({ clock, reminders, logger });

    stop();
    expect(clock.intervals()).toEqual(before);
    await clock.runFor(120 * MINUTE);

    expect((await stored()).reminders).toEqual([]);
  });
});

// Decision fix round 1 (security L3, backend F2): a failed tick logs the
// message of the project's own errors only, otherwise just the error name
// (SR-19, A57).
describe('a failed tick in the log', () => {
  test('an error of another class is logged by its name, never its message', async () => {
    const { clock, reminders, logger } = await open();
    startScheduler({
      clock,
      reminders: {
        ...reminders,
        tick: () => Promise.reject(new TypeError('quoted-input-2e7b')),
      },
      logger,
    });

    await clock.runFor(SCHEDULER_TICK_MS);

    const errors = logger.messages('error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('TypeError');
    expect(errors[0]).not.toContain('quoted-input-2e7b');
  });

  test("the project's own storage error is logged with its message", async () => {
    const { clock, reminders, logger } = await open();
    const message = 'writing /tmp/deskreps/data.json failed: disk full';
    startScheduler({
      clock,
      reminders: {
        ...reminders,
        tick: () => Promise.reject(new StorageError('storage_error', message)),
      },
      logger,
    });

    await clock.runFor(SCHEDULER_TICK_MS);

    const errors = logger.messages('error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(message);
  });
});

// GH-22 AC 8: the state goes out again on the first tick of a new local day
// (A43, SPEC §3.4).
describe('state at local midnight', () => {
  const streams: EventStream[] = [];

  afterEach(async () => {
    for (const stream of streams.splice(0)) await stream.close();
  });

  // Ticks fall on hh:mm:05, 20, 35 and 50, so the first tick of the new day
  // is 00:00:05 local time.
  const beforeMidnight = new Date(2026, 10, 19, 23, 59, 5);

  async function openAtNight(): Promise<{
    app: TestApp;
    stream: EventStream;
  }> {
    const app = await open(beforeMidnight);
    startScheduler({
      clock: app.clock,
      reminders: app.reminders,
      logger: app.logger,
    });
    const stream = await connectTab(app);
    streams.push(stream);
    return { app, stream };
  }

  test('no state goes out on the ticks before midnight', async () => {
    const { app, stream } = await openAtNight();

    await app.clock.runFor(55_000);

    expect(stateEvents(await stream.eventsSoFar())).toEqual([]);
  });

  test('the first tick after local midnight sends the state', async () => {
    const { app, stream } = await openAtNight();
    await app.clock.runFor(55_000);
    await stream.eventsSoFar();

    await app.clock.runFor(SCHEDULER_TICK_MS);

    expect(stateEvents(await stream.eventsSoFar())).toEqual([
      await app.state(),
    ]);
  });

  test('later ticks of the new day send no further state', async () => {
    const { app, stream } = await openAtNight();
    await app.clock.runFor(55_000 + SCHEDULER_TICK_MS);
    await stream.eventsSoFar();

    await app.clock.runFor(10 * SCHEDULER_TICK_MS);

    expect(stateEvents(await stream.eventsSoFar())).toEqual([]);
  });
});

// GH-21 ACs 11–13 (FR-5, A6, A26, A51, §4.1 timing; decision Q3). The
// scheduler starts at the session start, so its ticks fall every 15 s from
// then. A suspend moves the wall clock while the tick timer keeps its pace
// (FakeClock.jump), so after a jump of `ms` the next tick comes 15 s later,
// `ms` + 15 s after the tick before it.

async function scheduled(config = testConfig): Promise<TestApp> {
  const app = await open(sessionStart, config);
  const stop = startScheduler({
    clock: app.clock,
    reminders: app.reminders,
    logger: app.logger,
  });
  stops.push(stop);
  return app;
}

const stops: (() => void)[] = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

// Sleeps so that the next tick comes `gapMs` after the last one, and returns
// that tick's time: the wake time.
async function sleepUntilTick(app: TestApp, gapMs: number): Promise<number> {
  app.clock.jump(gapMs - SCHEDULER_TICK_MS);
  await app.clock.runFor(SCHEDULER_TICK_MS);
  return app.clock.now().getTime();
}

async function openReminder(app: TestApp): Promise<Reminder> {
  const { openReminder: open } = await app.state();
  expect(open).not.toBeNull();
  return ReminderSchema.parse(open);
}

async function pauseFor(app: TestApp, minutes: number): Promise<void> {
  const response = await app.send('/api/pause', {
    method: 'POST',
    body: { minutes },
  });
  expect(response.status).toBe(200);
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

describe('what counts as a wake (AC 11)', () => {
  test('the wake gap is the fixed 60 s of SPEC §3.3', () => {
    expect(WAKE_GAP_MS).toBe(60_000);
  });

  test('a clock set back is never a wake: an open reminder stays pending', async () => {
    const app = await scheduled();
    await app.clock.runFor(65 * MINUTE);
    const fired = await openReminder(app);

    app.clock.jump(-3 * 60 * MINUTE);
    await app.clock.runFor(SCHEDULER_TICK_MS);

    const [stored] = (await app.stored()).reminders;
    expect(stored?.id).toBe(fired.id);
    expect(stored?.status).toBe('pending');
    expect(stored?.missedAt).toBeUndefined();
  });

  test('a clock set back is never a wake: the next due time stays', async () => {
    const app = await scheduled();
    await app.clock.runFor(30 * MINUTE);

    app.clock.jump(-2 * 60 * MINUTE);
    await app.clock.runFor(SCHEDULER_TICK_MS);

    expect(await nextDue(app)).toBe(minutesAfter(sessionStart, 60).getTime());
  });
});

describe('a wake after a sleep shorter than intervalMinutes (AC 12, FR-5)', () => {
  test('a reminder that came due during the sleep is created once, on the first tick', async () => {
    const app = await scheduled();
    await app.clock.runFor(30 * MINUTE);

    const wake = await sleepUntilTick(app, 40 * MINUTE);

    const [created] = (await app.stored()).reminders;
    expect(instant(created?.scheduledFor)).toBe(
      minutesAfter(sessionStart, 60).getTime(),
    );
    expect(instant(created?.firedAt)).toBe(wake);
    await app.clock.runFor(5 * MINUTE);
    expect((await app.stored()).reminders).toHaveLength(1);
  });

  test('a snooze that ran out during the sleep re-fires once, on the first tick', async () => {
    const app = await scheduled();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);
    await app.clock.runFor(1 * MINUTE);

    const wake = await sleepUntilTick(app, 20 * MINUTE);

    const reminders = (await app.stored()).reminders;
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.status).toBe('pending');
    expect(instant(reminders[0]?.firedAt)).toBe(wake);
    expect(reminders[0]?.snoozeCount).toBe(1);
  });

  test('an open pending reminder stays pending after a sleep 15 s shorter than intervalMinutes', async () => {
    // With nags every 60 min the sleep passes a nag time but not the missed
    // time, so the wake nags once (GH-8 AC 7) instead of marking it missed.
    const app = await scheduled({ ...testConfig, nagRepeatMinutes: 60 });
    await app.clock.runFor(65 * MINUTE);
    const fired = await openReminder(app);

    await sleepUntilTick(app, 60 * MINUTE - SCHEDULER_TICK_MS);

    const after = await openReminder(app);
    expect(after.id).toBe(fired.id);
    expect(after.status).toBe('pending');
    expect(after.nagCount).toBe(1);
  });

  test('an open pending reminder whose missed time passed during the sleep is missed at the wake', async () => {
    const app = await scheduled();
    await app.clock.runFor(65 * MINUTE);
    const fired = await openReminder(app);

    const wake = await sleepUntilTick(app, 30 * MINUTE);

    const [stored] = (await app.stored()).reminders;
    expect(stored?.id).toBe(fired.id);
    expect(stored?.status).toBe('missed');
    expect(instant(stored?.missedAt)).toBe(wake);
    expect(stored?.nagCount).toBe(1);
  });

  test('a pause whose until passed during the sleep ends on the first tick with the resume rules', async () => {
    const app = await scheduled();
    await app.clock.runFor(40 * MINUTE);
    await pauseFor(app, 10);

    const wake = await sleepUntilTick(app, 30 * MINUTE);

    const state = await app.state();
    expect(state.pause).toBeNull();
    expect(state.openReminder).toBeNull();
    expect((await app.stored()).reminders).toEqual([]);
    expect(instant(state.nextDueAt ?? undefined)).toBe(wake + 60 * MINUTE);
  });

  test('a pause whose until passed during the sleep re-fires an open pending reminder at the wake', async () => {
    const app = await scheduled();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await pauseFor(app, 10);

    const wake = await sleepUntilTick(app, 30 * MINUTE);

    const refired = await openReminder(app);
    expect(refired.id).toBe(fired.id);
    expect(refired.status).toBe('pending');
    expect(instant(refired.firedAt)).toBe(wake);
  });
});

describe('a wake after a sleep of intervalMinutes or more (AC 13, FR-5, A6)', () => {
  test('an open pending reminder becomes missed with missedAt the wake time', async () => {
    const app = await scheduled();
    await app.clock.runFor(65 * MINUTE);
    const fired = await openReminder(app);

    const wake = await sleepUntilTick(app, 60 * MINUTE + 15_000);

    const [stored] = (await app.stored()).reminders;
    expect(stored?.id).toBe(fired.id);
    expect(stored?.status).toBe('missed');
    expect(instant(stored?.missedAt)).toBe(wake);
    expect((await app.state()).openReminder).toBeNull();
  });

  test('a gap of exactly intervalMinutes counts', async () => {
    const app = await scheduled();
    await app.clock.runFor(65 * MINUTE);

    await sleepUntilTick(app, 60 * MINUTE);

    expect((await app.stored()).reminders[0]?.status).toBe('missed');
  });

  test('the length follows intervalMinutes from the config', async () => {
    const app = await scheduled({ ...testConfig, intervalMinutes: 25 });
    await app.clock.runFor(30 * MINUTE);
    expect((await openReminder(app)).status).toBe('pending');

    await sleepUntilTick(app, 25 * MINUTE);

    expect((await app.stored()).reminders[0]?.status).toBe('missed');
  });

  test('nothing fires on wake, and the next reminder is due wake + intervalMinutes', async () => {
    const app = await scheduled();
    await app.clock.runFor(30 * MINUTE);

    const wake = await sleepUntilTick(app, 90 * MINUTE);

    expect((await app.stored()).reminders).toEqual([]);
    expect(await nextDue(app)).toBe(wake + 60 * MINUTE);

    await app.clock.runFor(60 * MINUTE - SCHEDULER_TICK_MS);
    expect((await app.stored()).reminders).toEqual([]);
    await app.clock.runFor(SCHEDULER_TICK_MS);
    const [created] = (await app.stored()).reminders;
    expect(instant(created?.scheduledFor)).toBe(wake + 60 * MINUTE);
  });

  test('after an open reminder became missed, the next one is due wake + intervalMinutes', async () => {
    const app = await scheduled();
    await app.clock.runFor(65 * MINUTE);

    const wake = await sleepUntilTick(app, 2 * 60 * MINUTE);

    expect((await app.stored()).reminders).toHaveLength(1);
    expect(await nextDue(app)).toBe(wake + 60 * MINUTE);
  });

  test('a snoozed reminder whose snooze ran out becomes missed instead of re-firing', async () => {
    const app = await scheduled();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await snooze(app, fired.id);

    const wake = await sleepUntilTick(app, 70 * MINUTE);

    const reminders = (await app.stored()).reminders;
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.status).toBe('missed');
    expect(instant(reminders[0]?.missedAt)).toBe(wake);
    expect(reminders[0]?.firedAt).toBe(fired.firedAt);
    expect(reminders[0]).toBeDefined();
    expect(reminders[0]?.snoozedUntil).toBeUndefined();
  });

  test('a pause still running ends, and nothing is resumed or fired', async () => {
    const app = await scheduled();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await pauseFor(app, 180);

    const wake = await sleepUntilTick(app, 90 * MINUTE);

    const state = await app.state();
    expect(state.pause).toBeNull();
    const [stored] = (await app.stored()).reminders;
    expect(stored?.status).toBe('missed');
    expect(stored?.firedAt).toBe(fired.firedAt);
    expect(instant(state.nextDueAt ?? undefined)).toBe(wake + 60 * MINUTE);
  });

  test('a pause whose until passed during the sleep ends without re-firing the open reminder', async () => {
    const app = await scheduled();
    await app.clock.runFor(60 * MINUTE);
    const fired = await openReminder(app);
    await pauseFor(app, 10);

    const wake = await sleepUntilTick(app, 90 * MINUTE);

    expect((await app.state()).pause).toBeNull();
    const [stored] = (await app.stored()).reminders;
    expect(stored?.status).toBe('missed');
    expect(instant(stored?.missedAt)).toBe(wake);
    expect(stored?.firedAt).toBe(fired.firedAt);
  });

  test('session.startedAt stays the daemon start time (A51)', async () => {
    const app = await scheduled();
    await app.clock.runFor(30 * MINUTE);

    await sleepUntilTick(app, 3 * 60 * MINUTE);

    expect(instant((await app.state()).session.startedAt)).toBe(
      sessionStart.getTime(),
    );
  });
});

// GH-21 AC 16 (GH-22 decision Q3 and AC 7, SPEC §7): a pause ended by a sleep
// sends `state`; the missed marking after a long sleep also sends
// `changed: reminders`.
describe('events of a wake (AC 16)', () => {
  const streams: EventStream[] = [];

  afterEach(async () => {
    for (const stream of streams.splice(0)) await stream.close();
  });

  async function tab(app: TestApp): Promise<EventStream> {
    const stream = await connectTab(app);
    streams.push(stream);
    return stream;
  }

  test('a pause ended by a long sleep sends state without the pause', async () => {
    const app = await scheduled();
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 30);
    const stream = await tab(app);

    await sleepUntilTick(app, 2 * 60 * MINUTE);

    const sent = stateEvents(await stream.eventsSoFar());
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.pause).toBeNull();
  });

  test('a pause whose until passed during a short sleep sends state without the pause', async () => {
    const app = await scheduled();
    await app.clock.runFor(10 * MINUTE);
    await pauseFor(app, 10);
    const stream = await tab(app);

    await sleepUntilTick(app, 30 * MINUTE);

    const sent = stateEvents(await stream.eventsSoFar());
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.pause).toBeNull();
  });

  test('the missed marking after a long sleep sends state and changed: reminders', async () => {
    const app = await scheduled();
    await app.clock.runFor(65 * MINUTE);
    await openReminder(app);
    const stream = await tab(app);

    await sleepUntilTick(app, 2 * 60 * MINUTE);

    const events = await stream.eventsSoFar();
    expect(changedKinds(events)).toContain('reminders');
    const sent = stateEvents(events);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.openReminder).toBeNull();
  });
});
