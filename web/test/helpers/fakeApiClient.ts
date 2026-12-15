import { act } from '@testing-library/preact';
import { vi, type Mock } from 'vitest';
import type {
  ChangedEvent,
  Config,
  EntriesQuery,
  ErrorCode,
  Exercise,
  LogEntry,
  PatchEntryRequest,
  PatchExerciseRequest,
  PostEntriesRequest,
  PostEntriesResponse,
  PostExerciseRequest,
  Reminder,
  ShowNotificationEvent,
  StateResponse,
  StatsResponse,
} from '../../../src/api/contract';
import {
  ApiError,
  type ApiClient,
  type EventHandlers,
  type SubscribeOptions,
} from '../../src/api/client';
import {
  NEW_ENTRY_ID,
  NEW_EXERCISE_ID,
  configWith,
  isoFromLocalTime,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from './state';
import { statsWith } from './stats';

export type FakeApiClient = {
  [Method in keyof ApiClient]: Mock<ApiClient[Method]>;
};

// A fake daemon behind the API client: the GETs answer with its current
// fields, the writes answer as the daemon would on success, and the test
// pushes events through the one stream the app holds open. A write first
// applies the change set with `changeOnWrite`, so a refetch after it reads the
// daemon's new data; an exercise or entry write also stores what it answers
// with, as the daemon does.
export interface FakeDaemon {
  api: FakeApiClient;
  state: StateResponse;
  exercises: Exercise[];
  config: Config;
  missed: Reminder[];
  entries: LogEntry[];
  stats: StatsResponse;
  sendState(state: StateResponse): Promise<void>;
  sendChanged(kind: ChangedEvent['kind']): Promise<void>;
  sendOpenLogForm(reminderId: string): Promise<void>;
  sendShowNotification(notification: ShowNotificationEvent): Promise<void>;
  sendCloseNotification(reminderId: string): Promise<void>;
  // The streams the app holds open, each with whether it claims it can show
  // notifications (`?notifications=on`, SPEC §7, A60).
  openStreams(): { notifications: boolean }[];
  closeStream(): Promise<void>;
  reconnectStream(): Promise<void>;
  changeOnWrite(change: () => void): void;
}

interface FakeDaemonOptions {
  state?: StateResponse;
  exercises?: Exercise[];
  config?: Config;
  missed?: Reminder[];
  entries?: LogEntry[];
  stats?: StatsResponse;
}

export function fakeDaemon(options: FakeDaemonOptions = {}): FakeDaemon {
  let streams: { handlers: EventHandlers; notifications: boolean }[] = [];
  let writeChange: (() => void) | undefined;

  function write<T>(answer: T): Promise<T> {
    writeChange?.();
    return Promise.resolve(answer);
  }

  // The app holds one stream at a time (GH-6 UI draft §2).
  function subscribedHandlers(): EventHandlers {
    const [stream] = streams;
    if (streams.length !== 1 || !stream) {
      throw new Error(
        `expected the app to hold one stream on /api/events, found ${String(streams.length)}`,
      );
    }
    return stream.handlers;
  }

  const daemon: FakeDaemon = {
    state: options.state ?? stateWith({}),
    exercises: options.exercises ?? [pushUps, plank],
    config: options.config ?? configWith({}),
    missed: options.missed ?? [],
    entries: options.entries ?? [],
    stats: options.stats ?? statsWith({}),
    api: {
      getState: vi.fn(() => Promise.resolve(daemon.state)),
      getExercises: vi.fn(() =>
        Promise.resolve({ exercises: daemon.exercises }),
      ),
      getConfig: vi.fn(() => Promise.resolve(daemon.config)),
      getMissedReminders: vi.fn(() =>
        Promise.resolve({
          reminders: daemon.missed,
          total: daemon.missed.length,
        }),
      ),
      done: vi.fn((reminderId: string) =>
        write({
          reminder: reminderWith({
            id: reminderId,
            status: 'done',
            resolvedAt: isoFromLocalTime(10, 5),
          }),
          entries: [],
        }),
      ),
      snooze: vi.fn((reminderId: string) =>
        write({
          reminder: reminderWith({
            id: reminderId,
            status: 'snoozed',
            snoozedUntil: isoFromLocalTime(10, 15),
            snoozeCount: 1,
          }),
        }),
      ),
      skip: vi.fn((reminderId: string) =>
        write({
          reminder: reminderWith({
            id: reminderId,
            status: 'skipped',
            resolvedAt: isoFromLocalTime(10, 5),
          }),
        }),
      ),
      addExercise: vi.fn((request: PostExerciseRequest) => {
        const added = addedExercise(request);
        daemon.exercises = [...daemon.exercises, added];
        return write(added);
      }),
      updateExercise: vi.fn(
        (exerciseId: string, changes: PatchExerciseRequest) => {
          const stored = daemon.exercises.find(
            (exercise) => exercise.id === exerciseId,
          );
          if (!stored) {
            return Promise.reject(
              daemonError('not_found', 'The exercise does not exist'),
            );
          }
          const updated = updatedExercise(stored, changes);
          daemon.exercises = daemon.exercises.map((exercise) =>
            exercise.id === exerciseId ? updated : exercise,
          );
          return write(updated);
        },
      ),
      logEntries: vi.fn((request: PostEntriesRequest) =>
        write(loggedEntries(daemon, request)),
      ),
      getStats: vi.fn(() => Promise.resolve(daemon.stats)),
      getEntries: vi.fn((query: EntriesQuery) =>
        Promise.resolve(entriesPage(daemon.entries, query)),
      ),
      updateEntry: vi.fn((entryId: string, changes: PatchEntryRequest) => {
        const stored = daemon.entries.find((entry) => entry.id === entryId);
        if (!stored) {
          return Promise.reject(daemonError('not_found', 'No such entry'));
        }
        const updated = updatedEntry(stored, changes);
        daemon.entries = daemon.entries.map((entry) =>
          entry.id === entryId ? updated : entry,
        );
        return write(updated);
      }),
      deleteEntry: vi.fn((entryId: string) => {
        if (!daemon.entries.some((entry) => entry.id === entryId)) {
          return Promise.reject(daemonError('not_found', 'No such entry'));
        }
        daemon.entries = daemon.entries.filter((entry) => entry.id !== entryId);
        return write(undefined);
      }),
      pause: vi.fn(() => write({ pause: { until: isoFromLocalTime(12, 30) } })),
      resume: vi.fn(() => write(undefined)),
      subscribe: vi.fn(
        (subscriber: EventHandlers, options?: SubscribeOptions) => {
          const stream = {
            handlers: subscriber,
            notifications: options?.notifications === true,
          };
          streams = [...streams, stream];
          return () => {
            streams = streams.filter((open) => open !== stream);
          };
        },
      ),
    },
    async sendState(state) {
      daemon.state = state;
      await act(() => {
        subscribedHandlers().onState(state);
      });
    },
    async sendChanged(kind) {
      await act(() => {
        subscribedHandlers().onChanged(kind);
      });
    },
    async sendOpenLogForm(reminderId) {
      await act(() => {
        subscribedHandlers().onOpenLogForm(reminderId);
      });
    },
    async sendShowNotification(notification) {
      await act(() => {
        subscribedHandlers().onShowNotification(notification);
      });
    },
    async sendCloseNotification(reminderId) {
      await act(() => {
        subscribedHandlers().onCloseNotification(reminderId);
      });
    },
    openStreams() {
      return streams.map(({ notifications }) => ({ notifications }));
    },
    async closeStream() {
      await act(() => {
        subscribedHandlers().onClosed();
      });
    },
    async reconnectStream() {
      await act(() => {
        subscribedHandlers().onReconnected();
      });
    },
    changeOnWrite(change) {
      writeChange = change;
    },
  };
  return daemon;
}

// As POST /api/entries answers: the entries as stored, and the reminder they
// resolved, looked up among the open and missed ones the daemon holds.
function loggedEntries(
  daemon: FakeDaemon,
  request: PostEntriesRequest,
): PostEntriesResponse {
  const now = new Date().toISOString();
  const { reminderId } = request;
  const resolved =
    reminderId === undefined
      ? undefined
      : ([daemon.state.openReminder, ...daemon.missed].find(
          (reminder) => reminder?.id === reminderId,
        ) ?? reminderWith({ id: reminderId }));
  return {
    entries: request.entries.map((entry) => ({
      id: NEW_ENTRY_ID,
      ...entry,
      at: entry.at ?? now,
      ...(reminderId === undefined ? {} : { reminderId }),
    })),
    reminder: resolved
      ? { ...resolved, status: 'done', resolvedAt: now }
      : null,
  };
}

function localDateOf(timestamp: string): string {
  const at = new Date(timestamp);
  return [
    String(at.getFullYear()),
    String(at.getMonth() + 1).padStart(2, '0'),
    String(at.getDate()).padStart(2, '0'),
  ].join('-');
}

// As GET /api/entries answers: the entries whose local date of `at` lies in
// from–to, newest first, one page of them, and how many there are in all.
function entriesPage(
  entries: LogEntry[],
  { from, to, limit, offset }: EntriesQuery,
): { entries: LogEntry[]; total: number } {
  const matching = entries
    .filter((entry) => {
      const date = localDateOf(entry.at);
      return (
        (from === undefined || date >= from) && (to === undefined || date <= to)
      );
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return {
    entries: matching.slice(offset, offset + limit),
    total: matching.length,
  };
}

// As PATCH /api/entries/:id stores it: null clears sets or note; the entry
// keeps its reminderId (GH-7 AC 1).
function updatedEntry(stored: LogEntry, changes: PatchEntryRequest): LogEntry {
  const { sets: storedSets, note: storedNote, ...storedFields } = stored;
  const sets =
    changes.sets === undefined ? storedSets : (changes.sets ?? undefined);
  const note =
    changes.note === undefined ? storedNote : (changes.note ?? undefined);
  return {
    ...storedFields,
    exerciseId: changes.exerciseId ?? stored.exerciseId,
    amount: changes.amount ?? stored.amount,
    at: changes.at ?? stored.at,
    ...(sets === undefined ? {} : { sets }),
    ...(note === undefined ? {} : { note }),
  };
}

// As POST /api/exercises stores it (AC 1).
function addedExercise(request: PostExerciseRequest): Exercise {
  const { maxTarget, dailyGoal, favorite, disabled } = request;
  return {
    id: NEW_EXERCISE_ID,
    name: request.name,
    unit: request.unit,
    category: request.category,
    defaultTarget: request.defaultTarget,
    ...(maxTarget === undefined ? {} : { maxTarget }),
    ...(dailyGoal === undefined ? {} : { dailyGoal }),
    favorite: favorite ?? false,
    disabled: disabled ?? false,
    active: true,
    createdAt: isoFromLocalTime(10, 5),
    hasEntries: false,
  };
}

// As PATCH /api/exercises/:id stores it: null clears maxTarget or dailyGoal
// (AC 2).
function updatedExercise(
  stored: Exercise,
  changes: PatchExerciseRequest,
): Exercise {
  const {
    maxTarget: storedMaxTarget,
    dailyGoal: storedDailyGoal,
    ...storedFields
  } = stored;
  const maxTarget =
    changes.maxTarget === undefined
      ? storedMaxTarget
      : (changes.maxTarget ?? undefined);
  const dailyGoal =
    changes.dailyGoal === undefined
      ? storedDailyGoal
      : (changes.dailyGoal ?? undefined);
  return {
    ...storedFields,
    name: changes.name ?? stored.name,
    unit: changes.unit ?? stored.unit,
    category: changes.category ?? stored.category,
    defaultTarget: changes.defaultTarget ?? stored.defaultTarget,
    favorite: changes.favorite ?? stored.favorite,
    disabled: changes.disabled ?? stored.disabled,
    active: changes.active ?? stored.active,
    ...(maxTarget === undefined ? {} : { maxTarget }),
    ...(dailyGoal === undefined ? {} : { dailyGoal }),
  };
}

export function daemonError(code: ErrorCode, message: string): ApiError {
  return new ApiError({ kind: 'daemon', code, message });
}

export function daemonUnreachable(): ApiError {
  return new ApiError({ kind: 'unreachable' });
}

export function answerUnreadable(): ApiError {
  return new ApiError({ kind: 'unreadable' });
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

// An answer the test releases by hand, to look at the view while a request is
// in flight.
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
