import type { ReminderState } from '../daemon/reminder-service.js';
import type * as Stored from '../domain/types.js';
import type {
  Exercise,
  LogEntry,
  Reminder,
  StateResponse,
  Suggestion,
  WarningCode,
} from './contract.js';

// Stored data mapped field by field to the contract's shapes (SPEC §7), so a
// change to the data file never changes a response unnoticed.

export function exerciseResponse(
  exercise: Stored.Exercise,
  hasEntries: boolean,
): Exercise {
  return {
    id: exercise.id,
    name: exercise.name,
    unit: exercise.unit,
    category: exercise.category,
    defaultTarget: exercise.defaultTarget,
    ...(exercise.maxTarget !== undefined && { maxTarget: exercise.maxTarget }),
    ...(exercise.dailyGoal !== undefined && { dailyGoal: exercise.dailyGoal }),
    favorite: exercise.favorite,
    disabled: exercise.disabled,
    active: exercise.active,
    createdAt: exercise.createdAt,
    hasEntries,
  };
}

export function entryResponse(entry: Stored.LogEntry): LogEntry {
  return {
    id: entry.id,
    exerciseId: entry.exerciseId,
    amount: entry.amount,
    ...(entry.sets !== undefined && { sets: entry.sets }),
    at: entry.at,
    ...(entry.reminderId !== undefined && { reminderId: entry.reminderId }),
    ...(entry.note !== undefined && { note: entry.note }),
  };
}

export function suggestionResponse(suggestion: Stored.Suggestion): Suggestion {
  return {
    exerciseId: suggestion.exerciseId,
    amount: suggestion.amount,
    reason: suggestion.reason,
  };
}

export function reminderResponse(reminder: Stored.Reminder): Reminder {
  return {
    id: reminder.id,
    scheduledFor: reminder.scheduledFor,
    fireTime: reminder.fireTime,
    ...(reminder.firedAt !== undefined && { firedAt: reminder.firedAt }),
    status: reminder.status,
    ...(reminder.deferredBecause !== undefined && {
      deferredBecause: reminder.deferredBecause,
    }),
    ...(reminder.snoozedUntil !== undefined && {
      snoozedUntil: reminder.snoozedUntil,
    }),
    snoozeCount: reminder.snoozeCount,
    nagCount: reminder.nagCount,
    ...(reminder.missedAt !== undefined && { missedAt: reminder.missedAt }),
    ...(reminder.skipReason !== undefined && {
      skipReason: reminder.skipReason,
    }),
    ...(reminder.resolvedAt !== undefined && {
      resolvedAt: reminder.resolvedAt,
    }),
    ...(reminder.suggestion !== undefined && {
      suggestion: suggestionResponse(reminder.suggestion),
    }),
  };
}

// The warnings raised so far, by their SPEC §5 code.
const WARNING_MESSAGES = {
  data_limit_reached:
    'The data file holds the most reminders it can; no new reminder is created',
  storage_write_failed: 'The data file could not be written',
  no_tab_connected:
    'No DeskReps tab is open; keep one open in a pinned tab to log from notifications',
  notify_send_missing:
    'notify-send was not found; reminders show in the web UI only. Install libnotify for desktop notifications',
  notify_send_too_old:
    'notify-send is older than 0.8 or reports no version; reminders show in the web UI only. Update libnotify for desktop notifications',
  sound_player_missing:
    'Neither pw-play nor paplay was found; reminders play no sound',
  sound_file_unusable:
    'The configured sound file cannot be played; the bundled sound plays instead',
  pactl_missing:
    'pactl was not found; meetings are not detected, so reminders can fire during calls. Install pulseaudio-utils for meeting detection',
  mic_check_failed:
    'The microphone check failed; meeting detection keeps its last result until a check succeeds. The daemon log names the reason',
} satisfies Partial<Record<WarningCode, string>>;

export type RaisedWarning = keyof typeof WARNING_MESSAGES;

export function stateResponse(
  state: ReminderState,
  liveWarnings: readonly RaisedWarning[],
): StateResponse {
  return {
    session: { startedAt: state.startedAt.toISOString() },
    openReminder:
      state.openReminder === undefined
        ? null
        : reminderResponse(state.openReminder),
    nextDueAt: state.nextDueAt?.toISOString() ?? null,
    pause:
      state.pausedUntil === undefined
        ? null
        : { until: state.pausedUntil.toISOString() },
    // The mic is the MVP's one meeting source (SPEC §6).
    meeting:
      state.meeting === undefined
        ? { inMeeting: false, since: null, source: null }
        : {
            inMeeting: true,
            since: state.meeting.since.toISOString(),
            source: 'mic',
          },
    suggestion:
      state.suggestion === undefined
        ? null
        : suggestionResponse(state.suggestion),
    warnings: [...state.warnings, ...liveWarnings].map((code) => ({
      code,
      message: WARNING_MESSAGES[code],
    })),
  };
}
