import type * as Stored from '../domain/types.js';
import type { Exercise, LogEntry, Reminder, Suggestion } from './contract.js';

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
