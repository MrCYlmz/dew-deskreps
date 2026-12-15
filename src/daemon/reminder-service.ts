import { randomUUID } from 'node:crypto';

import { MAX_PAUSE_MINUTES, type Config } from '../config.js';
import {
  historyPage,
  localDateOf,
  type HistoryPage,
  type HistoryWindow,
} from '../domain/history.js';
import { reminderTexts } from '../domain/notification-texts.js';
import type {
  ChangeKind,
  Clock,
  LiveUpdates,
  Logger,
  NotificationAction,
  Notifier,
  OpenNotification,
  ReminderNotice,
  Repository,
  SoundPlayer,
} from '../domain/ports.js';
import {
  canResolve,
  canSnooze,
  isOpen,
  openReminderOf,
} from '../domain/reminders.js';
import { computeStats, type Stats } from '../domain/stats.js';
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
import { describeForLog } from '../storage/errors.js';

const MS_PER_MINUTE = 60_000;

export type RefusalCode =
  | 'invalid_request'
  | 'unknown_exercise'
  | 'not_found'
  | 'reminder_not_open'
  | 'no_suggestion'
  | 'exercise_archived'
  | 'exercise_name_taken'
  | 'exercise_has_entries'
  | 'limit_reached'
  | 'not_paused'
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
  pausedUntil: Date | undefined;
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

// FR-21: null clears `sets` or `note`; `reminderId` is not editable (A52).
export interface EntryChanges {
  exerciseId?: string | undefined;
  amount?: number | undefined;
  sets?: number | null | undefined;
  at?: string | undefined;
  note?: string | null | undefined;
}

// FR-4: a pause for a number of minutes or until a time.
export type PauseRequest = { minutes: number } | { until: string };

export interface EntryFilter extends HistoryWindow {
  exerciseId?: string | undefined;
}

export interface ReminderFilter extends HistoryWindow {
  status?: ReminderStatus | undefined;
}

// What a request's change makes of the stored data: `next` is written, and
// undefined writes nothing; `answer` is what the request resolves to.
export interface DataChange<T> {
  next: DataFile | undefined;
  answer: T;
}

export interface ReminderService {
  // One scheduler step (SPEC §4.1 timing); resolves even when its write
  // fails (§3.5).
  tick(): Promise<void>;
  // The scheduler step after a wake, `sleptMs` after the step before
  // (FR-5, A6).
  wake(sleptMs: number): Promise<void>;
  state(): ReminderState;
  entries(filter: EntryFilter): HistoryPage<LogEntry>;
  reminders(filter: ReminderFilter): HistoryPage<Reminder>;
  // FR-23, by the clock's local date.
  stats(): Stats;
  done(id: string): Promise<{ reminder: Reminder; entries: LogEntry[] }>;
  snooze(id: string): Promise<Reminder>;
  skip(id: string, reason?: string): Promise<Reminder>;
  log(
    request: NewEntries,
  ): Promise<{ entries: LogEntry[]; reminder: Reminder | undefined }>;
  // FR-21: neither reschedules nor changes a reminder (A52).
  editEntry(id: string, changes: EntryChanges): Promise<LogEntry>;
  deleteEntry(id: string): Promise<void>;
  // Resolves to the pause's end.
  pause(request: PauseRequest): Promise<Date>;
  resume(): Promise<void>;
  // A request's change of stored data of `kind`, run in turn with every other
  // change on the data the one before left. The write is all or nothing; once
  // written, `kind` is published as changed.
  changeData<T>(
    kind: ChangeKind,
    change: (data: DataFile, now: Date) => DataChange<T>,
  ): Promise<T>;
  isPaused(): boolean;
  // Runs after each manual resume and each resume at `until`, once the
  // resume's changes are made; not when a long sleep ends a pause.
  onResumed(listener: () => void): void;
  // FR-27: every open reminder becomes missed at `at`, in one write.
  markOpenRemindersMissed(at: Date): Promise<void>;
  // The daemon's stop has begun: no notification is shown and no
  // notification action is taken from now on (AC 16). The tabs are told to
  // close the open notification at once; the stop itself ends its process.
  beginStop(): void;
}

export interface ReminderServiceOptions {
  repository: Repository;
  clock: Clock;
  // Read on use, so a changed config applies from its next use (FR-25).
  config: () => Config;
  startedAt: Date;
  // Every change is published here once written (SPEC §7 Events).
  events: LiveUpdates;
  // A fire's notification and sound (FR-7, SPEC §5).
  notifier: Notifier;
  sound: SoundPlayer;
  logger: Logger;
}

// FR-28: the values a reminder fired with stay with it until it closes.
type FiredWith = Pick<Config, 'snoozeMinutes' | 'nagRepeatMinutes' | 'maxNags'>;

export function createReminderService({
  repository,
  clock,
  config,
  startedAt,
  events,
  notifier,
  sound,
  logger,
}: ReminderServiceOptions): ReminderService {
  // The state SPEC §3.4 keeps in memory only.
  let intervalStart = startedAt;
  let firedWith: { reminderId: string; values: FiredWith } | undefined;
  let lastNag: { reminderId: string; at: Date } | undefined;
  // The reminder whose nag or missed write failed and was logged, until one
  // of its nag or missed writes succeeds (AC 9).
  let failureLoggedFor: string | undefined;
  let pausedUntil: Date | undefined;
  const resumedListeners: (() => void)[] = [];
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
  // SPEC §5 lifecycle: at most one notification, for the pending reminder;
  // `desktop` is undefined when it shows in the tabs (FR-7, A60).
  let shown:
    { reminderId: string; desktop: OpenNotification | undefined } | undefined;
  // A reminder this step made pending or nagged, to notify once the step
  // ends.
  let fired: Reminder | undefined;
  let nagged: Reminder | undefined;
  let stopping = false;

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
        followNotification();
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

  // A53: an exercise's hasEntries changes with its first or last entry.
  function publishEntries(
    before: readonly LogEntry[],
    after: readonly LogEntry[],
    resolvedReminder: boolean,
  ): void {
    if (resolvedReminder) events.changed('reminders');
    events.changed('entries');
    const loggedBefore = loggedExercises(before);
    const loggedAfter = loggedExercises(after);
    if (
      loggedBefore.size !== loggedAfter.size ||
      [...loggedAfter].some((exerciseId) => !loggedBefore.has(exerciseId))
    ) {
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

  // AC 9 (GH-8): a nag or missed step whose write failed is not kept, so a
  // later tick takes it again; a failure that repeats on each retry is logged
  // once. Resolves to whether it was written.
  async function writeStep(
    next: DataFile,
    reminderId: string,
    stepName: 'nag' | 'missed marking',
  ): Promise<boolean> {
    try {
      await write(next);
      if (failureLoggedFor === reminderId) failureLoggedFor = undefined;
      return true;
    } catch (error) {
      writeFailed = true;
      if (failureLoggedFor === reminderId) return false;
      failureLoggedFor = reminderId;
      logger.warn(
        `the ${stepName} of reminder ${reminderId} could not be saved: ${describeForLog(error)}`,
      );
      return false;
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
    lastNag = undefined;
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
    // An open reminder this service did not fire.
    return configuredValues();
  }

  function configuredValues(): FiredWith {
    const { snoozeMinutes, nagRepeatMinutes, maxNags } = config();
    return { snoozeMinutes, nagRepeatMinutes, maxNags };
  }

  // After every step (SPEC §5 lifecycle, SR-13): the notification closes
  // once its reminder leaves pending by any path, or a pause starts; a
  // reminder the step fired or nagged plays its sound and gets a new one,
  // in the tabs that can show it, else on the desktop (FR-7, FR-12, A60).
  function followNotification(): void {
    const open = openReminderOf(current().reminders);
    const stillShown =
      shown !== undefined &&
      fired === undefined &&
      nagged === undefined &&
      pausedUntil === undefined &&
      open?.id === shown.reminderId &&
      open.status === 'pending';
    const firing = fired ?? nagged;
    const toTabs = firing !== undefined && events.canShowNotifications();
    if (shown !== undefined && !stillShown) {
      shown.desktop?.close();
      // FR-12: a nag shown in the tabs again replaces the old one there
      // through its tag; a nag moving to the desktop leaves none behind.
      const renewed = firing?.id === shown.reminderId;
      if (!renewed || (shown.desktop === undefined && !toTabs)) {
        events.closeNotification(shown.reminderId);
      }
      shown = undefined;
    }
    const soundName = fired === undefined ? 'nag' : 'reminder';
    fired = undefined;
    nagged = undefined;
    if (firing === undefined || pausedUntil !== undefined || stopping) return;
    const playing =
      soundName === 'nag' ? sound.playNag() : sound.playReminder();
    playing.catch((error: unknown) => {
      logger.warn(`the ${soundName} sound failed: ${messageOf(error)}`);
    });
    if (toTabs) {
      events.showNotification(firing.id, reminderTexts(noticeFor(firing)));
      shown = { reminderId: firing.id, desktop: undefined };
      return;
    }
    const notification = notifier.showReminder(noticeFor(firing));
    shown = { reminderId: firing.id, desktop: notification };
    void notification.outcome.then((action) =>
      serialized(() => actOn(notification, firing.id, action)).catch(
        (error: unknown) => {
          logger.error(
            `the notification action for reminder ${firing.id} failed: ${messageOf(error)}`,
          );
        },
      ),
    );
  }

  // FR-8: a suggestion is usable while its exercise exists and is not
  // archived; a disabled one stays usable (A2).
  function noticeFor(reminder: Reminder): ReminderNotice {
    const { suggestion } = reminder;
    const exercise = current().exercises.find(
      ({ id }) => id === suggestion?.exerciseId,
    );
    return {
      suggestion:
        suggestion === undefined || exercise?.active !== true
          ? undefined
          : {
              exerciseName: exercise.name,
              amount: suggestion.amount,
              unit: exercise.unit,
            },
      snoozeMinutes: firedValues(reminder).snoozeMinutes,
    };
  }

  // FR-8–FR-11. An action from a notification that was closed or replaced is
  // ignored (SR-13); a refused one changes nothing and is logged (A23).
  async function actOn(
    notification: OpenNotification,
    reminderId: string,
    action: NotificationAction | undefined,
  ): Promise<void> {
    if (stopping || shown?.desktop !== notification) return;
    if (action === undefined) {
      // notify-send missing or failing is logged where it happens (AC 9).
      if (!notification.shown) return;
      // Q5: the reminder stays pending until a nag or a re-fire.
      logger.info(
        `the notification of reminder ${reminderId} ended without an action`,
      );
      return;
    }
    if (action === 'default') {
      if (events.hasClients()) {
        events.openLogForm(reminderId);
        return;
      }
      // FR-9, A58: handed to the tab the browser opens, while the reminder is
      // not done or skipped. Not awaited: xdg-open may take up to its timeout,
      // and other actions wait behind this one.
      const dropHandoff = events.handOffLogForm(reminderId, () =>
        current().reminders.some(
          (reminder) => reminder.id === reminderId && canResolve(reminder),
        ),
      );
      void notifier.openBrowser().then((opened) => {
        // A59: a failure is logged by the notifier, nothing else.
        if (!opened) dropHandoff();
      });
      return;
    }
    const resolve = {
      done: resolveDone,
      snooze: snoozeReminder,
      skip: skipReminder,
    }[action];
    try {
      await resolve(reminderId);
    } catch (error) {
      if (!(error instanceof RequestRefused)) throw error;
      logger.warn(
        `${action} from the notification of reminder ${reminderId} was refused: ${error.code}`,
      );
    }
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

  function findEntry(data: DataFile, id: string): LogEntry {
    const entry = data.entries.find((stored) => stored.id === id);
    if (entry === undefined) {
      throw new RequestRefused('not_found', 'No such entry');
    }
    return entry;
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
      // §7, A49: no next due time while a reminder is open, the daemon is
      // paused or the limit stands.
      nextDueAt:
        openReminder === undefined && pausedUntil === undefined && !limited
          ? dueAt()
          : undefined,
      pausedUntil,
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

  // FR-4, A5: at resume an open pending reminder re-fires, and so does a
  // snoozed one whose snooze ran out; undefined when nothing changes.
  function resumedReminder(data: DataFile, now: Date): Reminder | undefined {
    const open = openReminderOf(data.reminders);
    if (
      open === undefined ||
      (open.status !== 'pending' && !snoozeRanOut(open, now))
    ) {
      return undefined;
    }
    return refired(open, now);
  }

  // FR-4: the interval restarts at the resume.
  function resumed(now: Date): void {
    pausedUntil = undefined;
    intervalStart = now;
    for (const listener of resumedListeners) listener();
  }

  // Resolves to whether any reminder was marked.
  async function markMissed(at: Date): Promise<boolean> {
    const data = current();
    firedWith = undefined;
    lastNag = undefined;
    if (!data.reminders.some(isOpen)) return false;
    await writeTransition({
      ...data,
      reminders: data.reminders.map((reminder) =>
        isOpen(reminder) ? missed(reminder, at) : reminder,
      ),
    });
    return true;
  }

  // FR-8
  async function resolveDone(
    id: string,
  ): Promise<{ reminder: Reminder; entries: LogEntry[] }> {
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
    publishEntries(data.entries, [...data.entries, entry], true);
    return { reminder: resolved, entries: [entry] };
  }

  // FR-10
  async function snoozeReminder(id: string): Promise<Reminder> {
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
  }

  // FR-11; skipping a missed reminder moves nothing (A4).
  async function skipReminder(id: string, reason?: string): Promise<Reminder> {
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
  }

  // One scheduler step: each reminder takes at most one step (§4.1 timing).
  async function step(now: Date): Promise<void> {
    const day = localDateOf(now.toISOString());
    if (day !== tickDay) {
      tickDay = day;
      newDay = true;
    }
    if (pausedUntil !== undefined) {
      // FR-4: nothing fires while paused; reaching `until` resumes.
      if (now < pausedUntil) return;
      const data = current();
      const refire = resumedReminder(data, now);
      if (refire !== undefined) {
        await writeTransition(withReminder(data, refire));
        fired = refire;
        events.changed('reminders');
      }
      resumed(now);
      return;
    }

    const data = current();
    const open = openReminderOf(data.reminders);
    if (open !== undefined) {
      if (snoozeRanOut(open, now)) {
        const refire = refired(open, now);
        await writeTransition(withReminder(data, refire));
        fired = refire;
        events.changed('reminders');
      } else if (open.status === 'pending') {
        await nagOrMarkMissed(data, open, now);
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
    const suggestion = placeholderSuggestion(data.exercises, data.reminders);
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
    fired = created;
    events.changed('reminders');
  }

  // FR-12, FR-28: a nag is due nagRepeatMinutes after the later of firedAt
  // and the last nag; with no nag left the reminder becomes missed instead.
  // SPEC §4.1 timing: one step per tick; once the time it would have become
  // missed without a gap has passed, it becomes missed without a nag.
  async function nagOrMarkMissed(
    data: DataFile,
    reminder: Reminder,
    now: Date,
  ): Promise<void> {
    const { nagRepeatMinutes, maxNags } = firedValues(reminder);
    const clockStart = nagClockStart(reminder);
    if (now < minutesAfter(clockStart, nagRepeatMinutes)) return;
    const stepsLeft = Math.max(maxNags - reminder.nagCount, 0) + 1;
    const missedTime = minutesAfter(clockStart, nagRepeatMinutes * stepsLeft);
    if (now < missedTime) {
      const nag: Reminder = { ...reminder, nagCount: reminder.nagCount + 1 };
      if (!(await writeStep(withReminder(data, nag), reminder.id, 'nag'))) {
        return;
      }
      lastNag = { reminderId: reminder.id, at: now };
      nagged = nag;
      logger.info(`reminder ${reminder.id} nag ${String(nag.nagCount)}`);
    } else {
      const next = withReminder(data, missed(reminder, now));
      if (!(await writeStep(next, reminder.id, 'missed marking'))) return;
      closedOpenReminder(now);
      logger.info(`reminder ${reminder.id} missed`);
    }
    events.changed('reminders');
  }

  function nagClockStart(reminder: Reminder): Date {
    // Every fire sets firedAt; fireTime is the fire of a reminder stored
    // without one.
    const firedAt = new Date(reminder.firedAt ?? reminder.fireTime);
    return lastNag?.reminderId === reminder.id && lastNag.at > firedAt
      ? lastNag.at
      : firedAt;
  }

  return {
    tick: () => serialized(() => step(clock.now())),

    wake: (sleptMs) =>
      serialized(async () => {
        const now = clock.now();
        if (sleptMs < config().intervalMinutes * MS_PER_MINUTE) {
          await step(now);
          return;
        }
        // FR-5, A6, A26: a long sleep is handled like a restart; the pause
        // ends without the resume steps.
        pausedUntil = undefined;
        if (await markMissed(now)) events.changed('reminders');
        closedOpenReminder(now);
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

    stats: () => computeStats(current().entries, clock.now()),

    done: (id) => serialized(() => resolveDone(id)),

    snooze: (id) => serialized(() => snoozeReminder(id)),

    skip: (id, reason) => serialized(() => skipReminder(id, reason)),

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
        publishEntries(
          data.entries,
          [...data.entries, ...entries],
          resolved !== undefined,
        );
        return { entries, reminder: resolved };
      }),

    // FR-21, A52: the interval start and every reminder stay as they are.
    editEntry: (id, changes) =>
      serialized(async () => {
        const now = clock.now();
        const data = current();
        const entry = findEntry(data, id);
        if (
          changes.exerciseId !== undefined &&
          changes.exerciseId !== entry.exerciseId
        ) {
          const exercise = data.exercises.find(
            ({ id: exerciseId }) => exerciseId === changes.exerciseId,
          );
          if (exercise === undefined) {
            throw new RequestRefused(
              'unknown_exercise',
              'exerciseId names no exercise',
            );
          }
          // A2: a disabled exercise can take entries, an archived one cannot;
          // an entry already on an archived exercise may stay there.
          if (!exercise.active) {
            throw new RequestRefused(
              'exercise_archived',
              'exerciseId names an archived exercise',
            );
          }
        }
        const time =
          changes.at === undefined ? undefined : Date.parse(changes.at);
        if (time !== undefined && time > now.getTime()) {
          throw new RequestRefused(
            'invalid_request',
            'at must not be in the future',
          );
        }

        const sets = changes.sets === undefined ? entry.sets : changes.sets;
        const note = changes.note === undefined ? entry.note : changes.note;
        const edited: LogEntry = {
          id: entry.id,
          exerciseId: changes.exerciseId ?? entry.exerciseId,
          amount: changes.amount ?? entry.amount,
          ...(sets !== null && sets !== undefined && { sets }),
          // SR-5: a new instant in the normal form, so a long fraction does
          // not grow the file; the stored instant keeps its stored form
          // (A33), so naming it again is no change.
          at:
            time === undefined || time === Date.parse(entry.at)
              ? entry.at
              : new Date(time).toISOString(),
          ...(entry.reminderId !== undefined && {
            reminderId: entry.reminderId,
          }),
          ...(note !== null && note !== undefined && { note }),
        };
        if (sameEntry(edited, entry)) return entry;

        const entries = data.entries.map((stored) =>
          stored.id === id ? edited : stored,
        );
        await writeRequest({ ...data, entries });
        publishEntries(data.entries, entries, false);
        return edited;
      }),

    // FR-21, A52: the interval start and every reminder stay as they are.
    deleteEntry: (id) =>
      serialized(async () => {
        const data = current();
        findEntry(data, id);
        const entries = data.entries.filter((stored) => stored.id !== id);
        await writeRequest({ ...data, entries });
        publishEntries(data.entries, entries, false);
      }),

    // FR-4, A5; pausing while paused replaces the end.
    pause: (request) =>
      serialized(() => {
        const now = clock.now();
        pausedUntil =
          'minutes' in request
            ? minutesAfter(now, request.minutes)
            : requestedPauseEnd(request.until, now);
        return Promise.resolve(pausedUntil);
      }),

    resume: () =>
      serialized(async () => {
        if (pausedUntil === undefined) {
          throw new RequestRefused('not_paused', 'Reminders are not paused');
        }
        const now = clock.now();
        const data = current();
        const refire = resumedReminder(data, now);
        if (refire !== undefined) {
          await writeRequest(withReminder(data, refire));
          fired = refire;
          events.changed('reminders');
        }
        resumed(now);
      }),

    changeData: (kind, change) =>
      serialized(async () => {
        const { next, answer } = change(current(), clock.now());
        if (next !== undefined) {
          await writeRequest(next);
          events.changed(kind);
        }
        return answer;
      }),

    isPaused: () => pausedUntil !== undefined,

    onResumed(listener) {
      resumedListeners.push(listener);
    },

    beginStop() {
      stopping = true;
      // SPEC §5: before the stop ends the streams.
      if (shown !== undefined) events.closeNotification(shown.reminderId);
    },

    markOpenRemindersMissed: (at) =>
      serialized(async () => {
        await markMissed(at);
      }),
  };
}

// A5: in the future and at most MAX_PAUSE_MINUTES ahead.
function requestedPauseEnd(until: string, now: Date): Date {
  const end = new Date(until);
  if (end <= now) {
    throw new RequestRefused('invalid_request', 'until must be in the future');
  }
  if (end > minutesAfter(now, MAX_PAUSE_MINUTES)) {
    throw new RequestRefused(
      'invalid_request',
      `until must be at most ${String(MAX_PAUSE_MINUTES / 60)} hours ahead`,
    );
  }
  return end;
}

function loggedExercises(entries: readonly LogEntry[]): Set<string> {
  return new Set(entries.map(({ exerciseId }) => exerciseId));
}

function sameEntry(a: LogEntry, b: LogEntry): boolean {
  return (
    a.exerciseId === b.exerciseId &&
    a.amount === b.amount &&
    a.sets === b.sets &&
    a.at === b.at &&
    a.note === b.note
  );
}

function snoozeRanOut(reminder: Reminder, now: Date): boolean {
  return (
    reminder.status === 'snoozed' &&
    reminder.snoozedUntil !== undefined &&
    Date.parse(reminder.snoozedUntil) <= now.getTime()
  );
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

// FR-27, FR-28: snoozedUntil goes with the snoozed status.
function missed(reminder: Reminder, at: Date): Reminder {
  return {
    ...withoutSnoozedUntil(reminder),
    status: 'missed',
    missedAt: at.toISOString(),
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
