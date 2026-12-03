import type { StateResponse } from '../../../src/api/contract';
import { formatClockTime } from './formatClockTime';
import { localDate } from './localDate';

type Meeting = StateResponse['meeting'];

// The word shown for each meeting source; a later source adds its word here.
const sourceWords: Record<NonNullable<Meeting['source']>, string> = {
  mic: 'mic',
};

const dayAndMonth = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
});

function describeStart(since: string, now: Date): string {
  const start = new Date(since);
  const time = formatClockTime(since);
  const startDate = localDate(start);
  if (startDate === localDate(now)) return time;
  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  );
  if (startDate === localDate(yesterday)) return `${time} yesterday`;
  return `${time} on ${dayAndMonth.format(start)}`;
}

// What follows "In meeting" in the meeting status line (MR-4, UI draft §3.2),
// e.g. " since 13:02 · source: mic".
export function meetingStatusDetail(meeting: Meeting, now: Date): string {
  const since = meeting.since
    ? ` since ${describeStart(meeting.since, now)}`
    : '';
  const source = meeting.source
    ? ` · source: ${sourceWords[meeting.source]}`
    : '';
  return `${since}${source}`;
}

export type DeferredWait = 'meeting' | 'resume' | 'pause';

// What a deferred reminder waits for (UI draft §3.4): the meeting to end, or,
// once it has ended, its re-fire after the resume delay or after the pause.
export function deferredWaitOf(
  deferredBecause: 'meeting' | undefined,
  state: Pick<StateResponse, 'meeting' | 'pause'>,
): DeferredWait {
  if (!deferredBecause || state.meeting.inMeeting) return 'meeting';
  return state.pause ? 'pause' : 'resume';
}
