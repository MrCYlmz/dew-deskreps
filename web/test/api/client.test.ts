import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type {
  ConfigResponse,
  ExercisesResponse,
  RemindersResponse,
  StateResponse,
  StatsResponse,
} from '../../../src/api/contract';
import { ApiError, createApiClient } from '../../src/api/client';
import {
  MISSED_REMINDER_ID,
  NEW_ENTRY_ID,
  NEW_EXERCISE_ID,
  OPEN_REMINDER_ID,
  PUSH_UPS_ID,
  configWith,
  isoFromLocalTime,
  missedReminderWith,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from '../helpers/state';
import { fourExercisesStats } from '../helpers/stats';

type FetchMock = Mock<typeof fetch>;

interface SentRequest {
  path: string;
  query: Record<string, string>;
  method: string;
  contentType: string | null;
  body: string | null;
}

// Reads what the client handed to fetch, whether as (url, init) or a Request.
async function sentRequest(
  fetchMock: FetchMock,
  call = 0,
): Promise<SentRequest> {
  const args = fetchMock.mock.calls[call];
  if (!args)
    throw new Error(
      `fetch was called ${String(fetchMock.mock.calls.length)} times`,
    );
  const [input, init] = args;
  const request = input instanceof Request ? input : undefined;
  const url =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : input;
  if (!request) {
    // The client calls relative /api URLs, so the dev proxy and the daemon
    // both serve them (playbook, Vite).
    expect(url.startsWith('/api/')).toBe(true);
  }
  const parsed = new URL(url, 'http://127.0.0.1:4777');
  const headers = new Headers(request ? request.headers : init?.headers);
  const body = request ? await request.text() : init?.body;
  return {
    path: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams),
    method: (request ? request.method : init?.method) ?? 'GET',
    contentType: headers.get('content-type'),
    body: typeof body === 'string' ? body : null,
  };
}

function answering(response: () => Response): FetchMock {
  const fetchMock: FetchMock = vi.fn(() => Promise.resolve(response()));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function answeringJson(body: unknown, status = 200): FetchMock {
  return answering(() => Response.json(body, { status }));
}

function answeringText(text: string, status = 200): FetchMock {
  return answering(
    () =>
      new Response(text, {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  );
}

async function failureOf(request: Promise<unknown>): Promise<ApiError> {
  try {
    await request;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('the request resolved, expected it to reject');
}

const state: StateResponse = stateWith({
  openReminder: reminderWith({}),
  nextDueAt: null,
  warnings: [{ code: 'mic_check_failed', message: 'The mic check failed' }],
});
const exercises: ExercisesResponse = { exercises: [pushUps, plank] };
const config: ConfigResponse = configWith({});
const stats: StatsResponse = fourExercisesStats;
const missed: RemindersResponse = {
  reminders: [missedReminderWith({})],
  total: 1,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createApiClient reads', () => {
  it('requests GET /api/state and resolves with the parsed state', async () => {
    const fetchMock = answeringJson(state);

    await expect(createApiClient().getState()).resolves.toEqual(state);

    expect(fetchMock).toHaveBeenCalledOnce();
    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/state');
    expect(sent.method).toBe('GET');
  });

  it('requests GET /api/exercises and resolves with the parsed list', async () => {
    const fetchMock = answeringJson(exercises);

    await expect(createApiClient().getExercises()).resolves.toEqual(exercises);

    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/exercises');
    expect(sent.method).toBe('GET');
  });

  it('requests GET /api/config and resolves with the parsed config', async () => {
    const fetchMock = answeringJson(config);

    await expect(createApiClient().getConfig()).resolves.toEqual(config);

    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/config');
    expect(sent.method).toBe('GET');
  });

  it("requests the given day's missed reminders and resolves with the parsed list", async () => {
    const fetchMock = answeringJson(missed);

    await expect(
      createApiClient().getMissedReminders('2026-11-19'),
    ).resolves.toEqual(missed);

    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/reminders');
    expect(sent.method).toBe('GET');
    expect(sent.query).toEqual({
      status: 'missed',
      from: '2026-11-19',
      to: '2026-11-19',
    });
  });
});

describe('createApiClient().getStats (GH-11 AC 1, 5)', () => {
  it('requests GET /api/stats with no query and resolves with the parsed stats', async () => {
    const fetchMock = answeringJson(stats);

    await expect(createApiClient().getStats()).resolves.toEqual(stats);

    expect(fetchMock).toHaveBeenCalledOnce();
    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/stats');
    expect(sent.query).toEqual({});
    expect(sent.method).toBe('GET');
  });

  it('rejects as unreadable when the 30 days are not 30', async () => {
    answeringJson({
      ...stats,
      daily: { ...stats.daily, days: stats.daily.days.slice(1) },
    });

    expect((await failureOf(createApiClient().getStats())).failure).toEqual({
      kind: 'unreadable',
    });
  });

  it('rejects as unreadable when a day is not a date', async () => {
    answeringJson({
      ...stats,
      daily: { ...stats.daily, to: 'today' },
    });

    expect((await failureOf(createApiClient().getStats())).failure).toEqual({
      kind: 'unreadable',
    });
  });
});

// AC 1: a 2xx body that breaks the contract is a failed request.
describe.each([
  {
    read: 'getState',
    call: () => createApiClient().getState(),
    missingField: { ...state, warnings: undefined },
    wrongType: { ...state, nextDueAt: 1_700_000_000 },
  },
  {
    read: 'getExercises',
    call: () => createApiClient().getExercises(),
    missingField: { exercises: [{ ...pushUps, active: undefined }] },
    wrongType: { exercises: [{ ...pushUps, name: 42 }] },
  },
  {
    read: 'getConfig',
    call: () => createApiClient().getConfig(),
    missingField: { ...config, snoozeMinutes: undefined },
    wrongType: { ...config, skipReasons: 'tired' },
  },
  {
    read: 'getStats',
    call: () => createApiClient().getStats(),
    missingField: { totals: stats.totals },
    wrongType: {
      ...stats,
      totals: [{ ...stats.totals[0], today: '20' }],
    },
  },
  {
    read: 'getMissedReminders',
    call: () => createApiClient().getMissedReminders('2026-11-19'),
    missingField: { reminders: missed.reminders },
    wrongType: {
      reminders: [{ ...missedReminderWith({}), scheduledFor: 'today' }],
      total: 1,
    },
  },
])(
  'createApiClient().$read with a body that breaks the contract',
  ({ call, missingField, wrongType }) => {
    it('rejects as unreadable when a field is missing', async () => {
      answeringJson(missingField);

      expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
    });

    it('rejects as unreadable when a field has the wrong type', async () => {
      answeringJson(wrongType);

      expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
    });

    it('rejects as unreadable when the body is not JSON', async () => {
      answeringText('<html>Bad gateway</html>');

      expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
    });

    it('rejects as unreachable when the daemon cannot be reached', async () => {
      vi.stubGlobal('fetch', () =>
        Promise.reject(new TypeError('Failed to fetch')),
      );

      expect((await failureOf(call())).failure).toEqual({
        kind: 'unreachable',
      });
    });

    it("rejects with the daemon's code and message on an error status", async () => {
      answeringJson(
        { error: { code: 'internal_error', message: 'Something broke' } },
        500,
      );

      expect((await failureOf(call())).failure).toEqual({
        kind: 'daemon',
        code: 'internal_error',
        message: 'Something broke',
      });
    });
  },
);

describe('createApiClient writes', () => {
  const doneResponse = {
    reminder: reminderWith({
      status: 'done',
      resolvedAt: isoFromLocalTime(10, 5),
    }),
    entries: [
      {
        id: '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d',
        exerciseId: pushUps.id,
        amount: 15,
        at: isoFromLocalTime(10, 5),
        reminderId: OPEN_REMINDER_ID,
      },
    ],
  };
  const snoozeResponse = {
    reminder: reminderWith({
      status: 'snoozed',
      snoozedUntil: isoFromLocalTime(10, 15),
      snoozeCount: 1,
    }),
  };
  const skipResponse = {
    reminder: reminderWith({
      status: 'skipped',
      skipReason: 'tired',
      resolvedAt: isoFromLocalTime(10, 5),
    }),
  };
  const pauseResponse = { pause: { until: isoFromLocalTime(12, 30) } };

  it('sends Done as POST /api/reminders/:id/done with {} and resolves with the parsed answer', async () => {
    const fetchMock = answeringJson(doneResponse);

    await expect(createApiClient().done(OPEN_REMINDER_ID)).resolves.toEqual(
      doneResponse,
    );

    expect(await sentRequest(fetchMock)).toEqual({
      path: `/api/reminders/${OPEN_REMINDER_ID}/done`,
      query: {},
      method: 'POST',
      contentType: 'application/json',
      body: '{}',
    });
  });

  it('sends Snooze as POST /api/reminders/:id/snooze with {} and resolves with the parsed answer', async () => {
    const fetchMock = answeringJson(snoozeResponse);

    await expect(createApiClient().snooze(OPEN_REMINDER_ID)).resolves.toEqual(
      snoozeResponse,
    );

    expect(await sentRequest(fetchMock)).toEqual({
      path: `/api/reminders/${OPEN_REMINDER_ID}/snooze`,
      query: {},
      method: 'POST',
      contentType: 'application/json',
      body: '{}',
    });
  });

  it('sends Skip with a reason as POST /api/reminders/:id/skip with { reason }', async () => {
    const fetchMock = answeringJson(skipResponse);

    await expect(
      createApiClient().skip(MISSED_REMINDER_ID, { reason: 'tired' }),
    ).resolves.toEqual(skipResponse);

    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe(`/api/reminders/${MISSED_REMINDER_ID}/skip`);
    expect(sent.method).toBe('POST');
    expect(sent.contentType).toBe('application/json');
    expect(JSON.parse(sent.body ?? 'null')).toEqual({ reason: 'tired' });
  });

  it('sends Skip without a reason with the body {}', async () => {
    const fetchMock = answeringJson(skipResponse);

    await createApiClient().skip(OPEN_REMINDER_ID, {});

    const sent = await sentRequest(fetchMock);
    expect(sent.contentType).toBe('application/json');
    expect(sent.body).toBe('{}');
  });

  it('sends a pause for minutes as POST /api/pause with { minutes }', async () => {
    const fetchMock = answeringJson(pauseResponse);

    await expect(createApiClient().pause({ minutes: 15 })).resolves.toEqual(
      pauseResponse,
    );

    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/pause');
    expect(sent.method).toBe('POST');
    expect(sent.contentType).toBe('application/json');
    expect(JSON.parse(sent.body ?? 'null')).toEqual({ minutes: 15 });
  });

  it('sends a pause until a time as POST /api/pause with { until }', async () => {
    const fetchMock = answeringJson(pauseResponse);
    const until = isoFromLocalTime(12, 30);

    await createApiClient().pause({ until });

    const sent = await sentRequest(fetchMock);
    expect(JSON.parse(sent.body ?? 'null')).toEqual({ until });
  });

  it('sends Resume as POST /api/resume with {} and resolves on 204', async () => {
    const fetchMock = answering(() => new Response(null, { status: 204 }));

    await expect(createApiClient().resume()).resolves.toBeUndefined();

    expect(await sentRequest(fetchMock)).toEqual({
      path: '/api/resume',
      query: {},
      method: 'POST',
      contentType: 'application/json',
      body: '{}',
    });
  });

  it.each([
    {
      write: 'done',
      call: () => createApiClient().done(OPEN_REMINDER_ID),
      broken: { reminder: doneResponse.reminder },
    },
    {
      write: 'snooze',
      call: () => createApiClient().snooze(OPEN_REMINDER_ID),
      broken: { reminder: { ...snoozeResponse.reminder, status: 'asleep' } },
    },
    {
      write: 'skip',
      call: () => createApiClient().skip(OPEN_REMINDER_ID, {}),
      broken: {},
    },
    {
      write: 'pause',
      call: () => createApiClient().pause({ minutes: 15 }),
      broken: { pause: { until: 'half past twelve' } },
    },
  ])(
    'rejects $write as unreadable when the answer breaks the contract',
    async ({ call, broken }) => {
      answeringJson(broken);

      expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
    },
  );

  it.each([
    {
      code: 'reminder_not_open',
      status: 409,
      message: 'The reminder is skipped',
    },
    {
      code: 'no_suggestion',
      status: 409,
      message: 'The reminder has no suggestion to log',
    },
    {
      code: 'exercise_archived',
      status: 409,
      message: 'The suggested exercise is archived',
    },
    {
      code: 'limit_reached',
      status: 409,
      message: 'At most 50000 entries can be stored',
    },
    {
      code: 'storage_error',
      status: 500,
      message: 'The data file could not be written',
    },
  ] as const)(
    "rejects Done with the daemon's $code and message",
    async ({ code, status, message }) => {
      answeringJson({ error: { code, message } }, status);

      expect(
        (await failureOf(createApiClient().done(OPEN_REMINDER_ID))).failure,
      ).toEqual({ kind: 'daemon', code, message });
    },
  );

  it("rejects a pause with the daemon's 400 message", async () => {
    answeringJson(
      {
        error: {
          code: 'invalid_request',
          message: 'until must be in the future',
        },
      },
      400,
    );

    expect(
      (await failureOf(createApiClient().pause({ minutes: 15 }))).failure,
    ).toEqual({
      kind: 'daemon',
      code: 'invalid_request',
      message: 'until must be in the future',
    });
  });

  it("rejects Resume with the daemon's not_paused", async () => {
    answeringJson(
      { error: { code: 'not_paused', message: 'Reminders are not paused' } },
      409,
    );

    expect((await failureOf(createApiClient().resume())).failure).toEqual({
      kind: 'daemon',
      code: 'not_paused',
      message: 'Reminders are not paused',
    });
  });

  it('rejects a write as unreachable when the daemon cannot be reached', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.reject(new TypeError('Failed to fetch')),
    );

    expect(
      (await failureOf(createApiClient().snooze(OPEN_REMINDER_ID))).failure,
    ).toEqual({ kind: 'unreachable' });
  });

  it('rejects an error status whose body is not an error body', async () => {
    answeringText('<html>Bad gateway</html>', 502);

    await failureOf(createApiClient().skip(OPEN_REMINDER_ID, {}));
  });
});

describe('createApiClient exercise writes (GH-6 AC 1, 2)', () => {
  const lunges = {
    ...pushUps,
    id: NEW_EXERCISE_ID,
    name: 'Lunges',
    category: 'legs',
    defaultTarget: 10,
    maxTarget: 20,
  } as const;

  it('sends Add as POST /api/exercises with the request as JSON and resolves with the stored exercise', async () => {
    const fetchMock = answeringJson(lunges, 201);
    const request = {
      name: 'Lunges',
      unit: 'reps',
      category: 'legs',
      defaultTarget: 10,
      maxTarget: 20,
      disabled: false,
    } as const;

    await expect(createApiClient().addExercise(request)).resolves.toEqual(
      lunges,
    );

    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/exercises');
    expect(sent.method).toBe('POST');
    expect(sent.contentType).toBe('application/json');
    expect(JSON.parse(sent.body ?? 'null')).toEqual(request);
  });

  it('sends a change as PATCH /api/exercises/:id with only the given fields and resolves with the stored exercise', async () => {
    const disabled = { ...pushUps, disabled: true };
    const fetchMock = answeringJson(disabled);

    await expect(
      createApiClient().updateExercise(PUSH_UPS_ID, { disabled: true }),
    ).resolves.toEqual(disabled);

    expect(await sentRequest(fetchMock)).toEqual({
      path: `/api/exercises/${PUSH_UPS_ID}`,
      query: {},
      method: 'PATCH',
      contentType: 'application/json',
      body: '{"disabled":true}',
    });
  });

  it('sends a cleared max target as null', async () => {
    const fetchMock = answeringJson(pushUps);

    await createApiClient().updateExercise(PUSH_UPS_ID, { maxTarget: null });

    const sent = await sentRequest(fetchMock);
    expect(JSON.parse(sent.body ?? 'null')).toEqual({ maxTarget: null });
  });

  it('sends Remove as PATCH with { active: false }', async () => {
    const fetchMock = answeringJson({ ...pushUps, active: false });

    await createApiClient().updateExercise(PUSH_UPS_ID, { active: false });

    const sent = await sentRequest(fetchMock);
    expect(sent.method).toBe('PATCH');
    expect(JSON.parse(sent.body ?? 'null')).toEqual({ active: false });
  });

  it('puts the exercise id into the path encoded', async () => {
    const fetchMock = answeringJson(pushUps);

    await createApiClient().updateExercise('a/b?c', { disabled: false });

    const [input] = fetchMock.mock.calls[0] ?? [];
    const url =
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.href
          : (input ?? '');
    expect(url.endsWith('/api/exercises/a%2Fb%3Fc')).toBe(true);
  });

  const exerciseWrites = [
    {
      write: 'addExercise',
      call: () =>
        createApiClient().addExercise({
          name: 'Lunges',
          unit: 'reps',
          category: 'legs',
          defaultTarget: 10,
        }),
    },
    {
      write: 'updateExercise',
      call: () =>
        createApiClient().updateExercise(PUSH_UPS_ID, { disabled: true }),
    },
  ];

  describe.each(exerciseWrites)(
    '$write with an answer that breaks the contract',
    ({ call }) => {
      it('rejects as unreadable when a field is missing', async () => {
        answeringJson({ ...pushUps, hasEntries: undefined });

        expect((await failureOf(call())).failure).toEqual({
          kind: 'unreadable',
        });
      });

      it('rejects as unreadable when a field has the wrong type', async () => {
        answeringJson({ ...pushUps, defaultTarget: '15' });

        expect((await failureOf(call())).failure).toEqual({
          kind: 'unreadable',
        });
      });

      it('rejects as unreadable when the exercise is wrapped in another object', async () => {
        answeringJson({ exercise: pushUps });

        expect((await failureOf(call())).failure).toEqual({
          kind: 'unreadable',
        });
      });

      it('rejects as unreadable when the body is not JSON', async () => {
        answeringText('<html>Bad gateway</html>');

        expect((await failureOf(call())).failure).toEqual({
          kind: 'unreadable',
        });
      });
    },
  );

  it.each([
    {
      code: 'exercise_name_taken',
      status: 409,
      message: 'Another exercise is called Push-ups',
    },
    {
      code: 'limit_reached',
      status: 409,
      message: 'At most 500 exercises can be stored',
    },
    {
      code: 'invalid_request',
      status: 400,
      message: 'maxTarget must not be below defaultTarget',
    },
  ] as const)(
    "rejects Add with the daemon's $code and message",
    async ({ code, status, message }) => {
      answeringJson({ error: { code, message } }, status);

      expect(
        (
          await failureOf(
            createApiClient().addExercise({
              name: 'Push-ups',
              unit: 'reps',
              category: 'push',
              defaultTarget: 15,
            }),
          )
        ).failure,
      ).toEqual({ kind: 'daemon', code, message });
    },
  );

  it.each([
    {
      code: 'exercise_has_entries',
      status: 409,
      message: 'The unit cannot change once the exercise has entries',
    },
    {
      code: 'exercise_archived',
      status: 409,
      message: 'The exercise is archived',
    },
    { code: 'not_found', status: 404, message: 'The exercise does not exist' },
  ] as const)(
    "rejects a change with the daemon's $code and message",
    async ({ code, status, message }) => {
      answeringJson({ error: { code, message } }, status);

      expect(
        (
          await failureOf(
            createApiClient().updateExercise(PUSH_UPS_ID, { unit: 'seconds' }),
          )
        ).failure,
      ).toEqual({ kind: 'daemon', code, message });
    },
  );

  it('rejects an exercise write as unreachable when the daemon cannot be reached', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.reject(new TypeError('Failed to fetch')),
    );

    expect(
      (
        await failureOf(
          createApiClient().updateExercise(PUSH_UPS_ID, { active: false }),
        )
      ).failure,
    ).toEqual({ kind: 'unreachable' });
  });
});

describe('createApiClient().logEntries (GH-23 AC 5, 6)', () => {
  const entry = {
    id: NEW_ENTRY_ID,
    exerciseId: PUSH_UPS_ID,
    amount: 20,
    sets: 2,
    at: isoFromLocalTime(10, 3),
    reminderId: OPEN_REMINDER_ID,
    note: 'felt good',
  };
  const logged = {
    entries: [entry],
    reminder: reminderWith({
      status: 'done',
      resolvedAt: isoFromLocalTime(10, 5),
    }),
  };
  const request = {
    entries: [
      {
        exerciseId: PUSH_UPS_ID,
        amount: 20,
        sets: 2,
        at: isoFromLocalTime(10, 3),
        note: 'felt good',
      },
    ],
    reminderId: OPEN_REMINDER_ID,
  };
  const call = () => createApiClient().logEntries(request);

  it('sends POST /api/entries with the request as JSON and resolves with the parsed answer', async () => {
    const fetchMock = answeringJson(logged, 201);

    await expect(call()).resolves.toEqual(logged);

    expect(fetchMock).toHaveBeenCalledOnce();
    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/entries');
    expect(sent.method).toBe('POST');
    expect(sent.contentType).toBe('application/json');
    expect(JSON.parse(sent.body ?? 'null')).toEqual(request);
  });

  it('resolves with a null reminder for a manual log', async () => {
    const manual = {
      entries: [{ ...entry, reminderId: undefined }],
      reminder: null,
    };
    answeringJson(manual, 201);

    await expect(
      createApiClient().logEntries({
        entries: [{ exerciseId: PUSH_UPS_ID, amount: 20 }],
      }),
    ).resolves.toEqual(manual);
  });

  it.each([
    { case: 'the reminder is missing', body: { entries: [entry] } },
    { case: 'the entries are missing', body: { reminder: null } },
    {
      case: 'an entry lacks its id',
      body: { ...logged, entries: [{ ...entry, id: undefined }] },
    },
  ])('rejects as unreadable when $case', async ({ body }) => {
    answeringJson(body, 201);

    expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
  });

  it.each([
    {
      case: 'an amount is a string',
      body: { ...logged, entries: [{ ...entry, amount: '20' }] },
    },
    { case: 'the reminder is a string', body: { ...logged, reminder: 'done' } },
  ])('rejects as unreadable when $case', async ({ body }) => {
    answeringJson(body, 201);

    expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
  });

  it('rejects as unreadable when the body is not JSON', async () => {
    answeringText('<html>Bad gateway</html>', 201);

    expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
  });

  it('rejects as unreachable when the daemon cannot be reached', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.reject(new TypeError('Failed to fetch')),
    );

    expect((await failureOf(call())).failure).toEqual({ kind: 'unreachable' });
  });

  it.each([
    { code: 'reminder_not_open', status: 409, message: 'The reminder is done' },
    {
      code: 'exercise_archived',
      status: 409,
      message: 'The exercise is archived',
    },
    {
      code: 'unknown_exercise',
      status: 400,
      message: 'No exercise has this id',
    },
    {
      code: 'invalid_request',
      status: 400,
      message: 'entries.0.at must not be in the future',
    },
    {
      code: 'limit_reached',
      status: 409,
      message: 'At most 50000 entries can be stored',
    },
    { code: 'not_found', status: 404, message: 'No such reminder' },
    {
      code: 'storage_error',
      status: 500,
      message: 'The data could not be saved; nothing changed',
    },
  ] as const)(
    "rejects with the daemon's $code and message",
    async ({ code, status, message }) => {
      answeringJson({ error: { code, message } }, status);

      expect((await failureOf(call())).failure).toEqual({
        kind: 'daemon',
        code,
        message,
      });
    },
  );
});

describe('createApiClient entry reads and writes (GH-7 AC 5, 7, 8)', () => {
  const entry = {
    id: NEW_ENTRY_ID,
    exerciseId: PUSH_UPS_ID,
    amount: 20,
    sets: 2,
    at: isoFromLocalTime(10, 35),
    reminderId: OPEN_REMINDER_ID,
    note: 'Slow tempo',
  };
  const page = { entries: [entry], total: 1 };
  const getEntries = () =>
    createApiClient().getEntries({
      from: '2026-11-19',
      to: '2026-11-19',
      limit: 500,
      offset: 0,
    });
  const updateEntry = () =>
    createApiClient().updateEntry(NEW_ENTRY_ID, { amount: 25 });
  const deleteEntry = () => createApiClient().deleteEntry(NEW_ENTRY_ID);

  it("requests GET /api/entries with the day's dates, limit and offset and resolves with the parsed page", async () => {
    const fetchMock = answeringJson(page);

    await expect(getEntries()).resolves.toEqual(page);

    const sent = await sentRequest(fetchMock);
    expect(sent.path).toBe('/api/entries');
    expect(sent.method).toBe('GET');
    expect(sent.query).toEqual({
      from: '2026-11-19',
      to: '2026-11-19',
      limit: '500',
      offset: '0',
    });
  });

  it('asks for a later page with its offset', async () => {
    const fetchMock = answeringJson(page);

    await createApiClient().getEntries({
      from: '2026-11-19',
      to: '2026-11-19',
      limit: 500,
      offset: 500,
    });

    expect((await sentRequest(fetchMock)).query).toEqual({
      from: '2026-11-19',
      to: '2026-11-19',
      limit: '500',
      offset: '500',
    });
  });

  it('sends an edit as PATCH /api/entries/:id with only the given fields and resolves with the stored entry', async () => {
    const stored = { ...entry, amount: 25 };
    const fetchMock = answeringJson(stored);

    await expect(updateEntry()).resolves.toEqual(stored);

    expect(await sentRequest(fetchMock)).toEqual({
      path: `/api/entries/${NEW_ENTRY_ID}`,
      query: {},
      method: 'PATCH',
      contentType: 'application/json',
      body: '{"amount":25}',
    });
  });

  it('sends cleared sets and note as null', async () => {
    const fetchMock = answeringJson({ ...entry, sets: undefined });

    await createApiClient().updateEntry(NEW_ENTRY_ID, {
      sets: null,
      note: null,
    });

    const sent = await sentRequest(fetchMock);
    expect(JSON.parse(sent.body ?? 'null')).toEqual({ sets: null, note: null });
  });

  it('sends a delete as DELETE /api/entries/:id with {} and resolves on 204', async () => {
    const fetchMock = answering(() => new Response(null, { status: 204 }));

    await expect(deleteEntry()).resolves.toBeUndefined();

    expect(await sentRequest(fetchMock)).toEqual({
      path: `/api/entries/${NEW_ENTRY_ID}`,
      query: {},
      method: 'DELETE',
      contentType: 'application/json',
      body: '{}',
    });
  });

  it.each([
    {
      write: 'updateEntry',
      call: (id: string) => createApiClient().updateEntry(id, { amount: 25 }),
    },
    {
      write: 'deleteEntry',
      call: (id: string) => createApiClient().deleteEntry(id),
    },
  ])('$write puts the entry id into the path encoded', async ({ call }) => {
    const fetchMock = answering(() => Response.json(entry, { status: 200 }));

    await call('a/b?c').catch(() => undefined);

    const [input] = fetchMock.mock.calls[0] ?? [];
    const url =
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.href
          : (input ?? '');
    expect(url.endsWith('/api/entries/a%2Fb%3Fc')).toBe(true);
  });

  it.each([
    { case: 'the total is missing', body: { entries: [entry] } },
    {
      case: 'an entry lacks its time',
      body: { entries: [{ ...entry, at: undefined }], total: 1 },
    },
    {
      case: 'an amount is a string',
      body: { entries: [{ ...entry, amount: '20' }], total: 1 },
    },
    { case: 'the total is a string', body: { entries: [entry], total: '1' } },
  ])('rejects a page as unreadable when $case', async ({ body }) => {
    answeringJson(body);

    expect((await failureOf(getEntries())).failure).toEqual({
      kind: 'unreadable',
    });
  });

  it.each([
    { case: 'the entry lacks its id', body: { ...entry, id: undefined } },
    { case: 'the sets are a string', body: { ...entry, sets: '2' } },
    { case: 'the entry is wrapped in another object', body: { entry } },
  ])('rejects an edit answer as unreadable when $case', async ({ body }) => {
    answeringJson(body);

    expect((await failureOf(updateEntry())).failure).toEqual({
      kind: 'unreadable',
    });
  });

  it.each([
    { call: getEntries, read: 'getEntries' },
    { call: updateEntry, read: 'updateEntry' },
  ])(
    '$read rejects as unreadable when the body is not JSON',
    async ({ call }) => {
      answeringText('<html>Bad gateway</html>');

      expect((await failureOf(call())).failure).toEqual({ kind: 'unreadable' });
    },
  );

  it.each([
    { call: getEntries, read: 'getEntries' },
    { call: updateEntry, read: 'updateEntry' },
    { call: deleteEntry, read: 'deleteEntry' },
  ])(
    '$read rejects as unreachable when the daemon cannot be reached',
    async ({ call }) => {
      vi.stubGlobal('fetch', () =>
        Promise.reject(new TypeError('Failed to fetch')),
      );

      expect((await failureOf(call())).failure).toEqual({
        kind: 'unreachable',
      });
    },
  );

  it.each([
    { code: 'not_found', status: 404, message: 'No such entry' },
    {
      code: 'unknown_exercise',
      status: 400,
      message: 'exerciseId names no exercise',
    },
    {
      code: 'exercise_archived',
      status: 409,
      message: 'The exercise is archived',
    },
    {
      code: 'invalid_request',
      status: 400,
      message: 'at must not be in the future',
    },
    {
      code: 'storage_error',
      status: 500,
      message: 'The data could not be saved; nothing changed',
    },
  ] as const)(
    "rejects an edit with the daemon's $code and message",
    async ({ code, status, message }) => {
      answeringJson({ error: { code, message } }, status);

      expect((await failureOf(updateEntry())).failure).toEqual({
        kind: 'daemon',
        code,
        message,
      });
    },
  );

  it.each([
    { code: 'not_found', status: 404, message: 'No such entry' },
    {
      code: 'storage_error',
      status: 500,
      message: 'The data could not be saved; nothing changed',
    },
  ] as const)(
    "rejects a delete with the daemon's $code and message",
    async ({ code, status, message }) => {
      answeringJson({ error: { code, message } }, status);

      expect((await failureOf(deleteEntry())).failure).toEqual({
        kind: 'daemon',
        code,
        message,
      });
    },
  );

  it('rejects a delete whose error status has no error body as unreadable', async () => {
    answeringText('<html>Bad gateway</html>', 502);

    expect((await failureOf(deleteEntry())).failure).toEqual({
      kind: 'unreadable',
    });
  });
});
