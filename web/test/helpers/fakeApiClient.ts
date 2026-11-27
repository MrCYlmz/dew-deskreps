import { act } from '@testing-library/preact';
import { vi, type Mock } from 'vitest';
import type {
  ChangedEvent,
  Config,
  ErrorCode,
  Exercise,
  Reminder,
  StateResponse,
} from '../../../src/api/contract';
import {
  ApiError,
  type ApiClient,
  type EventHandlers,
} from '../../src/api/client';
import {
  configWith,
  isoFromLocalTime,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from './state';

export type FakeApiClient = {
  [Method in keyof ApiClient]: Mock<ApiClient[Method]>;
};

// A fake daemon behind the API client: the GETs answer with its current
// fields, the writes answer as the daemon would on success, and the test
// pushes events through the handlers the view subscribed with. A write first
// applies the change set with `changeOnWrite`, so a refetch after it reads the
// daemon's new data.
export interface FakeDaemon {
  api: FakeApiClient;
  state: StateResponse;
  exercises: Exercise[];
  config: Config;
  missed: Reminder[];
  sendState(state: StateResponse): Promise<void>;
  sendChanged(kind: ChangedEvent['kind']): Promise<void>;
  closeStream(): Promise<void>;
  reconnectStream(): Promise<void>;
  changeOnWrite(change: () => void): void;
}

interface FakeDaemonOptions {
  state?: StateResponse;
  exercises?: Exercise[];
  config?: Config;
  missed?: Reminder[];
}

export function fakeDaemon(options: FakeDaemonOptions = {}): FakeDaemon {
  let handlers: EventHandlers | undefined;
  let writeChange: (() => void) | undefined;

  function write<T>(answer: T): Promise<T> {
    writeChange?.();
    return Promise.resolve(answer);
  }

  function subscribedHandlers(): EventHandlers {
    if (!handlers) {
      throw new Error('the Today view has not subscribed to /api/events');
    }
    return handlers;
  }

  const daemon: FakeDaemon = {
    state: options.state ?? stateWith({}),
    exercises: options.exercises ?? [pushUps, plank],
    config: options.config ?? configWith({}),
    missed: options.missed ?? [],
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
      pause: vi.fn(() => write({ pause: { until: isoFromLocalTime(12, 30) } })),
      resume: vi.fn(() => write(undefined)),
      subscribe: vi.fn((subscriber: EventHandlers) => {
        handlers = subscriber;
        return () => {
          handlers = undefined;
        };
      }),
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
