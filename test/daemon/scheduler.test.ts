import { afterEach, describe, expect, test } from 'vitest';

import { SCHEDULER_TICK_MS } from '../../src/config.js';
import { startScheduler } from '../../src/daemon/scheduler.js';
import { StorageError } from '../../src/storage/errors.js';
import {
  instant,
  MINUTE,
  openTestApp,
  sessionStart,
  type TestApp,
} from '../helpers/app.js';
import { dataFile, exercise } from '../helpers/data-file.js';

// AC 3, SPEC §4.1 timing: due times are compared with the Clock on a 15 s
// tick, never with a long timer.

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(start = sessionStart): Promise<TestApp> {
  harness = await openTestApp({
    start,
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

    startScheduler({ clock, reminders, logger });

    expect(clock.intervals()).toEqual([15_000]);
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
    const stop = startScheduler({ clock, reminders, logger });

    stop();
    await clock.runFor(120 * MINUTE);

    expect(clock.intervals()).toEqual([]);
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
