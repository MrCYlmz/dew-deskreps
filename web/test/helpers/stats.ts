import type { ExerciseTotals, StatsResponse } from '../../../src/api/contract';
import {
  PLANK_ID,
  PULL_UPS_ID,
  PUSH_UPS_ID,
  TODAY,
  WALL_SIT_ID,
} from './state';

const STATS_DAYS = 30;

// The YYYY-MM-DD date `days` before `date`, counted on the calendar, so it
// holds in any time zone the tests run in.
function dateBefore(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const moment = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  moment.setUTCDate(moment.getUTCDate() - days);
  return moment.toISOString().slice(0, 10);
}

// 30 days of amounts, 0 except at the given places: 0 is the first day, 29
// is today.
export function amountsAt(amounts: Record<number, number>): number[] {
  return Array.from({ length: STATS_DAYS }, (_, day) => amounts[day] ?? 0);
}

interface StatsOptions {
  totals?: ExerciseTotals[];
  // Today, the last of the 30 days.
  to?: string;
  // Per exercise id, its 30 amounts, oldest first; an exercise left out has
  // 0 on every day.
  amounts?: Record<string, number[]>;
}

// As GET /api/stats answers: every day lists every exercise of `totals`, in
// its order (SPEC §7).
export function statsWith({
  totals = [],
  to = TODAY,
  amounts = {},
}: StatsOptions): StatsResponse {
  const days = Array.from({ length: STATS_DAYS }, (_, day) => ({
    date: dateBefore(to, STATS_DAYS - 1 - day),
    totals: totals.map(({ exerciseId }) => ({
      exerciseId,
      amount: amounts[exerciseId]?.[day] ?? 0,
    })),
  }));
  return {
    totals,
    daily: { from: dateBefore(to, STATS_DAYS - 1), to, days },
  };
}

export function totalsWith(
  exerciseId: string,
  today: number,
  week: number,
  month: number,
  allTime: number,
): ExerciseTotals {
  return { exerciseId, today, week, month, allTime };
}

// The fixture's 30 days run from Wed 21 Oct (day 0) to Thu 19 Nov 2026
// (day 29, TODAY); Mon 16 Nov starts this week, 1 Nov (day 11) this month.

// Highest on Mon 2 Nov and Tue 10 Nov alike; 1 rep on Mon 26 Oct among 60s.
export const pushUpsDays = amountsAt({ 5: 1, 12: 60, 20: 60, 27: 25, 29: 20 });
export const plankDays = amountsAt({ 0: 45, 15: 60, 28: 90, 29: 45 });
export const pullUpsDays = amountsAt({ 27: 1 });

export const pushUpsTotals = totalsWith(PUSH_UPS_ID, 20, 45, 165, 1250);
export const plankTotals = totalsWith(PLANK_ID, 45, 135, 195, 600);
// Disabled (`pullUps`): logged once this week.
export const pullUpsTotals = totalsWith(PULL_UPS_ID, 0, 1, 1, 1);
// Archived (`wallSit`): logged only before the last 30 days.
export const wallSitTotals = totalsWith(WALL_SIT_ID, 0, 0, 0, 300);

// Four logged exercises in the daemon's order, which is not the view's; the
// view sorts them by name: Plank, Pull-ups, Push-ups, Wall sit.
export const fourExercisesStats = statsWith({
  totals: [wallSitTotals, pushUpsTotals, plankTotals, pullUpsTotals],
  amounts: {
    [PUSH_UPS_ID]: pushUpsDays,
    [PLANK_ID]: plankDays,
    [PULL_UPS_ID]: pullUpsDays,
  },
});
