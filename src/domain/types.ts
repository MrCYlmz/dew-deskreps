import { z } from 'zod';

// Stored data, SPEC §3.1, with the limits of §3.3. Every object and array is
// `.readonly()`: parsing freezes it and its type is read-only, so the data the
// repository hands out cannot change behind its back.

export const DATA_SCHEMA_VERSION = 1;

export const MAX_EXERCISES = 500;
export const MAX_ENTRIES = 50_000;
export const MAX_REMINDERS = 50_000;

const EARLIEST_TIMESTAMP = Date.parse('2000-01-01T00:00:00Z');

// A32: U+0000–U+001F, U+007F and U+0080–U+009F are exactly the Cc category.
const CONTROL_CHARACTER = /\p{Cc}/u;

export function plainText(min: number, max: number) {
  return z
    .string()
    .min(min)
    .max(max)
    .refine((text) => !CONTROL_CHARACTER.test(text), {
      error: 'must not contain control characters',
    });
}

function boundedInteger(min: number, max: number) {
  return z.int().min(min).max(max);
}

// A33: UTC ending in Z, not before 2000-01-01.
const TimestampSchema = z.iso
  .datetime()
  .refine((timestamp) => Date.parse(timestamp) >= EARLIEST_TIMESTAMP, {
    error: 'must not be before 2000-01-01T00:00:00Z',
  });

export const UnitSchema = z.enum(['reps', 'seconds']);
export type Unit = z.infer<typeof UnitSchema>;

export const CategorySchema = z.enum([
  'push',
  'pull',
  'legs',
  'core',
  'mobility',
]);
export type Category = z.infer<typeof CategorySchema>;

export const ExerciseSchema = z
  .strictObject({
    id: z.uuid(),
    // The API trims names on input, so a stored name is already trimmed.
    name: plainText(1, 60).refine((name) => name.trim() === name, {
      error: 'must not start or end with spaces',
    }),
    unit: UnitSchema,
    category: CategorySchema,
    defaultTarget: boundedInteger(1, 1000),
    maxTarget: boundedInteger(1, 1000).optional(),
    dailyGoal: boundedInteger(1, 10_000).optional(),
    favorite: z.boolean(),
    disabled: z.boolean(),
    active: z.boolean(),
    createdAt: TimestampSchema,
  })
  .refine(
    ({ defaultTarget, maxTarget }) =>
      maxTarget === undefined || maxTarget >= defaultTarget,
    { path: ['maxTarget'], error: 'must not be below defaultTarget' },
  )
  .readonly();
export type Exercise = z.infer<typeof ExerciseSchema>;

export const LogEntrySchema = z
  .strictObject({
    id: z.uuid(),
    exerciseId: z.uuid(),
    amount: boundedInteger(1, 10_000),
    sets: boundedInteger(1, 100).optional(),
    // Loading does not check that it lies in the past (§3.5).
    at: TimestampSchema,
    reminderId: z.uuid().optional(),
    note: plainText(0, 500).optional(),
  })
  .readonly();
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const ReminderStatusSchema = z.enum([
  'pending',
  'snoozed',
  'deferred',
  'done',
  'skipped',
  'missed',
]);
export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;

export const SuggestionSchema = z
  .strictObject({
    // May name an exercise deleted since (FR-15).
    exerciseId: z.uuid(),
    amount: boundedInteger(1, 10_000),
    reason: plainText(1, 200),
  })
  .readonly();
export type Suggestion = z.infer<typeof SuggestionSchema>;

export const ReminderSchema = z
  .strictObject({
    id: z.uuid(),
    scheduledFor: TimestampSchema,
    fireTime: TimestampSchema,
    firedAt: TimestampSchema.optional(),
    status: ReminderStatusSchema,
    deferredBecause: z.literal('meeting').optional(),
    snoozedUntil: TimestampSchema.optional(),
    snoozeCount: boundedInteger(0, 10_000),
    nagCount: boundedInteger(0, 10),
    missedAt: TimestampSchema.optional(),
    skipReason: plainText(1, 100).optional(),
    resolvedAt: TimestampSchema.optional(),
    suggestion: SuggestionSchema.optional(),
  })
  .readonly();
export type Reminder = z.infer<typeof ReminderSchema>;

export const DataFileSchema = z
  .strictObject({
    schemaVersion: z.literal(DATA_SCHEMA_VERSION),
    exercises: z.array(ExerciseSchema).max(MAX_EXERCISES).readonly(),
    entries: z.array(LogEntrySchema).max(MAX_ENTRIES).readonly(),
    reminders: z.array(ReminderSchema).max(MAX_REMINDERS).readonly(),
  })
  .superRefine((file, context) => {
    for (const list of ['exercises', 'entries', 'reminders'] as const) {
      const seen = new Set<string>();
      file[list].forEach(({ id }, index) => {
        if (seen.has(id)) {
          context.addIssue({
            code: 'custom',
            path: [list, index, 'id'],
            message: 'duplicate id',
          });
        }
        seen.add(id);
      });
    }

    const exerciseIds = new Set(file.exercises.map(({ id }) => id));
    const reminderIds = new Set(file.reminders.map(({ id }) => id));
    file.entries.forEach(({ exerciseId, reminderId }, index) => {
      if (!exerciseIds.has(exerciseId)) {
        context.addIssue({
          code: 'custom',
          path: ['entries', index, 'exerciseId'],
          message: 'names no exercise in the file',
        });
      }
      if (reminderId !== undefined && !reminderIds.has(reminderId)) {
        context.addIssue({
          code: 'custom',
          path: ['entries', index, 'reminderId'],
          message: 'names no reminder in the file',
        });
      }
    });
  })
  .readonly();
export type DataFile = z.infer<typeof DataFileSchema>;
