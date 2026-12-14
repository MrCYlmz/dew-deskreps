import { localDateOf } from './history.js';
import type { LogEntry } from './types.js';

// FR-23: totals per exercise and the daily amounts of the last 30 days, by
// local date in the system time zone (SPEC §3.4, §7).

export const STATS_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ExerciseTotals {
  exerciseId: string;
  today: number;
  week: number;
  month: number;
  allTime: number;
}

export interface DayTotal {
  exerciseId: string;
  amount: number;
}

export interface StatsDay {
  // Local date YYYY-MM-DD.
  date: string;
  totals: DayTotal[];
}

export interface Stats {
  totals: ExerciseTotals[];
  daily: { from: string; to: string; days: StatsDay[] };
}

export function computeStats(entries: readonly LogEntry[], now: Date): Stats {
  const today = localDateOf(now.toISOString());
  // ISO weeks start on Monday; getDay() counts from Sunday.
  const weekStart = calendarDate(today, -((now.getDay() + 6) % 7));
  const weekEnd = calendarDate(weekStart, 6);
  const month = today.slice(0, 7);
  const from = calendarDate(today, -(STATS_DAYS - 1));

  // Every exercise with an entry ever, archived and disabled ones included
  // (FR-23), in the order of its first entry.
  const totalsByExercise = new Map<string, ExerciseTotals>();
  const amountsByDate = new Map<string, Map<string, number>>();
  for (const { exerciseId, amount, at } of entries) {
    const date = localDateOf(at);
    let totals = totalsByExercise.get(exerciseId);
    if (totals === undefined) {
      totals = { exerciseId, today: 0, week: 0, month: 0, allTime: 0 };
      totalsByExercise.set(exerciseId, totals);
    }
    totals.allTime += amount;
    // YYYY-MM-DD dates compare in order as strings. An entry dated after
    // today counts by its date, so in this week or month but not today.
    if (date === today) totals.today += amount;
    if (date >= weekStart && date <= weekEnd) totals.week += amount;
    if (date.startsWith(month)) totals.month += amount;
    if (date >= from && date <= today) {
      const amounts = amountsByDate.get(date) ?? new Map<string, number>();
      amounts.set(exerciseId, (amounts.get(exerciseId) ?? 0) + amount);
      amountsByDate.set(date, amounts);
    }
  }

  const totals = [...totalsByExercise.values()];
  const days = Array.from({ length: STATS_DAYS }, (_, index): StatsDay => {
    const date = calendarDate(from, index);
    const amounts = amountsByDate.get(date);
    return {
      date,
      totals: totals.map(({ exerciseId }) => ({
        exerciseId,
        amount: amounts?.get(exerciseId) ?? 0,
      })),
    };
  });
  return { totals, daily: { from, to: today, days } };
}

// The date `days` calendar days after the date YYYY-MM-DD, counted in UTC so
// a daylight saving change never moves it.
function calendarDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}
