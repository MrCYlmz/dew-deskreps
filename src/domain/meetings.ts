import type { MeetingCheck } from './ports.js';

const MS_PER_MINUTE = 60_000;

// SPEC §6, MR-2: in a meeting from the first busy check until the mic has
// been free for mic.releaseMinutes.
export interface Meeting {
  since: Date;
  // The first free check since the last busy one.
  freeSince: Date | undefined;
}

export function meetingAfterCheck(
  meeting: Meeting | undefined,
  check: MeetingCheck,
  now: Date,
): Meeting | undefined {
  if (check.busy) {
    return { since: meeting?.since ?? now, freeSince: undefined };
  }
  if (meeting === undefined || meeting.freeSince !== undefined) return meeting;
  return { ...meeting, freeSince: now };
}

// MR-2: the meeting ends at the moment the release has lasted
// releaseMinutes; undefined while the mic is busy.
export function meetingEnd(
  meeting: Meeting,
  releaseMinutes: number,
): Date | undefined {
  return meeting.freeSince === undefined
    ? undefined
    : new Date(meeting.freeSince.getTime() + releaseMinutes * MS_PER_MINUTE);
}

// MR-2: a deferred reminder fires resumeDelayMinutes after the meeting ends.
export function refireTime(
  meetingEndedAt: Date,
  resumeDelayMinutes: number,
): Date {
  return new Date(
    meetingEndedAt.getTime() + resumeDelayMinutes * MS_PER_MINUTE,
  );
}
