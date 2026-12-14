import { afterEach, describe, expect, test } from 'vitest';

import { StatsResponseSchema } from '../../src/api/contract.js';
import {
  expectError,
  localTime,
  openTestApp,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import { dataFile, entry, exercise } from '../helpers/data-file.js';

// GH-11 AC 1-4: GET /api/stats (SPEC §7, FR-23). The computation's day, week,
// month and DST rules are tested on the domain function in
// test/domain/stats.test.ts; these tests hold in any time zone.

const pushUps = exercise({ name: 'Push-ups', unit: 'reps' });
const plank = exercise({ name: 'Plank', unit: 'seconds', category: 'core' });
const archived = exercise({ name: 'Dips', active: false });
const disabled = exercise({ name: 'Squats', category: 'legs', disabled: true });
const neverLogged = exercise({ name: 'Lunges', category: 'legs' });

// Thursday 2026-11-19, local time.
const now = new Date(localTime(2026, 11, 19, 10, 0));

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp({ start: now, ...options });
  return harness;
}

async function stats(app: TestApp) {
  const response = await app.send('/api/stats');
  expect(response.status).toBe(200);
  return StatsResponseSchema.parse(await response.json());
}

describe('GET /api/stats (AC 1-4)', () => {
  test('answers the totals and the 30 days, by the daemon’s clock', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps, plank],
        entries: [
          entry(pushUps.id, { amount: 10, at: localTime(2026, 11, 19, 8, 0) }),
          entry(pushUps.id, { amount: 20, at: localTime(2026, 11, 16, 8, 0) }),
          entry(pushUps.id, { amount: 30, at: localTime(2026, 11, 2, 8, 0) }),
          entry(pushUps.id, { amount: 40, at: localTime(2026, 10, 1, 8, 0) }),
          entry(plank.id, { amount: 60, at: localTime(2026, 11, 18, 8, 0) }),
        ],
      }),
    });

    const body = await stats(app);

    expect(body.totals).toHaveLength(2);
    expect(body.totals).toContainEqual({
      exerciseId: pushUps.id,
      today: 10,
      week: 30,
      month: 60,
      allTime: 100,
    });
    expect(body.totals).toContainEqual({
      exerciseId: plank.id,
      today: 0,
      week: 60,
      month: 60,
      allTime: 60,
    });
    expect(body.daily.from).toBe('2026-10-21');
    expect(body.daily.to).toBe('2026-11-19');
    expect(body.daily.days[0]?.date).toBe('2026-10-21');
    expect(body.daily.days[29]?.date).toBe('2026-11-19');
  });

  test('each day holds every exercise in totals, in their order, 0 on a day without its entries', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps, plank],
        entries: [
          entry(pushUps.id, { amount: 10, at: localTime(2026, 11, 19, 8, 0) }),
          entry(plank.id, { amount: 60, at: localTime(2026, 11, 18, 8, 0) }),
        ],
      }),
    });

    const body = await stats(app);

    const order = body.totals.map(({ exerciseId }) => exerciseId);
    for (const day of body.daily.days) {
      expect(day.totals.map(({ exerciseId }) => exerciseId)).toEqual(order);
    }
    const amountOn = (date: string, exerciseId: string) =>
      body.daily.days
        .find((day) => day.date === date)
        ?.totals.find((dayTotal) => dayTotal.exerciseId === exerciseId)?.amount;
    expect(amountOn('2026-11-19', pushUps.id)).toBe(10);
    expect(amountOn('2026-11-19', plank.id)).toBe(0);
    expect(amountOn('2026-11-18', pushUps.id)).toBe(0);
    expect(amountOn('2026-11-18', plank.id)).toBe(60);
    expect(amountOn('2026-11-17', pushUps.id)).toBe(0);
  });

  test('includes archived and disabled exercises with entries and leaves out never-logged ones', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps, archived, disabled, neverLogged],
        entries: [
          entry(archived.id, { amount: 8, at: localTime(2026, 11, 19, 8, 0) }),
          entry(disabled.id, { amount: 12, at: localTime(2026, 11, 3, 8, 0) }),
        ],
      }),
    });

    const body = await stats(app);

    expect(body.totals.map(({ exerciseId }) => exerciseId).sort()).toEqual(
      [archived.id, disabled.id].sort(),
    );
  });

  test('with no entries at all, totals and every day’s totals are empty', async () => {
    const app = await open({
      data: dataFile({ exercises: [pushUps, plank] }),
    });

    const body = await stats(app);

    expect(body.totals).toEqual([]);
    expect(body.daily.days).toHaveLength(30);
    for (const day of body.daily.days) expect(day.totals).toEqual([]);
  });

  test('is computed on each request: a new entry and a new day show at once', async () => {
    const app = await open({
      data: dataFile({ exercises: [pushUps] }),
    });
    expect((await stats(app)).totals).toEqual([]);

    const logged = await app.send('/api/entries', {
      method: 'POST',
      body: { entries: [{ exerciseId: pushUps.id, amount: 7 }] },
    });
    expect(logged.status).toBe(201);
    expect((await stats(app)).totals).toEqual([
      { exerciseId: pushUps.id, today: 7, week: 7, month: 7, allTime: 7 },
    ]);

    app.clock.set(new Date(localTime(2026, 11, 20, 0, 5)));
    const nextDay = await stats(app);
    expect(nextDay.daily.to).toBe('2026-11-20');
    expect(nextDay.totals).toEqual([
      { exerciseId: pushUps.id, today: 0, week: 7, month: 7, allTime: 7 },
    ]);
  });

  test('stores nothing', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps],
        entries: [
          entry(pushUps.id, { amount: 10, at: localTime(2026, 11, 19, 8, 0) }),
        ],
      }),
    });
    const before = await app.storedText();

    await stats(app);

    expect(await app.storedText()).toBe(before);
  });

  test.each([
    ['an unknown parameter', '?days=7'],
    ['a date range', '?from=2026-11-01&to=2026-11-19'],
    ['an empty parameter', '?from='],
  ])('%s answers 400 invalid_request', async (_name, query) => {
    const app = await open({
      data: dataFile({ exercises: [pushUps] }),
    });

    await expectError(
      await app.send(`/api/stats${query}`),
      400,
      'invalid_request',
    );
  });
});
