import { afterAll, describe, expect, test } from 'vitest';

import { computeStats } from '../../src/domain/stats.js';
import type { LogEntry } from '../../src/domain/types.js';
import { localTime } from '../helpers/app.js';
import { entry, exercise } from '../helpers/data-file.js';

// GH-11 AC 1-4 and 8: the stats of FR-23 and GET /api/stats (SPEC §3.4, §7),
// computed from the entries and a `now`.

// Days, weeks and months are local (§3.4). A zone with daylight saving time
// and an offset from UTC, so the DST and local-midnight cases run the same on
// every machine, CI in UTC included.
const zoneBefore = process.env.TZ;
process.env.TZ = 'Europe/Berlin';
afterAll(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

const pushUps = exercise({ name: 'Push-ups', unit: 'reps' });
const plank = exercise({ name: 'Plank', unit: 'seconds', category: 'core' });
const squats = exercise({ name: 'Squats', category: 'legs' });

function at(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
): Date {
  return new Date(localTime(year, month, day, hours, minutes));
}

function logged(exerciseId: string, amount: number, time: Date): LogEntry {
  return entry(exerciseId, { amount, at: time.toISOString() });
}

type Stats = ReturnType<typeof computeStats>;

function totalsOf(stats: Stats, exerciseId: string) {
  return stats.totals.find((totals) => totals.exerciseId === exerciseId);
}

// The exercise's amount on each of the 30 days, oldest first.
function dailyOf(stats: Stats, exerciseId: string): (number | undefined)[] {
  return stats.daily.days.map(
    ({ totals }) =>
      totals.find((dayTotal) => dayTotal.exerciseId === exerciseId)?.amount,
  );
}

function amountOn(
  stats: Stats,
  date: string,
  exerciseId: string,
): number | undefined {
  return stats.daily.days
    .find((day) => day.date === date)
    ?.totals.find((dayTotal) => dayTotal.exerciseId === exerciseId)?.amount;
}

// `count` consecutive calendar dates YYYY-MM-DD from `first` on.
function datesFrom(first: string, count: number): string[] {
  const start = Date.parse(`${first}T00:00:00.000Z`);
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
}

describe('which exercises (AC 2)', () => {
  test('with no entries at all, totals and every day’s totals are empty', () => {
    const stats = computeStats([], at(2026, 11, 19, 10, 0));

    expect(stats.totals).toEqual([]);
    expect(stats.daily.days).toHaveLength(30);
    for (const day of stats.daily.days) expect(day.totals).toEqual([]);
  });

  test('lists every exercise with an entry, once', () => {
    const stats = computeStats(
      [
        logged(pushUps.id, 10, at(2026, 11, 19, 9, 0)),
        logged(plank.id, 45, at(2026, 11, 18, 9, 0)),
        logged(pushUps.id, 12, at(2026, 11, 17, 9, 0)),
      ],
      at(2026, 11, 19, 10, 0),
    );

    expect(stats.totals.map(({ exerciseId }) => exerciseId).sort()).toEqual(
      [pushUps.id, plank.id].sort(),
    );
  });

  test('an exercise whose entries all lie before the 30 days is still listed', () => {
    const stats = computeStats(
      [logged(squats.id, 20, at(2025, 6, 1, 9, 0))],
      at(2026, 11, 19, 10, 0),
    );

    expect(totalsOf(stats, squats.id)).toEqual({
      exerciseId: squats.id,
      today: 0,
      week: 0,
      month: 0,
      allTime: 20,
    });
    expect(dailyOf(stats, squats.id)).toEqual(Array<number>(30).fill(0));
  });
});

describe('totals (AC 1, 3)', () => {
  test('sums each exercise’s amounts today, this week, this month and all time', () => {
    // Thursday 2026-11-19; its ISO week starts Monday 2026-11-16.
    const now = at(2026, 11, 19, 18, 0);
    const stats = computeStats(
      [
        logged(pushUps.id, 10, at(2026, 11, 19, 8, 0)),
        logged(pushUps.id, 15, at(2026, 11, 19, 17, 30)),
        logged(pushUps.id, 20, at(2026, 11, 16, 9, 0)),
        logged(pushUps.id, 25, at(2026, 11, 2, 9, 0)),
        logged(pushUps.id, 30, at(2026, 10, 30, 9, 0)),
        logged(pushUps.id, 35, at(2024, 1, 5, 9, 0)),
        logged(plank.id, 60, at(2026, 11, 19, 9, 0)),
        logged(plank.id, 90, at(2026, 11, 10, 9, 0)),
      ],
      now,
    );

    expect(totalsOf(stats, pushUps.id)).toEqual({
      exerciseId: pushUps.id,
      today: 25,
      week: 45,
      month: 70,
      allTime: 135,
    });
    expect(totalsOf(stats, plank.id)).toEqual({
      exerciseId: plank.id,
      today: 60,
      week: 60,
      month: 150,
      allTime: 150,
    });
  });

  test('an entry counts on the local date of its at, not the UTC date', () => {
    // 00:30 in Berlin is 23:30 UTC the evening before.
    const justAfterMidnight = at(2026, 11, 19, 0, 30);
    expect(justAfterMidnight.toISOString().slice(0, 10)).toBe('2026-11-18');

    const stats = computeStats(
      [logged(pushUps.id, 10, justAfterMidnight)],
      at(2026, 11, 19, 10, 0),
    );

    expect(totalsOf(stats, pushUps.id)?.today).toBe(10);
    expect(amountOn(stats, '2026-11-19', pushUps.id)).toBe(10);
    expect(amountOn(stats, '2026-11-18', pushUps.id)).toBe(0);
  });

  test('today runs from local midnight to local midnight', () => {
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 11, 18, 23, 59)),
        logged(pushUps.id, 2, at(2026, 11, 19, 0, 0)),
        logged(pushUps.id, 4, at(2026, 11, 19, 23, 59)),
      ],
      at(2026, 11, 19, 0, 1),
    );

    expect(totalsOf(stats, pushUps.id)?.today).toBe(6);
  });

  test('the week is the ISO week holding today, Monday first', () => {
    // Sunday 2026-11-22: its week runs Monday 16 to Sunday 22.
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 11, 15, 23, 59)),
        logged(pushUps.id, 2, at(2026, 11, 16, 0, 0)),
        logged(pushUps.id, 4, at(2026, 11, 22, 8, 0)),
      ],
      at(2026, 11, 22, 20, 0),
    );

    expect(totalsOf(stats, pushUps.id)?.week).toBe(6);
  });

  test('on a Monday the week holds only that day', () => {
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 11, 22, 23, 59)),
        logged(pushUps.id, 2, at(2026, 11, 23, 0, 10)),
      ],
      at(2026, 11, 23, 0, 30),
    );

    expect(totalsOf(stats, pushUps.id)?.week).toBe(2);
  });

  test('the month is the calendar month holding today', () => {
    // Tuesday 2026-12-01: November 30 is in this week, not this month.
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 11, 30, 23, 59)),
        logged(pushUps.id, 2, at(2026, 12, 1, 0, 0)),
      ],
      at(2026, 12, 1, 0, 30),
    );

    expect(totalsOf(stats, pushUps.id)).toEqual({
      exerciseId: pushUps.id,
      today: 2,
      week: 3,
      month: 2,
      allTime: 3,
    });
  });

  test('a week across the new year counts both years’ days', () => {
    // Friday 2027-01-01: its ISO week starts Monday 2026-12-28.
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 12, 27, 12, 0)),
        logged(pushUps.id, 2, at(2026, 12, 28, 8, 0)),
        logged(pushUps.id, 4, at(2027, 1, 1, 8, 0)),
      ],
      at(2027, 1, 1, 10, 0),
    );

    expect(totalsOf(stats, pushUps.id)).toEqual({
      exerciseId: pushUps.id,
      today: 4,
      week: 6,
      month: 4,
      allTime: 7,
    });
  });

  test('a month across the end of daylight saving time counts every local day of it', () => {
    // October 2026 holds the 25-hour day of October 25 in Berlin.
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 9, 30, 23, 59)),
        logged(pushUps.id, 2, at(2026, 10, 1, 0, 0)),
        logged(pushUps.id, 4, at(2026, 10, 25, 23, 30)),
        logged(pushUps.id, 8, at(2026, 10, 31, 23, 59)),
      ],
      at(2026, 10, 31, 23, 59),
    );

    expect(totalsOf(stats, pushUps.id)?.month).toBe(14);
  });

  test('a week across the start of daylight saving time counts from local Monday midnight', () => {
    // Wednesday 2026-04-01: its week starts Monday 2026-03-30, after the
    // 23-hour day of March 29.
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 3, 29, 23, 30)),
        logged(pushUps.id, 2, at(2026, 3, 30, 0, 0)),
      ],
      at(2026, 4, 1, 12, 0),
    );

    expect(totalsOf(stats, pushUps.id)?.week).toBe(2);
  });

  test('an entry dated after today counts in this week and month by its date, and in all time, not today', () => {
    // Wednesday 2026-11-18, after the clock was set back.
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 11, 20, 9, 0)),
        logged(pushUps.id, 2, at(2026, 11, 27, 9, 0)),
        logged(pushUps.id, 4, at(2026, 12, 2, 9, 0)),
      ],
      at(2026, 11, 18, 9, 0),
    );

    expect(totalsOf(stats, pushUps.id)).toEqual({
      exerciseId: pushUps.id,
      today: 0,
      week: 1,
      month: 3,
      allTime: 7,
    });
    expect(stats.daily.to).toBe('2026-11-18');
    expect(dailyOf(stats, pushUps.id)).toEqual(Array<number>(30).fill(0));
  });
});

describe('daily (AC 1, 4)', () => {
  test('runs over the last 30 local dates, today last, oldest first', () => {
    const stats = computeStats([], at(2026, 11, 19, 10, 0));

    expect(stats.daily.from).toBe('2026-10-21');
    expect(stats.daily.to).toBe('2026-11-19');
    expect(stats.daily.days.map(({ date }) => date)).toEqual(
      datesFrom('2026-10-21', 30),
    );
  });

  test('across the end of daylight saving time, late in the evening', () => {
    // 29 days of 24 hours before 23:30 on 2026-11-19 land on October 22,
    // because October 25 has 25 hours.
    const stats = computeStats([], at(2026, 11, 19, 23, 30));

    expect(stats.daily.from).toBe('2026-10-21');
    expect(stats.daily.to).toBe('2026-11-19');
    expect(stats.daily.days.map(({ date }) => date)).toEqual(
      datesFrom('2026-10-21', 30),
    );
  });

  test('across the start of daylight saving time, just after midnight', () => {
    // 29 days of 24 hours before 00:30 on 2026-04-10 land on March 11,
    // because March 29 has 23 hours.
    const stats = computeStats([], at(2026, 4, 10, 0, 30));

    expect(stats.daily.from).toBe('2026-03-12');
    expect(stats.daily.to).toBe('2026-04-10');
    expect(stats.daily.days.map(({ date }) => date)).toEqual(
      datesFrom('2026-03-12', 30),
    );
  });

  test('the 25-hour day counts every entry of its local date, and only those', () => {
    const stats = computeStats(
      [
        logged(pushUps.id, 1, at(2026, 10, 24, 23, 59)),
        logged(pushUps.id, 2, at(2026, 10, 25, 0, 30)),
        logged(pushUps.id, 4, at(2026, 10, 25, 23, 30)),
        logged(pushUps.id, 8, at(2026, 10, 26, 0, 0)),
      ],
      at(2026, 11, 19, 10, 0),
    );

    expect(amountOn(stats, '2026-10-24', pushUps.id)).toBe(1);
    expect(amountOn(stats, '2026-10-25', pushUps.id)).toBe(6);
    expect(amountOn(stats, '2026-10-26', pushUps.id)).toBe(8);
  });

  test('sums each day per exercise, 0 on a day without its entries', () => {
    const stats = computeStats(
      [
        logged(pushUps.id, 10, at(2026, 11, 19, 8, 0)),
        logged(pushUps.id, 5, at(2026, 11, 19, 9, 0)),
        logged(pushUps.id, 7, at(2026, 10, 21, 0, 0)),
        logged(plank.id, 60, at(2026, 11, 1, 12, 0)),
      ],
      at(2026, 11, 19, 10, 0),
    );

    const pushUpsDaily = Array<number>(30).fill(0);
    pushUpsDaily[0] = 7;
    pushUpsDaily[29] = 15;
    const plankDaily = Array<number>(30).fill(0);
    plankDaily[11] = 60;
    expect(dailyOf(stats, pushUps.id)).toEqual(pushUpsDaily);
    expect(dailyOf(stats, plank.id)).toEqual(plankDaily);
  });

  test('leaves out entries before the first day', () => {
    const stats = computeStats(
      [
        logged(pushUps.id, 3, at(2026, 10, 20, 23, 59)),
        logged(pushUps.id, 5, at(2026, 10, 21, 0, 0)),
      ],
      at(2026, 11, 19, 10, 0),
    );

    expect(dailyOf(stats, pushUps.id)).toEqual([
      5,
      ...Array<number>(29).fill(0),
    ]);
  });

  test('every day holds one amount for every exercise in totals, in their order', () => {
    const stats = computeStats(
      [
        logged(plank.id, 30, at(2026, 11, 19, 8, 0)),
        logged(squats.id, 10, at(2026, 9, 1, 8, 0)),
        logged(pushUps.id, 10, at(2026, 11, 5, 8, 0)),
      ],
      at(2026, 11, 19, 10, 0),
    );

    const order = stats.totals.map(({ exerciseId }) => exerciseId);
    expect(order).toHaveLength(3);
    for (const day of stats.daily.days) {
      expect(day.totals.map(({ exerciseId }) => exerciseId)).toEqual(order);
    }
  });
});
