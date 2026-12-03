import type {
  Config,
  Exercise,
  Reminder,
  StateResponse,
} from '../../../src/api/contract';

// The contract carries UTC timestamps; build them from local wall-clock time on
// 2026-11-19 ("today") or the day after, so the expected "HH:MM" and local
// date hold in any time zone the tests run in.
export const TODAY = '2026-11-19';
export const TOMORROW = '2026-11-20';

export function isoFromLocalTime(hours: number, minutes: number): string {
  return new Date(2026, 10, 19, hours, minutes).toISOString();
}

export function isoTomorrowAt(hours: number, minutes: number): string {
  return new Date(2026, 10, 20, hours, minutes).toISOString();
}

export function localMoment(hours: number, minutes: number, seconds = 0): Date {
  return new Date(2026, 10, 19, hours, minutes, seconds);
}

export const PUSH_UPS_ID = '3f0c6a8e-6b1d-4c3e-9a57-0d1f2b3c4d5e';
export const PLANK_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
export const DELETED_EXERCISE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
export const PULL_UPS_ID = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
export const SQUATS_ID = '6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c';
export const WALL_SIT_ID = '8b9c0d1e-2f3a-4b4c-8d5e-6f7a8b9c0d1e';
// The id the fake daemon gives the exercise it adds.
export const NEW_EXERCISE_ID = '9c0d1e2f-3a4b-4c5d-9e6f-7a8b9c0d1e2f';
// The id the fake daemon gives the entry it logs.
export const NEW_ENTRY_ID = '0a1b2c3d-4e5f-4061-8728-394a5b6c7d8e';
export const OPEN_REMINDER_ID = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';
export const MISSED_REMINDER_ID = 'd4e5f6a7-b8c9-4dae-9f01-2b3c4d5e6f70';
export const OTHER_MISSED_REMINDER_ID = 'e5f6a7b8-c9d0-4ebf-8012-3c4d5e6f7081';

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

// The state's `meeting` while the mic source sees a meeting that began at
// `since` (AC 5).
export function inMeetingSince(since: string): StateResponse['meeting'] {
  return { inMeeting: true, since, source: 'mic' };
}

// Defaults to no open reminder, not paused, the next one due at 10:45.
export function stateWith(overrides: Partial<StateResponse>): StateResponse {
  return {
    ...stateWithSessionStartedAt(isoFromLocalTime(8, 12)),
    nextDueAt: isoFromLocalTime(10, 45),
    ...overrides,
  };
}

export function exerciseWith(overrides: Partial<Exercise>): Exercise {
  return {
    id: PUSH_UPS_ID,
    name: 'Push-ups',
    unit: 'reps',
    category: 'push',
    defaultTarget: 15,
    favorite: false,
    disabled: false,
    active: true,
    createdAt: '2026-11-01T08:00:00.000Z',
    hasEntries: false,
    ...overrides,
  };
}

export const pushUps = exerciseWith({});
export const plank = exerciseWith({
  id: PLANK_ID,
  name: 'Plank',
  unit: 'seconds',
  category: 'core',
  defaultTarget: 45,
});

// A pending reminder fired at 10:00 suggesting 15 push-ups.
export function reminderWith(overrides: Partial<Reminder>): Reminder {
  return {
    id: OPEN_REMINDER_ID,
    scheduledFor: isoFromLocalTime(10, 0),
    fireTime: isoFromLocalTime(10, 0),
    firedAt: isoFromLocalTime(10, 0),
    status: 'pending',
    snoozeCount: 0,
    nagCount: 0,
    suggestion: {
      exerciseId: PUSH_UPS_ID,
      amount: 15,
      reason: 'Push-ups: starting amount → try 15.',
    },
    ...overrides,
  };
}

// A reminder scheduled at 10:32 today and missed.
export function missedReminderWith(overrides: Partial<Reminder>): Reminder {
  return reminderWith({
    id: MISSED_REMINDER_ID,
    scheduledFor: isoFromLocalTime(10, 32),
    fireTime: isoFromLocalTime(10, 32),
    firedAt: isoFromLocalTime(10, 32),
    status: 'missed',
    nagCount: 2,
    missedAt: isoFromLocalTime(10, 47),
    ...overrides,
  });
}

export function configWith(overrides: Partial<Config>): Config {
  return {
    intervalMinutes: 60,
    snoozeMinutes: 10,
    nagRepeatMinutes: 5,
    maxNags: 2,
    skipReasons: ['tired', 'busy', 'injury', 'meeting'],
    sound: { enabled: true, volume: 0.8 },
    meetings: {
      resumeDelayMinutes: 2,
      mic: {
        enabled: true,
        pollSeconds: 10,
        releaseMinutes: 2,
        stuckWarningMinutes: 120,
        processNames: ['chrome'],
      },
    },
    port: 4777,
    ...overrides,
  };
}
