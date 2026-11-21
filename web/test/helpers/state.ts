import type { StateResponse } from '../../../src/api/contract';

export function stateWithSessionStartedAt(startedAt: string): StateResponse {
  return {
    session: { startedAt },
    openReminder: null,
    nextDueAt: null,
    pause: null,
    meeting: { inMeeting: false, since: null, source: null },
    suggestion: null,
    warnings: [],
  };
}

// The contract carries UTC timestamps; build them from local wall-clock time so
// the expected "HH:MM" holds in any time zone the tests run in.
export function isoFromLocalTime(hours: number, minutes: number): string {
  return new Date(2026, 10, 19, hours, minutes).toISOString();
}
