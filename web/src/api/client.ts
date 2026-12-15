import type { z } from 'zod';
import {
  ChangedEventSchema,
  CloseNotificationEventSchema,
  ConfigResponseSchema,
  DoneResponseSchema,
  EntriesResponseSchema,
  ErrorBodySchema,
  ExercisesResponseSchema,
  OpenLogFormEventSchema,
  PatchEntryResponseSchema,
  PatchExerciseResponseSchema,
  PauseResponseSchema,
  PostEntriesResponseSchema,
  PostExerciseResponseSchema,
  RemindersResponseSchema,
  ShowNotificationEventSchema,
  SkipResponseSchema,
  SnoozeResponseSchema,
  StateEventSchema,
  StateResponseSchema,
  StatsResponseSchema,
  type ChangedEvent,
  type ConfigResponse,
  type DoneResponse,
  type EntriesQuery,
  type EntriesResponse,
  type ErrorCode,
  type ExercisesResponse,
  type PatchEntryRequest,
  type PatchEntryResponse,
  type PatchExerciseRequest,
  type PatchExerciseResponse,
  type PauseRequest,
  type PauseResponse,
  type PostEntriesRequest,
  type PostEntriesResponse,
  type PostExerciseRequest,
  type PostExerciseResponse,
  type RemindersResponse,
  type ShowNotificationEvent,
  type SkipRequest,
  type SkipResponse,
  type SnoozeResponse,
  type StateResponse,
  type StatsResponse,
} from '../../../src/api/contract';

export type ApiFailure =
  | { kind: 'daemon'; code: ErrorCode; message: string }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' };

export class ApiError extends Error {
  readonly failure: ApiFailure;

  constructor(failure: ApiFailure) {
    super(
      failure.kind === 'daemon'
        ? `The daemon answered ${failure.code}: ${failure.message}`
        : `The daemon is ${failure.kind}`,
    );
    this.name = 'ApiError';
    this.failure = failure;
  }
}

export interface EventHandlers {
  onState(state: StateResponse): void;
  onChanged(kind: ChangedEvent['kind']): void;
  onClosed(): void;
  // The stream opened again after EventSource lost it and retried on its own.
  onReconnected(): void;
  // A notification's body was clicked: every tab opens the log form for that
  // reminder (FR-9).
  onOpenLogForm(reminderId: string): void;
  // A reminder fired or nags and this tab shows it (GH-55, SPEC §5).
  onShowNotification(notification: ShowNotificationEvent): void;
  // The reminder is no longer pending: its browser notification closes.
  onCloseNotification(reminderId: string): void;
}

export interface SubscribeOptions {
  // The tab can show browser notifications: its permission is granted (A60).
  notifications: boolean;
}

export interface ApiClient {
  getState(): Promise<StateResponse>;
  getExercises(): Promise<ExercisesResponse>;
  getConfig(): Promise<ConfigResponse>;
  // `date` is the browser's local date, YYYY-MM-DD.
  getMissedReminders(date: string): Promise<RemindersResponse>;
  done(reminderId: string): Promise<DoneResponse>;
  snooze(reminderId: string): Promise<SnoozeResponse>;
  skip(reminderId: string, request: SkipRequest): Promise<SkipResponse>;
  addExercise(request: PostExerciseRequest): Promise<PostExerciseResponse>;
  // Edit, disable or enable, and remove (`active: false`) alike.
  updateExercise(
    exerciseId: string,
    request: PatchExerciseRequest,
  ): Promise<PatchExerciseResponse>;
  logEntries(request: PostEntriesRequest): Promise<PostEntriesResponse>;
  // One page of entries; `from` and `to` are local dates, YYYY-MM-DD.
  getEntries(query: EntriesQuery): Promise<EntriesResponse>;
  updateEntry(
    entryId: string,
    request: PatchEntryRequest,
  ): Promise<PatchEntryResponse>;
  deleteEntry(entryId: string): Promise<void>;
  getStats(): Promise<StatsResponse>;
  pause(request: PauseRequest): Promise<PauseResponse>;
  resume(): Promise<void>;
  // Opens the one EventSource; the returned function closes it.
  subscribe(handlers: EventHandlers, options?: SubscribeOptions): () => void;
}

type WriteMethod = 'POST' | 'PATCH' | 'DELETE';

async function send(
  path: string,
  body?: object,
  method: WriteMethod = 'POST',
): Promise<Response> {
  try {
    return await fetch(
      path,
      body === undefined
        ? undefined
        : {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
  } catch {
    throw new ApiError({ kind: 'unreachable' });
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new ApiError({ kind: 'unreadable' });
  }
}

async function failureOf(response: Response): Promise<ApiError> {
  const body = ErrorBodySchema.safeParse(await readJson(response));
  return new ApiError(
    body.success
      ? { kind: 'daemon', ...body.data.error }
      : { kind: 'unreadable' },
  );
}

async function request<Schema extends z.ZodType>(
  schema: Schema,
  path: string,
  body?: object,
  method?: WriteMethod,
): Promise<z.infer<Schema>> {
  const response = await send(path, body, method);
  if (!response.ok) throw await failureOf(response);
  const parsed = schema.safeParse(await readJson(response));
  if (!parsed.success) throw new ApiError({ kind: 'unreadable' });
  return parsed.data;
}

function entryPath(entryId: string): string {
  return `/api/entries/${encodeURIComponent(entryId)}`;
}

function reminderPath(reminderId: string, action: string): string {
  return `/api/reminders/${encodeURIComponent(reminderId)}/${action}`;
}

// An event whose data is not JSON or fails its schema is dropped; the next
// valid state replaces whatever it would have said (build Q1).
function parseEvent<Schema extends z.ZodType>(
  schema: Schema,
  event: MessageEvent<string>,
): z.infer<Schema> | undefined {
  let data: unknown;
  try {
    data = JSON.parse(event.data);
  } catch {
    return undefined;
  }
  const parsed = schema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}

export function createApiClient(): ApiClient {
  return {
    getState: () => request(StateResponseSchema, '/api/state'),
    getExercises: () => request(ExercisesResponseSchema, '/api/exercises'),
    getConfig: () => request(ConfigResponseSchema, '/api/config'),
    getMissedReminders: (date) => {
      const query = new URLSearchParams({
        status: 'missed',
        from: date,
        to: date,
      });
      return request(
        RemindersResponseSchema,
        `/api/reminders?${query.toString()}`,
      );
    },
    done: (reminderId) =>
      request(DoneResponseSchema, reminderPath(reminderId, 'done'), {}),
    snooze: (reminderId) =>
      request(SnoozeResponseSchema, reminderPath(reminderId, 'snooze'), {}),
    skip: (reminderId, skipRequest) =>
      request(
        SkipResponseSchema,
        reminderPath(reminderId, 'skip'),
        skipRequest,
      ),
    addExercise: (exerciseRequest) =>
      request(PostExerciseResponseSchema, '/api/exercises', exerciseRequest),
    updateExercise: (exerciseId, exerciseRequest) =>
      request(
        PatchExerciseResponseSchema,
        `/api/exercises/${encodeURIComponent(exerciseId)}`,
        exerciseRequest,
        'PATCH',
      ),
    logEntries: (entriesRequest) =>
      request(PostEntriesResponseSchema, '/api/entries', entriesRequest),
    getEntries: (entriesQuery) => {
      const query = new URLSearchParams();
      for (const [name, value] of Object.entries(entriesQuery)) {
        if (value !== undefined) query.set(name, String(value));
      }
      return request(EntriesResponseSchema, `/api/entries?${query.toString()}`);
    },
    updateEntry: (entryId, entryRequest) =>
      request(
        PatchEntryResponseSchema,
        entryPath(entryId),
        entryRequest,
        'PATCH',
      ),
    async deleteEntry(entryId) {
      // 204 with no body.
      const response = await send(entryPath(entryId), {}, 'DELETE');
      if (!response.ok) throw await failureOf(response);
    },
    getStats: () => request(StatsResponseSchema, '/api/stats'),
    pause: (pauseRequest) =>
      request(PauseResponseSchema, '/api/pause', pauseRequest),
    async resume() {
      // 204 with no body.
      const response = await send('/api/resume', {});
      if (!response.ok) throw await failureOf(response);
    },
    subscribe(handlers, options) {
      const source = new EventSource(
        options?.notifications ? '/api/events?notifications=on' : '/api/events',
      );
      source.addEventListener('state', (event: MessageEvent<string>) => {
        const state = parseEvent(StateEventSchema, event);
        if (state) handlers.onState(state);
      });
      source.addEventListener('changed', (event: MessageEvent<string>) => {
        const changed = parseEvent(ChangedEventSchema, event);
        if (changed) handlers.onChanged(changed.kind);
      });
      source.addEventListener('openLogForm', (event: MessageEvent<string>) => {
        const opened = parseEvent(OpenLogFormEventSchema, event);
        if (opened) handlers.onOpenLogForm(opened.reminderId);
      });
      source.addEventListener(
        'showNotification',
        (event: MessageEvent<string>) => {
          const shown = parseEvent(ShowNotificationEventSchema, event);
          if (shown) handlers.onShowNotification(shown);
        },
      );
      source.addEventListener(
        'closeNotification',
        (event: MessageEvent<string>) => {
          const closed = parseEvent(CloseNotificationEventSchema, event);
          if (closed) handlers.onCloseNotification(closed.reminderId);
        },
      );
      // A retry before the first open is still the first connection.
      let stream: 'connecting' | 'open' | 'lost' = 'connecting';
      source.addEventListener('open', () => {
        if (stream === 'lost') handlers.onReconnected();
        stream = 'open';
      });
      // EventSource fires `error` both while it retries on its own and when
      // it gives up; only a stream closed for good is reported (A39).
      source.addEventListener('error', () => {
        if (source.readyState === EventSource.CLOSED) handlers.onClosed();
        else if (stream === 'open') stream = 'lost';
      });
      return () => {
        source.close();
      };
    },
  };
}
