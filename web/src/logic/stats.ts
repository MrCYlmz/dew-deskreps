import type { Exercise, StatsResponse, Unit } from '../../../src/api/contract';
import { localDate } from './localDate';
import { formatAmount } from './suggestion';

// A total whose exercise is not in the loaded list, only between two
// refetches (GH-11 UI draft §3.3, GH-7 Q14).
const UNKNOWN_EXERCISE = 'Unknown exercise';

export interface StatsDayAmount {
  // YYYY-MM-DD, local.
  date: string;
  amount: number;
}

export interface ExerciseStats {
  exerciseId: string;
  name: string;
  // Null for an exercise missing from the loaded list.
  unit: Unit | null;
  archived: boolean;
  today: number;
  week: number;
  month: number;
  allTime: number;
  // The 30 days, oldest first, today last.
  days: readonly StatsDayAmount[];
  // The latest of the days with the highest amount; null when every day
  // is 0.
  highestDay: StatsDayAmount | null;
}

// One per total, joined with its exercise, by name, case-insensitive, in the
// user's locale, archived ones among the others (UI draft §3.3).
export function exerciseStatsOf(
  stats: StatsResponse,
  exercises: readonly Exercise[],
): ExerciseStats[] {
  return stats.totals
    .map((total) => {
      const exercise = exercises.find(({ id }) => id === total.exerciseId);
      const days = stats.daily.days.map((day) => ({
        date: day.date,
        amount:
          day.totals.find(({ exerciseId }) => exerciseId === total.exerciseId)
            ?.amount ?? 0,
      }));
      return {
        ...total,
        name: exercise?.name ?? UNKNOWN_EXERCISE,
        unit: exercise?.unit ?? null,
        archived: exercise ? !exercise.active : false,
        days,
        highestDay: highestDayOf(days),
      };
    })
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
}

function highestDayOf(days: readonly StatsDayAmount[]): StatsDayAmount | null {
  let highest: StatsDayAmount | null = null;
  for (const day of days) {
    if (day.amount > 0 && day.amount >= (highest?.amount ?? 0)) highest = day;
  }
  return highest;
}

export interface Bar {
  // The day it stands for, YYYY-MM-DD.
  date: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

// The chart's viewBox is 300 × 100: 30 slots of 10 units. The highest day
// fills the height; a day above 0 is at least 3 units high so it never looks
// like 0, and a day of 0 draws no bar (UI draft §3.4, Q12).
const SLOT_WIDTH = 10;
const BAR_WIDTH = 7;
const CHART_HEIGHT = 100;
const MIN_BAR_HEIGHT = 3;

export function barsOf(days: readonly StatsDayAmount[]): Bar[] {
  const highest = Math.max(0, ...days.map(({ amount }) => amount));
  const bars: Bar[] = [];
  days.forEach(({ date, amount }, day) => {
    if (amount === 0) return;
    const height = Math.max(MIN_BAR_HEIGHT, (CHART_HEIGHT * amount) / highest);
    bars.push({
      date,
      x: SLOT_WIDTH * day + (SLOT_WIDTH - BAR_WIDTH) / 2,
      y: CHART_HEIGHT - height,
      width: BAR_WIDTH,
      height,
    });
  });
  return bars;
}

// English short forms, read from the YYYY-MM-DD string as a calendar date so
// no time zone shifts it (UI draft Q10).
const dayFormat = new Intl.DateTimeFormat('en', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

function dayParts(date: string): Record<'weekday' | 'day' | 'month', string> {
  const parts = dayFormat.formatToParts(new Date(`${date}T00:00:00Z`));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((each) => each.type === type)?.value ?? '';
  return { weekday: part('weekday'), day: part('day'), month: part('month') };
}

// "15 Nov".
export function shortDateLabel(date: string): string {
  const { day, month } = dayParts(date);
  return `${day} ${month}`;
}

// "Sun 15 Nov".
export function dayLabel(date: string): string {
  const { weekday, day, month } = dayParts(date);
  return `${weekday} ${day} ${month}`;
}

// A day table's row header: "Sun 15 Nov", and "Mon 14 Dec (today)" for
// `today`.
export function dayRowLabel(date: string, today: string): string {
  return date === today ? `${dayLabel(date)} (today)` : dayLabel(date);
}

// "Highest day: 60 reps, Tue 1 Dec"; the plain number without a unit.
export function highestDayText(
  highestDay: StatsDayAmount,
  unit: Unit | null,
): string {
  const amount = unit
    ? formatAmount(highestDay.amount, unit)
    : String(highestDay.amount);
  return `Highest day: ${amount}, ${dayLabel(highestDay.date)}`;
}

// The day table's amount column: "Reps", "Seconds", or "Amount" without a
// unit.
export function unitHeader(unit: Unit | null): string {
  return unit === 'reps' ? 'Reps' : unit === 'seconds' ? 'Seconds' : 'Amount';
}

// The first state after local midnight, or after a sleep across it, asks for
// the new 30 days (§3.4, UI draft §3.2).
export function isNewLocalDate(now: Date, shownTo: string): boolean {
  return localDate(now) !== shownTo;
}

// The exercise whose summary takes focus once `goneId` has no summary any
// more: the next one shown before that still has one, else the previous one,
// else none (UI draft §3.6).
export function summaryNeighbourOf(
  shownBefore: readonly string[],
  shownNow: readonly string[],
  goneId: string,
): string | null {
  const position = shownBefore.indexOf(goneId);
  if (position === -1) return null;
  const isShown = (exerciseId: string) => shownNow.includes(exerciseId);
  return (
    shownBefore.slice(position + 1).find(isShown) ??
    shownBefore.slice(0, position).reverse().find(isShown) ??
    null
  );
}
