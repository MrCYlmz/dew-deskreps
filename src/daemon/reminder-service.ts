import { randomUUID } from 'node:crypto';

import type { Config } from '../config.js';
import {
  historyPage,
  localDateOf,
  type HistoryPage,
  type HistoryWindow,
} from '../domain/history.js';
import type { Clock, LiveUpdates, Repository } from '../domain/ports.js';
import {
  canResolve,
  canSnooze,
  isOpen,
  openReminderOf,
} from '../domain/reminders.js';
import { placeholderSuggestion } from '../domain/suggestion.js';
import {
  MAX_ENTRIES,
  MAX_REMINDERS,
  type DataFile,
  type LogEntry,
  type Reminder,
  type ReminderStatus,
  type Suggestion,
} from '../domain/types.js';

const MS_PER_MINUTE = 60_000;

export type RefusalCode =
  | 'invalid_request'
  | 'unknown_exercise'
  | 'not_found'
  | 'reminder_not_open'
  | 'no_suggestion'
  | 'exercise_archived'
  | 'limit_reached'
  | 'storage_error';

// A request the service turns down and changes nothing for; the code is the
// API error code of SPEC §7.
export class RequestRefused extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RequestRefused';
    this.code = code;
  }
}

// Fixed, so no path or system message reaches a client (§3.5).
const WRITE_FAILED_MESSAGE = 'The data could not be saved; nothing changed';

export type ServiceWarning = 'data_limit_reached' | 'storage_write_failed';

export interface ReminderState {
  startedAt: Date;
  openReminder: Reminder | undefined;
  nextDueAt: Date | undefined;
  suggestion: Suggestion | undefined;
  warnings: ServiceWarning[];
}

export interface NewEntry {
  exerciseId: string;
  amount: number;
  sets?: number | undefined;
  at?: string | undefined;
  note?: string | undefined;
}

export interface NewEntries {
  entries: readonly NewEntry[];
  reminderId?: string | undefined;
}

export interface EntryFilter extends HistoryWindow {
  exerciseId?: string | undefined;
}

export interface ReminderFilter extends HistoryWindow {
  status?: ReminderStatus | undefined;
}

export interface ReminderService {
  // One scheduler step (SPEC §4.1 timing); resolves even when its write
  // fails (§3.5).
  tick(): Promise<void>;
  state(): ReminderState;
  entries(filter: EntryFilter): HistoryPage<LogEntry>;
  reminders(filter: ReminderFilter): HistoryPage<Reminder>;
  done(id: string): Promise<{ reminder: Reminder; entries: LogEntry[] }>;
  snooze(id: string): Promise<Reminder>;
  skip(id: string, reason?: string): Promise<Reminder>;
  log(
    request: NewEntries,
  ): Promise<{ entries: LogEntry[]; reminder: Reminder | undefined }>;
}

export interface ReminderServiceOptions {
  repository: Repository;
  clock: Clock;
  // Read on use, so a changed config applies from its next use (FR-25).
  config: () => Config;
  startedAt: Date;
  // Every change is published here once written (SPEC §7 Events).
  events: LiveUpdates;
}

// FR-28: the values a reminder fired with stay with it until it closes.
type FiredWith = Pick<Config, 'snoozeMinutes' | 'nagRepeatMinutes' | 'maxNags'>;

export function createReminderService({
  repository,
  clock,
  config,
  startedAt,
  events,
}: ReminderServiceOptions): ReminderService {
  // The state SPEC §3.4 keeps in memory only.
  let intervalStart = startedAt;
  let firedWith: { reminderId: string; values: FiredWith } | undefined;
  // A scheduler transition whose write failed, written with the next write
  // (§3.5).
  let unwritten: DataFile | undefined;
  let writeFailed = false;
  let reminderLimitHit = false;
  let queue: Promise<unknown> = Promise.resolve();
  // A43: the suggestion depends on the day, so the first tick of a new local
  // day sends the state even when nothing else changed.
  let tickDay = localDateOf(startedAt.toISOString());
  let newDay = false;

  function current(): DataFile {
    return unwritten ?? repository.data();
  }

  // Every change runs here, one at a time, and decides on the data the one
  // before left: of two requests resolving the same reminder, the second
  // finds it closed. Whatever it changed in the state, a refused request's
  // storage_write_failed included, goes out before it resolves.
  function serialized<T>(step: () => Promise<T>): Promise<T> {
    const result = queue.then(async () => {
      const before = stateKey();
      try {
        return await step();
      } finally {
        if (newDay || stateKey() !== before) events.stateChanged();
        newDay = false;
      }
    });
    queue = result.catch(() => undefined);
    return result;
  }

  function stateKey(): string {
    return JSON.stringify(currentState());
  }

  // A53: an exercise's hasEntries changes with its first entry.
  function publishEntries(
    data: DataFile,
    added: readonly LogEntry[],
    resolvedReminder: boolean,
  ): void {
    if (resolvedReminder) events.changed('reminders');
    events.changed('entries');
    const logged = new Set(data.entries.map(({ exerciseId }) => exerciseId));
    if (added.some(({ exerciseId }) => !logged.has(exerciseId))) {
      events.changed('exercises');
    }
  }

  // All writes pass through `serialized`, so `next` was built from the data
  // the repository holds, plus an unwritten transition.
  async function write(next: DataFile): Promise<void> {
    await repository.update(() => next);
    unwritten = undefined;
    writeFailed = false;
  }

  // A request's write is all or nothing.
  async function writeRequest(next: DataFile): Promise<void> {
    try {
      await write(next);
    } catch (error) {
      writeFailed = true;
      throw new RequestRefused('storage_error', WRITE_FAILED_MESSAGE, {
        cause: error,
      });
    }
  }

  async function writeTransition(next: DataFile): Promise<void> {
    try {
      await write(next);
    } catch {
      unwritten = next;
      writeFailed = true;
    }
  }

  // A25: only a smaller data file lowers the count.
  function limitStands(data: DataFile): boolean {
    return reminderLimitHit && data.reminders.length >= MAX_REMINDERS;
  }

  function dueAt(): Date {
    return minutesAfter(intervalStart, config().intervalMinutes);
  }

  // FR-2: closing the open reminder starts the next interval.
  function closedOpenReminder(now: Date): void {
    intervalStart = now;
    firedWith = undefined;
  }

  // After entries are stored: resolving the open reminder starts the next
  // interval (FR-2); with none open, a later entry moves the interval start
  // to its `at` (FR-6).
  function followEntries(
    data: DataFile,
    resolved: Reminder | undefined,
    entryTimes: readonly number[],
    now: Date,
  ): void {
    if (resolved !== undefined && isOpen(resolved)) {
      closedOpenReminder(now);
      return;
    }
    if (openReminderOf(data.reminders) !== undefined) return;
    const latest = Math.max(...entryTimes);
    if (latest > intervalStart.getTime()) intervalStart = new Date(latest);
  }

  function firedValues(reminder: Reminder): FiredWith {
    if (firedWith?.reminderId === reminder.id) return firedWith.values;
    // An open reminder from an earlier run, until FR-27 (#21) marks those
    // missed at startup.
    return configuredValues();
  }

  function configuredValues(): FiredWith {
    const { snoozeMinutes, nagRepeatMinutes, maxNags } = config();
    return { snoozeMinutes, nagRepeatMinutes, maxNags };
  }

  function findReminder(data: DataFile, id: string): Reminder {
    const reminder = data.reminders.find((stored) => stored.id === id);
    if (reminder === undefined) {
      throw new RequestRefused('not_found', 'No such reminder');
    }
    return reminder;
  }

  function resolvable(data: DataFile, id: string): Reminder {
    const reminder = findReminder(data, id);
    if (!canResolve(reminder)) {
      throw new RequestRefused(
        'reminder_not_open',
        `The reminder is ${reminder.status}`,
      );
    }
    return reminder;
  }

  function ensureEntryRoom(data: DataFile, added: number): void {
    if (data.entries.length + added > MAX_ENTRIES) {
      throw new RequestRefused(
        'limit_reached',
        `At most ${String(MAX_ENTRIES)} entries can be stored`,
      );
    }
  }

  function checkExercises(data: DataFile, entries: readonly NewEntry[]): void {
    const named = entries.map(({ exerciseId }) =>
      data.exercises.find(({ id }) => id === exerciseId),
    );
    const unknown = named.indexOf(undefined);
    if (unknown !== -1) {
      throw new RequestRefused(
        'unknown_exercise',
        `entries.${String(unknown)}.exerciseId names no exercise`,
      );
    }
    // A2: a disabled exercise can be logged, an archived one cannot.
    const archived = named.findIndex((exercise) => exercise?.active === false);
    if (archived !== -1) {
      throw new RequestRefused(
        'exercise_archived',
        `entries.${String(archived)}.exerciseId names an archived exercise`,
      );
    }
  }

  function currentState(): ReminderState {
    const data = current();
    const openReminder = openReminderOf(data.reminders);
    const limited = limitStands(data);
    return {
      startedAt,
      openReminder,
      // §7, A49: no next due time while a reminder is open or the limit
      // stands.
      nextDueAt: openReminder === undefined && !limited ? dueAt() : undefined,
      suggestion: placeholderSuggestion(data.exercises, data.reminders),
      warnings: [
        ...(limited ? (['data_limit_reached'] as const) : []),
        ...(writeFailed ? (['storage_write_failed'] as const) : []),
      ],
    };
  }

  function window(filter: HistoryWindow): HistoryWindow {
    const { from, to } = filter;
    if (from !== undefined && to !== undefined && from > to) {
      throw new RequestRefused(
        'invalid_request',
        'from must not be later than to',
      );
    }
    return filter;
  }

  return {
    tick: () =>
      serialized(async () => {
        const now = clock.now();
        const day = localDateOf(now.toISOString());
        if (day !== tickDay) {
          tickDay = day;
          newDay = true;
        }
        const data = current();
        const open = openReminderOf(data.reminders);
        if (open !== undefined) {
          if (
            open.status === 'snoozed' &&
            open.snoozedUntil !== undefined &&
            Date.parse(open.snoozedUntil) <= now.getTime()
          ) {
            await writeTransition(withReminder(data, refired(open, now)));
            events.changed('reminders');
          }
          return;
        }

        const due = dueAt();
        if (now < due) return;
        if (data.reminders.length >= MAX_REMINDERS) {
          reminderLimitHit = true;
          return;
        }
        reminderLimitHit = false;
        const suggestion = placeholderSuggestion(
          data.exercises,
          data.reminders,
        );
        const created: Reminder = {
          id: randomUUID(),
          scheduledFor: due.toISOString(),
          fireTime: now.toISOString(),
          firedAt: now.toISOString(),
          status: 'pending',
          snoozeCount: 0,
          nagCount: 0,
          ...(suggestion !== undefined && { suggestion }),
        };
        firedWith = { reminderId: created.id, values: configuredValues() };
        await writeTransition({
          ...data,
          reminders: [...data.reminders, created],
        });
        events.changed('reminders');
      }),

    state: currentState,

    entries(filter) {
      const { exerciseId } = filter;
      return historyPage(
        current().entries.filter(
          (entry) =>
            exerciseId === undefined || entry.exerciseId === exerciseId,
        ),
        ({ at }) => at,
        window(filter),
      );
    },

    reminders(filter) {
      const { status } = filter;
      return historyPage(
        current().reminders.filter(
          (reminder) => status === undefined || reminder.status === status,
        ),
        ({ scheduledFor }) => scheduledFor,
        window(filter),
      );
    },

    // FR-8
    done: (id) =>
      serialized(async () => {
        const now = clock.now();
        const data = current();
        const reminder = resolvable(data, id);
        const { suggestion } = reminder;
        const exercise = data.exercises.find(
          ({ id: exerciseId }) => exerciseId === suggestion?.exerciseId,
        );
        // A suggestion whose exercise was deleted counts as none.
        if (suggestion === undefined || exercise === undefined) {
          throw new RequestRefused(
            'no_suggestion',
            'The reminder has no suggestion to log',
          );
        }
        if (!exercise.active) {
          throw new RequestRefused(
            'exercise_archived',
            'The suggested exercise is archived',
          );
        }
        ensureEntryRoom(data, 1);

        const entry: LogEntry = {
          id: randomUUID(),
          exerciseId: exercise.id,
          amount: suggestion.amount,
          at: now.toISOString(),
          reminderId: reminder.id,
        };
        const resolved = closed(reminder, 'done', now);
        await writeRequest({
          ...withReminder(data, resolved),
          entries: [...data.entries, entry],
        });
        followEntries(data, reminder, [now.getTime()], now);
        publishEntries(data, [entry], true);
        return { reminder: resolved, entries: [entry] };
      }),

    // FR-10
    snooze: (id) =>
      serialized(async () => {
        const now = clock.now();
        const data = current();
        const reminder = findReminder(data, id);
        if (!canSnooze(reminder)) {
          throw new RequestRefused(
            'reminder_not_open',
            `The reminder is ${reminder.status}`,
          );
        }
        const snoozed: Reminder = {
          ...reminder,
          status: 'snoozed',
          snoozeCount: reminder.snoozeCount + 1,
          snoozedUntil: minutesAfter(
            now,
            firedValues(reminder).snoozeMinutes,
          ).toISOString(),
        };
        await writeRequest(withReminder(data, snoozed));
        events.changed('reminders');
        return snoozed;
      }),

    // FR-11; skipping a missed reminder moves nothing (A4).
    skip: (id, reason) =>
      serialized(async () => {
        const now = clock.now();
        const data = current();
        const reminder = resolvable(data, id);
        const skipped: Reminder = {
          ...closed(reminder, 'skipped', now),
          ...(reason !== undefined && { skipReason: reason }),
        };
        await writeRequest(withReminder(data, skipped));
        if (isOpen(reminder)) closedOpenReminder(now);
        events.changed('reminders');
        return skipped;
      }),

    // FR-6, FR-28, A21, A22
    log: (request) =>
      serialized(async () => {
        const now = clock.now();
        const data = current();
        const target =
          request.reminderId === undefined
            ? undefined
            : resolvable(data, request.reminderId);
        checkExercises(data, request.entries);

        const timed = request.entries.map((input) => ({
          input,
          time: input.at === undefined ? now.getTime() : Date.parse(input.at),
        }));
        timed.forEach(({ time }, index) => {
          if (time > now.getTime()) {
            throw new RequestRefused(
              'invalid_request',
              `entries.${String(index)}.at must not be in the future`,
            );
          }
          if (target !== undefined && time < Date.parse(target.fireTime)) {
            throw new RequestRefused(
              'invalid_request',
              `entries.${String(index)}.at must not be before the reminder's fire time`,
            );
          }
        });
        ensureEntryRoom(data, request.entries.length);

        // Without a reminderId, an entry at or after the open reminder's
        // fire time resolves it, and only such entries get its id.
        const open = openReminderOf(data.reminders);
        const resolvesOpen = (time: number) =>
          open !== undefined && time >= Date.parse(open.fireTime);
        const resolving =
          target ??
          (timed.some(({ time }) => resolvesOpen(time)) ? open : undefined);

        const entries = timed.map(({ input, time }): LogEntry => {
          const reminderId =
            target?.id ?? (resolvesOpen(time) ? open?.id : undefined);
          return {
            id: randomUUID(),
            exerciseId: input.exerciseId,
            amount: input.amount,
            ...(input.sets !== undefined && { sets: input.sets }),
            // SR-5: the normal form, so a long fraction does not grow the file.
            at: new Date(time).toISOString(),
            ...(reminderId !== undefined && { reminderId }),
            ...(input.note !== undefined && { note: input.note }),
          };
        });
        const resolved =
          resolving === undefined ? undefined : closed(resolving, 'done', now);
        await writeRequest({
          ...(resolved === undefined ? data : withReminder(data, resolved)),
          entries: [...data.entries, ...entries],
        });
        followEntries(
          data,
          resolving,
          timed.map(({ time }) => time),
          now,
        );
        publishEntries(data, entries, resolved !== undefined);
        return { entries, reminder: resolved };
      }),
  };
}

function minutesAfter(time: Date, minutes: number): Date {
  return new Date(time.getTime() + minutes * MS_PER_MINUTE);
}

function withReminder(data: DataFile, changed: Reminder): DataFile {
  return {
    ...data,
    reminders: data.reminders.map((reminder) =>
      reminder.id === changed.id ? changed : reminder,
    ),
  };
}

// snoozedUntil is set only while snoozed (SPEC §3.1).
function withoutSnoozedUntil(reminder: Reminder): Reminder {
  const copy = { ...reminder };
  delete copy.snoozedUntil;
  return copy;
}

// FR-28: a re-fire keeps scheduledFor, fireTime and the suggestion.
function refired(reminder: Reminder, now: Date): Reminder {
  return {
    ...withoutSnoozedUntil(reminder),
    status: 'pending',
    firedAt: now.toISOString(),
    nagCount: 0,
  };
}

// missedAt stays on a missed reminder resolved later (FR-28).
function closed(
  reminder: Reminder,
  status: 'done' | 'skipped',
  now: Date,
): Reminder {
  return {
    ...withoutSnoozedUntil(reminder),
    status,
    resolvedAt: now.toISOString(),
  };
}
