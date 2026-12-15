import { z } from 'zod';

// The API contract, SPEC §7, with the limits of §3.3. `web/` bundles this file,
// so it imports nothing but zod and declares its shapes itself instead of
// reusing the stored schemas of `src/domain/types.ts`.

const MAX_ENTRIES_PER_REQUEST = 20;
const MAX_PAGE_LIMIT = 500;
const DEFAULT_PAGE_LIMIT = 100;
const MAX_PAGE_OFFSET = 50_000;
const DEFAULT_PAGE_OFFSET = 0;
const STATS_DAYS = 30;

const EARLIEST_TIMESTAMP = Date.parse('2000-01-01T00:00:00Z');

// A32: U+0000–U+001F, U+007F and U+0080–U+009F are exactly the Cc category.
const CONTROL_CHARACTER = /\p{Cc}/u;

function plainText(min: number, max: number) {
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

// Query values arrive as strings: digits only, so '', ' 5' or '1e2' fail
// instead of being coerced.
function queryInteger(min: number, max: number, fallback: number) {
  return z
    .string()
    .regex(/^\d{1,6}$/, { error: 'must be a whole number' })
    .transform(Number)
    .pipe(boundedInteger(min, max))
    .default(fallback);
}

// Errors

export const ErrorCodeSchema = z.enum([
  'invalid_request',
  'unknown_exercise',
  'forbidden_host',
  'forbidden_origin',
  'not_found',
  'reminder_not_open',
  'no_suggestion',
  'exercise_archived',
  'exercise_name_taken',
  'exercise_has_entries',
  'not_paused',
  'limit_reached',
  'payload_too_large',
  'unsupported_media_type',
  'storage_error',
  'internal_error',
  'too_many_streams',
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ErrorBodySchema = z.strictObject({
  error: z.strictObject({
    code: ErrorCodeSchema,
    message: z.string().min(1),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

// Shared shapes, sent as stored (§3.1)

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

// As stored plus the computed `hasEntries` (FR-14, A28).
export const ExerciseSchema = z.strictObject({
  id: z.uuid(),
  name: plainText(1, 60),
  unit: UnitSchema,
  category: CategorySchema,
  defaultTarget: boundedInteger(1, 1000),
  maxTarget: boundedInteger(1, 1000).optional(),
  dailyGoal: boundedInteger(1, 10_000).optional(),
  favorite: z.boolean(),
  disabled: z.boolean(),
  active: z.boolean(),
  createdAt: TimestampSchema,
  hasEntries: z.boolean(),
});
export type Exercise = z.infer<typeof ExerciseSchema>;

export const LogEntrySchema = z.strictObject({
  id: z.uuid(),
  exerciseId: z.uuid(),
  amount: boundedInteger(1, 10_000),
  sets: boundedInteger(1, 100).optional(),
  at: TimestampSchema,
  reminderId: z.uuid().optional(),
  note: plainText(0, 500).optional(),
});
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

export const SuggestionSchema = z.strictObject({
  // May name an exercise deleted since (FR-15).
  exerciseId: z.uuid(),
  amount: boundedInteger(1, 10_000),
  reason: plainText(1, 200),
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

export const ReminderSchema = z.strictObject({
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
});
export type Reminder = z.infer<typeof ReminderSchema>;

// The whole config, nothing filled in (§3.2).
const SoundFileSchema = plainText(1, 4096).regex(/^\/.*\.(oga|ogg|wav)$/, {
  error: 'must be an absolute path ending in .oga, .ogg or .wav',
});

export const ConfigSchema = z.strictObject({
  intervalMinutes: boundedInteger(5, 480),
  snoozeMinutes: boundedInteger(1, 120),
  nagRepeatMinutes: boundedInteger(1, 60),
  maxNags: boundedInteger(0, 10),
  skipReasons: z.array(plainText(1, 40)).max(10),
  sound: z.strictObject({
    enabled: z.boolean(),
    file: SoundFileSchema.optional(),
    nagFile: SoundFileSchema.optional(),
    volume: z.number().min(0).max(1),
  }),
  meetings: z.strictObject({
    resumeDelayMinutes: boundedInteger(0, 30),
    mic: z.strictObject({
      enabled: z.boolean(),
      pollSeconds: boundedInteger(5, 300),
      releaseMinutes: boundedInteger(0, 30),
      stuckWarningMinutes: boundedInteger(30, 1440),
      processNames: z.array(plainText(1, 64)).min(1).max(20),
    }),
  }),
  port: boundedInteger(1024, 65535),
});
export type Config = z.infer<typeof ConfigSchema>;

// State warnings by code (§5).
export const WarningCodeSchema = z.enum([
  'notify_send_missing',
  'notify_send_too_old',
  'sound_player_missing',
  'pactl_missing',
  'sound_file_unusable',
  'storage_write_failed',
  'data_limit_reached',
  'mic_stuck',
  'mic_check_failed',
]);
export type WarningCode = z.infer<typeof WarningCodeSchema>;

export const WarningSchema = z.strictObject({
  code: WarningCodeSchema,
  message: z.string().min(1),
});
export type Warning = z.infer<typeof WarningSchema>;

// Path ids (A34): malformed is 400, well-formed but unknown is 404.

export const ReminderIdParamsSchema = z.strictObject({
  id: z.uuid(),
});
export type ReminderIdParams = z.infer<typeof ReminderIdParamsSchema>;

// GET /api/state

export const StateResponseSchema = z.strictObject({
  session: z.strictObject({
    startedAt: TimestampSchema,
  }),
  openReminder: ReminderSchema.nullable(),
  // Null while a reminder is open, the daemon is paused or
  // data_limit_reached stands (A49).
  nextDueAt: TimestampSchema.nullable(),
  pause: z
    .strictObject({
      until: TimestampSchema,
    })
    .nullable(),
  meeting: z.strictObject({
    inMeeting: z.boolean(),
    since: TimestampSchema.nullable(),
    source: z.literal('mic').nullable(),
  }),
  suggestion: SuggestionSchema.nullable(),
  warnings: z.array(WarningSchema),
});
export type StateResponse = z.infer<typeof StateResponseSchema>;

// GET /api/config

export const ConfigResponseSchema = ConfigSchema;
export type ConfigResponse = z.infer<typeof ConfigResponseSchema>;

// GET /api/exercises

export const ExercisesResponseSchema = z.strictObject({
  exercises: z.array(ExerciseSchema),
});
export type ExercisesResponse = z.infer<typeof ExercisesResponseSchema>;

// Control characters are refused before trimming, so a tab or newline at
// either end is refused rather than trimmed away (A32); the 1–60 bound holds
// for the trimmed name (§3.3).
const ExerciseNameSchema = z
  .string()
  .refine((name) => !CONTROL_CHARACTER.test(name), {
    error: 'must not contain control characters',
  })
  .trim()
  .min(1)
  .max(60);

// POST /api/exercises
// 201. `favorite` and `disabled` default to false. A name another exercise
// has, archived ones included, is 409 exercise_name_taken; exercise number
// 501 is 409 limit_reached (A1, A25).

export const PostExerciseRequestSchema = z
  .strictObject({
    name: ExerciseNameSchema,
    unit: UnitSchema,
    category: CategorySchema,
    defaultTarget: boundedInteger(1, 1000),
    maxTarget: boundedInteger(1, 1000).optional(),
    dailyGoal: boundedInteger(1, 10_000).optional(),
    favorite: z.boolean().optional(),
    disabled: z.boolean().optional(),
  })
  .refine(
    ({ defaultTarget, maxTarget }) =>
      maxTarget === undefined || maxTarget >= defaultTarget,
    { path: ['maxTarget'], error: 'must not be below defaultTarget' },
  );
export type PostExerciseRequest = z.infer<typeof PostExerciseRequestSchema>;

export const PostExerciseResponseSchema = ExerciseSchema;
export type PostExerciseResponse = z.infer<typeof PostExerciseResponseSchema>;

// PATCH /api/exercises/:id
// Any non-empty subset; null clears `maxTarget` or `dailyGoal`. `active` only
// archives: unarchiving is post-MVP (#36). The service refuses `maxTarget`
// below `defaultTarget` after the change with invalid_request, a PATCH of an
// archived exercise with 409 exercise_archived, a taken name with 409
// exercise_name_taken and a unit change on an exercise with entries with 409
// exercise_has_entries (FR-14, A1).

export const ExerciseIdParamsSchema = z.strictObject({
  id: z.uuid(),
});
export type ExerciseIdParams = z.infer<typeof ExerciseIdParamsSchema>;

export const PatchExerciseRequestSchema = z
  .strictObject({
    name: ExerciseNameSchema.optional(),
    unit: UnitSchema.optional(),
    category: CategorySchema.optional(),
    defaultTarget: boundedInteger(1, 1000).optional(),
    maxTarget: boundedInteger(1, 1000).nullable().optional(),
    dailyGoal: boundedInteger(1, 10_000).nullable().optional(),
    favorite: z.boolean().optional(),
    disabled: z.boolean().optional(),
    active: z
      .literal(false, { error: 'must be false: unarchiving is not supported' })
      .optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    error: 'must name at least one field to change',
  });
export type PatchExerciseRequest = z.infer<typeof PatchExerciseRequestSchema>;

export const PatchExerciseResponseSchema = ExerciseSchema;
export type PatchExerciseResponse = z.infer<typeof PatchExerciseResponseSchema>;

// GET /api/entries
// `from` and `to` are local dates, both inclusive, by the entry's `at` (§3.4).

export const EntriesQuerySchema = z.strictObject({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  exerciseId: z.uuid().optional(),
  limit: queryInteger(1, MAX_PAGE_LIMIT, DEFAULT_PAGE_LIMIT),
  offset: queryInteger(0, MAX_PAGE_OFFSET, DEFAULT_PAGE_OFFSET),
});
export type EntriesQuery = z.infer<typeof EntriesQuerySchema>;

export const EntriesResponseSchema = z.strictObject({
  entries: z.array(LogEntrySchema),
  total: z.int().min(0),
});
export type EntriesResponse = z.infer<typeof EntriesResponseSchema>;

// POST /api/entries
// `at` defaults to now; one in the future, or before the fire time of the
// reminder it resolves (A22), is refused by the service with invalid_request.

export const NewEntrySchema = z.strictObject({
  exerciseId: z.uuid(),
  amount: boundedInteger(1, 10_000),
  sets: boundedInteger(1, 100).optional(),
  at: TimestampSchema.optional(),
  note: plainText(0, 500).optional(),
});
export type NewEntry = z.infer<typeof NewEntrySchema>;

export const PostEntriesRequestSchema = z.strictObject({
  entries: z.array(NewEntrySchema).min(1).max(MAX_ENTRIES_PER_REQUEST),
  reminderId: z.uuid().optional(),
});
export type PostEntriesRequest = z.infer<typeof PostEntriesRequestSchema>;

// 201. `reminder` is the reminder the entries resolved, or null.
export const PostEntriesResponseSchema = z.strictObject({
  entries: z.array(LogEntrySchema),
  reminder: ReminderSchema.nullable(),
});
export type PostEntriesResponse = z.infer<typeof PostEntriesResponseSchema>;

export const EntryIdParamsSchema = z.strictObject({
  id: z.uuid(),
});
export type EntryIdParams = z.infer<typeof EntryIdParamsSchema>;

// PATCH /api/entries/:id
// Any non-empty subset; null clears `sets` or `note`. `reminderId` is not
// editable: the entry keeps it and the reminder stays done (A52). The service
// refuses, after a 404 for an unknown entry, an unknown `exerciseId` with
// unknown_exercise, a move to an archived exercise with 409
// exercise_archived (staying on the current archived one is allowed), then an
// `at` in the future with invalid_request; `at` is not checked against the
// reminder's fire time (A52). A PATCH that changes nothing answers 200 with
// no write. Never reschedules (FR-21).

export const PatchEntryRequestSchema = z
  .strictObject({
    exerciseId: z.uuid().optional(),
    amount: boundedInteger(1, 10_000).optional(),
    sets: boundedInteger(1, 100).nullable().optional(),
    at: TimestampSchema.optional(),
    note: plainText(0, 500).nullable().optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    error: 'must name at least one field to change',
  });
export type PatchEntryRequest = z.infer<typeof PatchEntryRequestSchema>;

export const PatchEntryResponseSchema = LogEntrySchema;
export type PatchEntryResponse = z.infer<typeof PatchEntryResponseSchema>;

// DELETE /api/entries/:id
// 204 with no body. Never reschedules and never changes a reminder (A52).

export const DeleteEntryRequestSchema = z.strictObject({});
export type DeleteEntryRequest = z.infer<typeof DeleteEntryRequestSchema>;

// GET /api/reminders
// `from` and `to` are local dates, both inclusive, by the reminder's
// `scheduledFor` day (§3.4).

export const RemindersQuerySchema = z.strictObject({
  status: ReminderStatusSchema.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: queryInteger(1, MAX_PAGE_LIMIT, DEFAULT_PAGE_LIMIT),
  offset: queryInteger(0, MAX_PAGE_OFFSET, DEFAULT_PAGE_OFFSET),
});
export type RemindersQuery = z.infer<typeof RemindersQuerySchema>;

export const RemindersResponseSchema = z.strictObject({
  reminders: z.array(ReminderSchema),
  total: z.int().min(0),
});
export type RemindersResponse = z.infer<typeof RemindersResponseSchema>;

// POST /api/reminders/:id/done

export const DoneRequestSchema = z.strictObject({});
export type DoneRequest = z.infer<typeof DoneRequestSchema>;

export const DoneResponseSchema = z.strictObject({
  reminder: ReminderSchema,
  entries: z.array(LogEntrySchema),
});
export type DoneResponse = z.infer<typeof DoneResponseSchema>;

// POST /api/reminders/:id/snooze

export const SnoozeRequestSchema = z.strictObject({});
export type SnoozeRequest = z.infer<typeof SnoozeRequestSchema>;

export const SnoozeResponseSchema = z.strictObject({
  reminder: ReminderSchema,
});
export type SnoozeResponse = z.infer<typeof SnoozeResponseSchema>;

// POST /api/reminders/:id/skip

export const SkipRequestSchema = z.strictObject({
  reason: plainText(1, 100).optional(),
});
export type SkipRequest = z.infer<typeof SkipRequestSchema>;

export const SkipResponseSchema = z.strictObject({
  reminder: ReminderSchema,
});
export type SkipResponse = z.infer<typeof SkipResponseSchema>;

// POST /api/pause
// Either `minutes` or `until`, never both. An `until` not in the future or
// more than 24 h ahead is refused by the service with invalid_request (A5).

export const PauseRequestSchema = z.union(
  [
    z.strictObject({
      minutes: boundedInteger(1, 1440),
    }),
    z.strictObject({
      until: TimestampSchema,
    }),
  ],
  { error: 'must hold either minutes or until' },
);
export type PauseRequest = z.infer<typeof PauseRequestSchema>;

export const PauseResponseSchema = z.strictObject({
  pause: z.strictObject({
    until: TimestampSchema,
  }),
});
export type PauseResponse = z.infer<typeof PauseResponseSchema>;

// POST /api/resume
// 204 with no body.

export const ResumeRequestSchema = z.strictObject({});
export type ResumeRequest = z.infer<typeof ResumeRequestSchema>;

// GET /api/stats
// Takes no query parameters. Every amount is a whole number in the
// exercise's unit. `totals` holds every exercise with an entry ever, archived
// and disabled ones included, in no set order; names, units and the archived
// mark come from GET /api/exercises. `daily` runs over the last 30 local
// dates, oldest first: `from` is the first, `to` is today, and each day holds
// one amount, 0 included, for every exercise in `totals`, in its order
// (FR-23, §3.4).

export const StatsQuerySchema = z.strictObject({});
export type StatsQuery = z.infer<typeof StatsQuerySchema>;

export const ExerciseTotalsSchema = z.strictObject({
  exerciseId: z.uuid(),
  today: z.int().min(0),
  week: z.int().min(0),
  month: z.int().min(0),
  allTime: z.int().min(0),
});
export type ExerciseTotals = z.infer<typeof ExerciseTotalsSchema>;

export const DayTotalSchema = z.strictObject({
  exerciseId: z.uuid(),
  amount: z.int().min(0),
});
export type DayTotal = z.infer<typeof DayTotalSchema>;

export const StatsDaySchema = z.strictObject({
  date: z.iso.date(),
  totals: z.array(DayTotalSchema),
});
export type StatsDay = z.infer<typeof StatsDaySchema>;

export const StatsResponseSchema = z.strictObject({
  totals: z.array(ExerciseTotalsSchema),
  daily: z.strictObject({
    from: z.iso.date(),
    to: z.iso.date(),
    days: z.array(StatsDaySchema).length(STATS_DAYS),
  }),
});
export type StatsResponse = z.infer<typeof StatsResponseSchema>;

// GET /api/events
// A tab whose browser notification permission is granted connects with
// `?notifications=on`; without it, the tab cannot show notifications. When the
// permission changes, the tab closes its stream and connects again (FR-7).

export const EventsQuerySchema = z.strictObject({
  notifications: z.literal('on').optional(),
});
export type EventsQuery = z.infer<typeof EventsQuerySchema>;

// The data of each Server-Sent Event, by event name (SR-6).

// `state`: the GET /api/state body.
export const StateEventSchema = StateResponseSchema;
export type StateEvent = z.infer<typeof StateEventSchema>;

// `changed`: the UI refetches what it shows of that kind.
export const ChangedEventSchema = z.strictObject({
  kind: z.enum(['exercises', 'entries', 'reminders', 'config']),
});
export type ChangedEvent = z.infer<typeof ChangedEventSchema>;

// `openLogForm`: every connected tab opens the log form for that reminder
// (FR-9).
export const OpenLogFormEventSchema = z.strictObject({
  reminderId: z.uuid(),
});
export type OpenLogFormEvent = z.infer<typeof OpenLogFormEventSchema>;

// `showNotification`: a reminder fired or nags (FR-7, FR-12). Sent instead
// of the desktop notification to every tab that connected with
// `?notifications=on`. The tab shows `title` and `body` as plain text, tagged
// with `reminderId`, so a newer one replaces the older one. `body` is built by
// the daemon with the desktop texts and may hold one line break.
export const ShowNotificationEventSchema = z.strictObject({
  reminderId: z.uuid(),
  title: z.string().min(1).max(100),
  body: z.string().min(1).max(300),
});
export type ShowNotificationEvent = z.infer<typeof ShowNotificationEventSchema>;

// `closeNotification`: the reminder is no longer pending (resolved, snoozed,
// deferred or missed) or the daemon paused or is stopping. Sent to every
// connected tab; a tab that shows no notification for it ignores it (§5).
export const CloseNotificationEventSchema = z.strictObject({
  reminderId: z.uuid(),
});
export type CloseNotificationEvent = z.infer<
  typeof CloseNotificationEventSchema
>;

// The name each event is sent under in its `event:` field.
export const EventNameSchema = z.enum([
  'state',
  'changed',
  'openLogForm',
  'showNotification',
  'closeNotification',
]);
export type EventName = z.infer<typeof EventNameSchema>;

export const EventDataSchemas = {
  state: StateEventSchema,
  changed: ChangedEventSchema,
  openLogForm: OpenLogFormEventSchema,
  showNotification: ShowNotificationEventSchema,
  closeNotification: CloseNotificationEventSchema,
} satisfies Record<EventName, z.ZodType>;
export type EventData = {
  [Name in EventName]: z.infer<(typeof EventDataSchemas)[Name]>;
};
