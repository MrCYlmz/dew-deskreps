import { formatClockTime } from './formatClockTime';
import { isOnLaterLocalDate } from './localDate';

// Local HH:MM, with " tomorrow" when the time falls on a later local date than
// `now` (UI draft §2.3).
export function formatDueTime(iso: string, now: Date): string {
  const time = formatClockTime(iso);
  return isOnLaterLocalDate(new Date(iso), now) ? `${time} tomorrow` : time;
}
