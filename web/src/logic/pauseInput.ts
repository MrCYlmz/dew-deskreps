import { isOnLaterLocalDate } from './localDate';
import { formatClockTime } from './formatClockTime';

const MIN_PAUSE_MINUTES = 1;
const MAX_PAUSE_MINUTES = 1440;

// Whole minutes from 1 to 1440 as typed, or null (FR-4).
export function parsePauseMinutes(typed: string): number | null {
  if (!/^\d+$/.test(typed)) return null;
  const minutes = Number(typed);
  return minutes >= MIN_PAUSE_MINUTES && minutes <= MAX_PAUSE_MINUTES
    ? minutes
    : null;
}

// The next moment the local clock shows the typed HH:MM: today while it is
// still ahead, to the minute, else tomorrow (AC 14). Null for an incomplete
// time.
export function nextOccurrence(typed: string, now: Date): Date | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(typed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    hours,
    minutes,
  );
  return today > now
    ? today
    : new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        hours,
        minutes,
      );
}

// "12:30 today" or "08:00 tomorrow", for the hint under the Until field.
export function describePauseEnd(end: Date, now: Date): string {
  const time = formatClockTime(end.toISOString());
  return isOnLaterLocalDate(end, now) ? `${time} tomorrow` : `${time} today`;
}
