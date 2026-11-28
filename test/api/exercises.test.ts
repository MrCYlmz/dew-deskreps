import { afterEach, describe, expect, test } from 'vitest';

import {
  ExercisesResponseSchema,
  PatchExerciseResponseSchema,
  PostExerciseResponseSchema,
  ReminderSchema,
  type ErrorCode,
  type Exercise as ApiExercise,
} from '../../src/api/contract.js';
import {
  MAX_EXERCISES,
  type Exercise,
  type Reminder,
} from '../../src/domain/types.js';
import {
  expectError,
  instant,
  minutesAfter,
  openTestApp,
  sessionStart,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import { dataFile, entry, exercise, reminder } from '../helpers/data-file.js';
import {
  changedKinds,
  connectTab,
  stateEvents,
  type EventStream,
} from '../helpers/sse.js';

// GH-5 AC 18: GET /api/exercises (SPEC §7, FR-14, A28). GH-6 ACs 1–7:
// POST and PATCH /api/exercises (SPEC §7, §3.3, §4.4, FR-14 to FR-16, A1, A2,
// A25, A32) and the decisions of 2026-11-28 in tasks/GH-6/decisions.md.

const unknownExerciseId = '1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b';
const firstDue = minutesAfter(sessionStart, 60);

let harness: TestApp | undefined;
const streams: EventStream[] = [];

afterEach(async () => {
  for (const stream of streams.splice(0)) await stream.close();
  await harness?.makeWritable();
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp(options);
  return harness;
}

async function tab(app: TestApp): Promise<EventStream> {
  const stream = await connectTab(app);
  streams.push(stream);
  return stream;
}

async function listed(app: TestApp): Promise<ApiExercise[]> {
  const response = await app.send('/api/exercises');
  expect(response.status).toBe(200);
  return ExercisesResponseSchema.parse(await response.json()).exercises;
}

function postExercise(app: TestApp, body: unknown): Promise<Response> {
  return app.send('/api/exercises', { method: 'POST', body });
}

function patchExercise(
  app: TestApp,
  id: string,
  body: unknown,
): Promise<Response> {
  return app.send(`/api/exercises/${id}`, { method: 'PATCH', body });
}

async function created(app: TestApp, body: unknown): Promise<ApiExercise> {
  const response = await postExercise(app, body);
  expect(response.status).toBe(201);
  return PostExerciseResponseSchema.parse(await response.json());
}

async function patched(
  app: TestApp,
  id: string,
  body: unknown,
): Promise<ApiExercise> {
  const response = await patchExercise(app, id, body);
  expect(response.status).toBe(200);
  return PatchExerciseResponseSchema.parse(await response.json());
}

async function storedExercise(
  app: TestApp,
  id: string,
): Promise<Exercise | undefined> {
  return (await app.stored()).exercises.find((stored) => stored.id === id);
}

// Fires the first reminder at its due time (FR-2) and returns it as open.
async function withPending(app: TestApp): Promise<Reminder> {
  app.clock.set(firstDue);
  await app.reminders.tick();
  return ReminderSchema.parse((await app.state()).openReminder);
}

function exercisesNamed(count: number, archivedCount = 0): Exercise[] {
  return Array.from({ length: count }, (_, index) =>
    exercise({
      name: `Exercise ${String(index)}`,
      active: index >= archivedCount,
    }),
  );
}

const plank = {
  name: 'Plank',
  unit: 'seconds',
  category: 'core',
  defaultTarget: 30,
};

describe('GET /api/exercises', () => {
  const pushUps = exercise({ name: 'Push-ups' });
  const archived = exercise({ name: 'Dips', active: false });
  const disabled = exercise({ name: 'Squats', disabled: true });
  const favorite = exercise({
    name: 'Pull-ups',
    category: 'pull',
    favorite: true,
    maxTarget: 20,
    dailyGoal: 50,
  });

  test('answers every exercise as stored, archived ones included, each with hasEntries', async () => {
    const app = await open({
      data: dataFile({ exercises: [pushUps, archived, disabled, favorite] }),
    });

    const exercises = await listed(app);

    expect(exercises).toHaveLength(4);
    expect(exercises).toEqual(
      expect.arrayContaining([
        { ...pushUps, hasEntries: false },
        { ...archived, hasEntries: false },
        { ...disabled, hasEntries: false },
        { ...favorite, hasEntries: false },
      ]),
    );
  });

  test('hasEntries is true for an exercise with entries, archived ones too', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps, archived, disabled],
        entries: [
          entry(pushUps.id, { at: '2026-11-18T09:00:00.000Z' }),
          entry(archived.id, { at: '2026-11-18T10:00:00.000Z' }),
        ],
      }),
    });

    const byId = new Map(
      (await listed(app)).map((listedExercise) => [
        listedExercise.id,
        listedExercise.hasEntries,
      ]),
    );

    expect(byId.get(pushUps.id)).toBe(true);
    expect(byId.get(archived.id)).toBe(true);
    expect(byId.get(disabled.id)).toBe(false);
  });

  test('hasEntries turns true once an exercise is logged', async () => {
    const app = await open({ data: dataFile({ exercises: [pushUps] }) });
    await app.send('/api/entries', {
      method: 'POST',
      body: { entries: [{ exerciseId: pushUps.id, amount: 10 }] },
    });

    const [listedExercise] = await listed(app);

    expect(listedExercise?.hasEntries).toBe(true);
  });

  test('with no exercises answers an empty list', async () => {
    const app = await open({ data: dataFile() });

    expect(await listed(app)).toEqual([]);
  });

  test('keeps answering an exercise archived through PATCH, with hasEntries (GH-6 AC 6)', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps],
        entries: [entry(pushUps.id, { at: '2026-11-18T09:00:00.000Z' })],
      }),
    });
    await patched(app, pushUps.id, { active: false });

    expect(await listed(app)).toEqual([
      { ...pushUps, active: false, hasEntries: true },
    ]);
  });
});

describe('POST /api/exercises (AC 1)', () => {
  test('answers 201 with the stored exercise, the defaults filled in and hasEntries false', async () => {
    const app = await open();
    const now = new Date('2026-11-19T10:30:00.000Z');
    app.clock.set(now);

    const added = await created(app, plank);

    expect(added).toEqual({
      id: added.id,
      name: 'Plank',
      unit: 'seconds',
      category: 'core',
      defaultTarget: 30,
      favorite: false,
      disabled: false,
      active: true,
      createdAt: added.createdAt,
      hasEntries: false,
    });
    expect(instant(added.createdAt)).toBe(now.getTime());
  });

  test('stores the exercise it answers, without hasEntries', async () => {
    const app = await open();

    const { hasEntries, ...added } = await created(app, plank);

    expect(hasEntries).toBe(false);
    expect((await app.stored()).exercises).toEqual([added]);
  });

  test('stores maxTarget, dailyGoal, favorite and disabled as sent', async () => {
    const app = await open();

    const added = await created(app, {
      name: 'Pull-ups',
      unit: 'reps',
      category: 'pull',
      defaultTarget: 5,
      maxTarget: 12,
      dailyGoal: 50,
      favorite: true,
      disabled: true,
    });

    expect(added).toMatchObject({
      maxTarget: 12,
      dailyGoal: 50,
      favorite: true,
      disabled: true,
      active: true,
    });
    expect(await storedExercise(app, added.id)).toMatchObject({
      maxTarget: 12,
      dailyGoal: 50,
      favorite: true,
      disabled: true,
    });
  });

  test('gives each new exercise its own id', async () => {
    const existing = exercise({ name: 'Push-ups' });
    const app = await open({ data: dataFile({ exercises: [existing] }) });

    const first = await created(app, plank);
    const second = await created(app, { ...plank, name: 'Side plank' });

    expect(new Set([existing.id, first.id, second.id]).size).toBe(3);
  });

  test('lists the new exercise in GET /api/exercises', async () => {
    const app = await open();

    const added = await created(app, plank);

    expect(await listed(app)).toEqual([added]);
  });

  test('stores the name trimmed', async () => {
    const app = await open();

    const added = await created(app, { ...plank, name: '  Plank  ' });

    expect(added.name).toBe('Plank');
    expect((await storedExercise(app, added.id))?.name).toBe('Plank');
  });

  test('stores the name as sent, not normalised to NFC', async () => {
    const app = await open();
    const decomposed = 'Café stretch';

    const added = await created(app, { ...plank, name: decomposed });

    expect(added.name).toBe(decomposed);
    expect((await storedExercise(app, added.id))?.name).toBe(decomposed);
  });

  test('accepts maxTarget equal to defaultTarget', async () => {
    const app = await open();

    const added = await created(app, { ...plank, maxTarget: 30 });

    expect(added.maxTarget).toBe(30);
  });

  test('maxTarget below defaultTarget answers 400 invalid_request naming maxTarget', async () => {
    const app = await open();

    const message = await expectError(
      await postExercise(app, { ...plank, maxTarget: 29 }),
      400,
      'invalid_request',
    );

    expect(message).toContain('maxTarget');
    expect((await app.stored()).exercises).toEqual([]);
  });

  test.each([
    ['a name of 60 characters', { name: 'a'.repeat(60) }],
    ['a name of 60 characters inside spaces', { name: ` ${'a'.repeat(60)} ` }],
    ['a name of 1 character', { name: 'a' }],
    ['the smallest targets', { defaultTarget: 1, maxTarget: 1 }],
    ['the largest targets', { defaultTarget: 1000, maxTarget: 1000 }],
    ['the smallest dailyGoal', { dailyGoal: 1 }],
    ['the largest dailyGoal', { dailyGoal: 10_000 }],
  ])('accepts %s (§3.3)', async (_case, change) => {
    const app = await open();

    await created(app, { ...plank, ...change });
  });

  test.each([
    ['an empty name', { name: '' }, 'name'],
    ['a name of spaces only', { name: '   ' }, 'name'],
    ['a name of 61 characters', { name: 'a'.repeat(61) }, 'name'],
    ['a name with a tab inside', { name: 'Push\tups' }, 'name'],
    ['a name ending in a newline', { name: 'Push-ups\n' }, 'name'],
    ['a name with U+007F', { name: 'Push\u007fups' }, 'name'],
    ['a name with U+0085', { name: 'Push\u0085ups' }, 'name'],
    ['a name that is not a string', { name: 15 }, 'name'],
    ['an unknown unit', { unit: 'kg' }, 'unit'],
    ['an unknown category', { category: 'cardio' }, 'category'],
    ['defaultTarget 0', { defaultTarget: 0 }, 'defaultTarget'],
    ['defaultTarget 1001', { defaultTarget: 1001 }, 'defaultTarget'],
    ['a fractional defaultTarget', { defaultTarget: 1.5 }, 'defaultTarget'],
    ['defaultTarget as a string', { defaultTarget: '30' }, 'defaultTarget'],
    ['maxTarget 1001', { maxTarget: 1001 }, 'maxTarget'],
    ['maxTarget null', { maxTarget: null }, 'maxTarget'],
    ['dailyGoal 0', { dailyGoal: 0 }, 'dailyGoal'],
    ['dailyGoal 10 001', { dailyGoal: 10_001 }, 'dailyGoal'],
    ['favorite as a string', { favorite: 'true' }, 'favorite'],
    ['disabled as a number', { disabled: 1 }, 'disabled'],
    ['an unknown field', { colour: 'red' }, 'colour'],
    ['an id', { id: unknownExerciseId }, 'id'],
    ['active', { active: true }, 'active'],
    ['createdAt', { createdAt: '2026-11-19T08:00:00.000Z' }, 'createdAt'],
    ['hasEntries', { hasEntries: false }, 'hasEntries'],
  ])(
    '%s answers 400 invalid_request naming the field and stores nothing',
    async (_case, change, field) => {
      const app = await open();

      const message = await expectError(
        await postExercise(app, { ...plank, ...change }),
        400,
        'invalid_request',
      );

      expect(message).toContain(field);
      expect((await app.stored()).exercises).toEqual([]);
    },
  );

  test.each(['name', 'unit', 'category', 'defaultTarget'])(
    'a body without %s answers 400 invalid_request',
    async (field) => {
      const app = await open();
      const body = Object.fromEntries(
        Object.entries(plank).filter(([key]) => key !== field),
      );

      const message = await expectError(
        await postExercise(app, body),
        400,
        'invalid_request',
      );

      expect(message).toContain(field);
    },
  );
});

describe('PATCH /api/exercises/:id (AC 2)', () => {
  const pushUps = exercise({
    name: 'Push-ups',
    unit: 'reps',
    category: 'push',
    defaultTarget: 15,
    maxTarget: 25,
    dailyGoal: 100,
  });

  async function withPushUps(): Promise<TestApp> {
    return open({ data: dataFile({ exercises: [pushUps] }) });
  }

  test.each([
    ['name', { name: 'Knee push-ups' }],
    ['unit', { unit: 'seconds' }],
    ['category', { category: 'core' }],
    ['defaultTarget', { defaultTarget: 20 }],
    ['maxTarget', { maxTarget: 30 }],
    ['dailyGoal', { dailyGoal: 150 }],
    ['favorite', { favorite: true }],
    ['disabled', { disabled: true }],
  ])(
    'changes %s alone and answers the exercise as stored plus hasEntries',
    async (_field, change) => {
      const app = await withPushUps();

      const answer = await patched(app, pushUps.id, change);

      expect(answer).toEqual({ ...pushUps, ...change, hasEntries: false });
      expect(await storedExercise(app, pushUps.id)).toEqual({
        ...pushUps,
        ...change,
      });
    },
  );

  test('changes several fields in one request', async () => {
    const app = await withPushUps();
    const change = {
      name: 'Diamond push-ups',
      category: 'push',
      defaultTarget: 8,
      maxTarget: 12,
      disabled: true,
    };

    const answer = await patched(app, pushUps.id, change);

    expect(answer).toEqual({ ...pushUps, ...change, hasEntries: false });
  });

  test('stores a new name trimmed', async () => {
    const app = await withPushUps();

    const answer = await patched(app, pushUps.id, { name: '  Wall push-ups ' });

    expect(answer.name).toBe('Wall push-ups');
    expect((await storedExercise(app, pushUps.id))?.name).toBe('Wall push-ups');
  });

  test('keeps id and createdAt', async () => {
    const app = await withPushUps();

    const answer = await patched(app, pushUps.id, { name: 'Knee push-ups' });

    expect(answer.id).toBe(pushUps.id);
    expect(answer.createdAt).toBe(pushUps.createdAt);
  });

  test('answers hasEntries true for an exercise with entries', async () => {
    const app = await open({
      data: dataFile({
        exercises: [pushUps],
        entries: [entry(pushUps.id, { at: '2026-11-18T09:00:00.000Z' })],
      }),
    });

    const answer = await patched(app, pushUps.id, { category: 'core' });

    expect(answer.hasEntries).toBe(true);
  });

  test('maxTarget null clears it', async () => {
    const app = await withPushUps();

    const answer = await patched(app, pushUps.id, { maxTarget: null });

    expect(answer).not.toHaveProperty('maxTarget');
    expect(await storedExercise(app, pushUps.id)).not.toHaveProperty(
      'maxTarget',
    );
  });

  test('dailyGoal null clears it', async () => {
    const app = await withPushUps();

    const answer = await patched(app, pushUps.id, { dailyGoal: null });

    expect(answer).not.toHaveProperty('dailyGoal');
    expect(await storedExercise(app, pushUps.id)).not.toHaveProperty(
      'dailyGoal',
    );
  });

  test('active false archives an exercise without entries', async () => {
    const app = await withPushUps();

    const answer = await patched(app, pushUps.id, { active: false });

    expect(answer).toEqual({ ...pushUps, active: false, hasEntries: false });
    expect((await storedExercise(app, pushUps.id))?.active).toBe(false);
  });

  test('active false archives an exercise with entries and keeps them (FR-15)', async () => {
    const logged = entry(pushUps.id, { at: '2026-11-18T09:00:00.000Z' });
    const app = await open({
      data: dataFile({ exercises: [pushUps], entries: [logged] }),
    });

    const answer = await patched(app, pushUps.id, { active: false });

    expect(answer).toEqual({ ...pushUps, active: false, hasEntries: true });
    expect((await app.stored()).entries).toEqual([logged]);
  });

  test('archives and changes other fields in one request', async () => {
    const app = await withPushUps();

    const answer = await patched(app, pushUps.id, {
      active: false,
      disabled: true,
    });

    expect(answer).toMatchObject({ active: false, disabled: true });
  });

  describe('maxTarget at least defaultTarget after the change (FR-14)', () => {
    test('a maxTarget below the stored defaultTarget answers 400 invalid_request', async () => {
      const app = await withPushUps();

      await expectError(
        await patchExercise(app, pushUps.id, { maxTarget: 14 }),
        400,
        'invalid_request',
      );
      expect(await storedExercise(app, pushUps.id)).toEqual(pushUps);
    });

    test('a defaultTarget above the stored maxTarget answers 400 invalid_request', async () => {
      const app = await withPushUps();

      await expectError(
        await patchExercise(app, pushUps.id, { defaultTarget: 26 }),
        400,
        'invalid_request',
      );
      expect(await storedExercise(app, pushUps.id)).toEqual(pushUps);
    });

    test('both sent with maxTarget below defaultTarget answers 400 invalid_request', async () => {
      const app = await withPushUps();

      await expectError(
        await patchExercise(app, pushUps.id, {
          defaultTarget: 20,
          maxTarget: 19,
        }),
        400,
        'invalid_request',
      );
    });

    test('raising both together past the stored maxTarget is allowed', async () => {
      const app = await withPushUps();

      const answer = await patched(app, pushUps.id, {
        defaultTarget: 40,
        maxTarget: 50,
      });

      expect(answer).toMatchObject({ defaultTarget: 40, maxTarget: 50 });
    });

    test('a defaultTarget equal to the stored maxTarget is allowed', async () => {
      const app = await withPushUps();

      const answer = await patched(app, pushUps.id, { defaultTarget: 25 });

      expect(answer.defaultTarget).toBe(25);
    });

    test('clearing maxTarget lets defaultTarget pass the old one', async () => {
      const app = await withPushUps();

      const answer = await patched(app, pushUps.id, {
        defaultTarget: 40,
        maxTarget: null,
      });

      expect(answer.defaultTarget).toBe(40);
      expect(answer).not.toHaveProperty('maxTarget');
    });

    test('without a stored maxTarget any defaultTarget is allowed', async () => {
      const noMax = exercise({ name: 'Squats', defaultTarget: 15 });
      const app = await open({ data: dataFile({ exercises: [noMax] }) });

      const answer = await patched(app, noMax.id, { defaultTarget: 1000 });

      expect(answer.defaultTarget).toBe(1000);
    });
  });

  test.each([
    ['an empty body', {}],
    ['active true', { active: true }],
    ['an empty name', { name: '' }],
    ['a name of spaces only', { name: '  ' }],
    ['a name of 61 characters', { name: 'a'.repeat(61) }],
    ['a name with a tab inside', { name: 'Push\tups' }],
    ['a name null', { name: null }],
    ['an unknown unit', { unit: 'kg' }],
    ['unit null', { unit: null }],
    ['an unknown category', { category: 'cardio' }],
    ['defaultTarget 0', { defaultTarget: 0 }],
    ['defaultTarget null', { defaultTarget: null }],
    ['maxTarget 1001', { maxTarget: 1001 }],
    ['a fractional maxTarget', { maxTarget: 20.5 }],
    ['dailyGoal 10 001', { dailyGoal: 10_001 }],
    ['favorite null', { favorite: null }],
    ['disabled as a string', { disabled: 'yes' }],
    ['an unknown field', { colour: 'red' }],
    ['an id', { id: unknownExerciseId }],
    ['createdAt', { createdAt: '2026-11-19T08:00:00.000Z' }],
    ['hasEntries', { hasEntries: true }],
  ])(
    '%s answers 400 invalid_request and changes nothing',
    async (_case, body) => {
      const app = await withPushUps();

      await expectError(
        await patchExercise(app, pushUps.id, body),
        400,
        'invalid_request',
      );
      expect(await storedExercise(app, pushUps.id)).toEqual(pushUps);
    },
  );

  test('active true on an archived exercise answers 400 invalid_request (unarchive is #36)', async () => {
    const archived = exercise({ name: 'Dips', active: false });
    const app = await open({ data: dataFile({ exercises: [archived] }) });

    await expectError(
      await patchExercise(app, archived.id, { active: true }),
      400,
      'invalid_request',
    );
    expect((await storedExercise(app, archived.id))?.active).toBe(false);
  });

  test.each([
    ['a name', { name: 'Ring dips' }],
    ['disabled', { disabled: true }],
    ['the category', { category: 'core' }],
    ['maxTarget null', { maxTarget: null }],
  ])(
    'a PATCH of an archived exercise changing %s answers 409 exercise_archived and changes nothing',
    async (_case, body) => {
      const archived = exercise({
        name: 'Dips',
        active: false,
        maxTarget: 20,
      });
      const app = await open({ data: dataFile({ exercises: [archived] }) });

      await expectError(
        await patchExercise(app, archived.id, body),
        409,
        'exercise_archived',
      );
      expect(await storedExercise(app, archived.id)).toEqual(archived);
    },
  );

  describe('a PATCH that changes nothing (decision 2026-11-28)', () => {
    test.each([
      ['the same name', { name: 'Push-ups' }],
      ['the same values', { category: 'push', defaultTarget: 15 }],
      ['the same flags', { favorite: false, disabled: false }],
    ])('with %s answers 200 with the exercise', async (_case, body) => {
      const app = await withPushUps();

      const answer = await patched(app, pushUps.id, body);

      expect(answer).toEqual({ ...pushUps, hasEntries: false });
    });

    test('clearing a maxTarget that is not set answers 200 with the exercise', async () => {
      const noMax = exercise({ name: 'Squats' });
      const app = await open({ data: dataFile({ exercises: [noMax] }) });

      const answer = await patched(app, noMax.id, { maxTarget: null });

      expect(answer).toEqual({ ...noMax, hasEntries: false });
    });

    test.skipIf(process.getuid?.() === 0)(
      'writes nothing: it succeeds while the data file cannot be written',
      async () => {
        const app = await withPushUps();
        await app.makeReadOnly();

        const answer = await patched(app, pushUps.id, { name: 'Push-ups' });

        expect(answer).toEqual({ ...pushUps, hasEntries: false });
      },
    );

    test('sends no event', async () => {
      const app = await withPushUps();
      const stream = await tab(app);

      await patched(app, pushUps.id, { name: 'Push-ups', disabled: false });

      expect(await stream.eventsSoFar()).toEqual([]);
    });
  });
});

describe('unique names (AC 3, A1)', () => {
  const pushUps = exercise({ name: 'Push-ups' });
  const archivedDips = exercise({ name: 'Dips', active: false });
  const cafe = exercise({ name: 'Café squats', category: 'legs' });

  async function withNames(): Promise<TestApp> {
    return open({
      data: dataFile({ exercises: [pushUps, archivedDips, cafe] }),
    });
  }

  test.each([
    ['the same name', 'Push-ups'],
    ['a name differing only in case', 'PUSH-UPS'],
    ['a name differing only in surrounding spaces', '  push-ups '],
    ['the name of an archived exercise', 'dips'],
    ['the decomposed form of a composed name', 'CAFÉ SQUATS'],
  ])(
    'POST with %s answers 409 exercise_name_taken and stores nothing',
    async (_case, name) => {
      const app = await withNames();

      await expectError(
        await postExercise(app, { ...plank, name }),
        409,
        'exercise_name_taken',
      );
      expect((await app.stored()).exercises).toHaveLength(3);
    },
  );

  test('POST with a composed name clashing with a decomposed stored one answers 409', async () => {
    const decomposed = exercise({ name: 'Café lunges' });
    const app = await open({ data: dataFile({ exercises: [decomposed] }) });

    await expectError(
      await postExercise(app, { ...plank, name: 'café lunges' }),
      409,
      'exercise_name_taken',
    );
  });

  test.each([
    ['another exercise’s name in another case', 'push-ups'],
    ['an archived exercise’s name', 'DIPS'],
    ['the decomposed form of another composed name', 'Café squats'],
  ])(
    'PATCH renaming to %s answers 409 exercise_name_taken and changes nothing',
    async (_case, name) => {
      const plankExercise = exercise({ name: 'Plank', category: 'core' });
      const app = await open({
        data: dataFile({
          exercises: [pushUps, archivedDips, cafe, plankExercise],
        }),
      });

      await expectError(
        await patchExercise(app, plankExercise.id, { name }),
        409,
        'exercise_name_taken',
      );
      expect(await storedExercise(app, plankExercise.id)).toEqual(
        plankExercise,
      );
    },
  );

  test('PATCH renaming an exercise to another case of its own name is allowed', async () => {
    const app = await withNames();

    const answer = await patched(app, pushUps.id, { name: 'PUSH-UPS' });

    expect(answer.name).toBe('PUSH-UPS');
    expect((await storedExercise(app, pushUps.id))?.name).toBe('PUSH-UPS');
  });

  test('PATCH renaming an exercise to the decomposed form of its own name is allowed', async () => {
    const app = await withNames();

    const answer = await patched(app, cafe.id, { name: 'Café squats' });

    expect(answer.name).toBe('Café squats');
  });

  test('a name that differs in more than case and form is free', async () => {
    const app = await withNames();

    await created(app, { ...plank, name: 'Push-ups wide' });
  });

  test('a data file with two names that clash still loads (decision 2026-11-28)', async () => {
    const clash = exercise({ name: 'push-ups' });
    const app = await open({
      data: dataFile({ exercises: [pushUps, clash] }),
    });

    expect(await listed(app)).toHaveLength(2);
  });

  describe('names that already clash in a hand-edited file (AC 3, amended 2026-11-28)', () => {
    const clash = exercise({ name: 'push-ups' });
    const dips = exercise({ name: 'Dips' });

    async function withClash(): Promise<TestApp> {
      return open({
        data: dataFile({ exercises: [pushUps, clash, dips] }),
      });
    }

    test('a PATCH sending the exercise’s own name with another change is allowed', async () => {
      const app = await withClash();

      const answer = await patched(app, clash.id, {
        name: 'push-ups',
        defaultTarget: 20,
      });

      expect(answer).toEqual({
        ...clash,
        defaultTarget: 20,
        hasEntries: false,
      });
      expect(await storedExercise(app, clash.id)).toEqual({
        ...clash,
        defaultTarget: 20,
      });
    });

    test('a PATCH sending its own name in another case and form is allowed', async () => {
      const app = await withClash();

      const answer = await patched(app, pushUps.id, {
        name: ' PUSH-UPS ',
        category: 'core',
      });

      expect(answer).toMatchObject({ name: 'PUSH-UPS', category: 'core' });
    });

    test('a PATCH without a name on a clashing exercise is allowed', async () => {
      const app = await withClash();

      const answer = await patched(app, clash.id, { disabled: true });

      expect(answer.disabled).toBe(true);
    });

    test('renaming a clashing exercise onto another exercise’s name answers 409', async () => {
      const app = await withClash();

      await expectError(
        await patchExercise(app, clash.id, { name: 'DIPS' }),
        409,
        'exercise_name_taken',
      );
      expect(await storedExercise(app, clash.id)).toEqual(clash);
    });

    test('renaming another exercise onto the clashing name answers 409', async () => {
      const app = await withClash();

      await expectError(
        await patchExercise(app, dips.id, { name: 'Push-ups' }),
        409,
        'exercise_name_taken',
      );
      expect(await storedExercise(app, dips.id)).toEqual(dips);
    });
  });

  test('of two POSTs with the same name at once, one is stored', async () => {
    const app = await open();

    const responses = await Promise.all([
      postExercise(app, plank),
      postExercise(app, { ...plank, name: 'PLANK' }),
    ]);

    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect((await app.stored()).exercises).toHaveLength(1);
  });
});

describe('unit changes (AC 4, A1)', () => {
  const pushUps = exercise({ name: 'Push-ups', unit: 'reps' });
  const logged = entry(pushUps.id, { at: '2026-11-18T09:00:00.000Z' });

  test('a unit change on an exercise with entries answers 409 exercise_has_entries', async () => {
    const app = await open({
      data: dataFile({ exercises: [pushUps], entries: [logged] }),
    });

    await expectError(
      await patchExercise(app, pushUps.id, { unit: 'seconds' }),
      409,
      'exercise_has_entries',
    );
    expect(await storedExercise(app, pushUps.id)).toEqual(pushUps);
  });

  test('a refused unit change leaves the other fields of the request unchanged too', async () => {
    const app = await open({
      data: dataFile({ exercises: [pushUps], entries: [logged] }),
    });

    await expectError(
      await patchExercise(app, pushUps.id, {
        unit: 'seconds',
        name: 'Push-up hold',
        defaultTarget: 30,
      }),
      409,
      'exercise_has_entries',
    );
    expect(await storedExercise(app, pushUps.id)).toEqual(pushUps);
  });

  test('the same unit on an exercise with entries is not a change', async () => {
    const app = await open({
      data: dataFile({ exercises: [pushUps], entries: [logged] }),
    });

    const answer = await patched(app, pushUps.id, {
      unit: 'reps',
      defaultTarget: 20,
    });

    expect(answer).toEqual({
      ...pushUps,
      defaultTarget: 20,
      hasEntries: true,
    });
  });

  test('a unit change on an exercise without entries is allowed', async () => {
    const app = await open({ data: dataFile({ exercises: [pushUps] }) });

    const answer = await patched(app, pushUps.id, { unit: 'seconds' });

    expect(answer.unit).toBe('seconds');
  });

  test('an entry of another exercise does not lock the unit', async () => {
    const squats = exercise({ name: 'Squats', category: 'legs' });
    const app = await open({
      data: dataFile({
        exercises: [pushUps, squats],
        entries: [entry(squats.id, { at: '2026-11-18T09:00:00.000Z' })],
      }),
    });

    const answer = await patched(app, pushUps.id, { unit: 'seconds' });

    expect(answer.unit).toBe('seconds');
  });

  test('the unit locks once the exercise is logged', async () => {
    const app = await open({ data: dataFile({ exercises: [pushUps] }) });
    await app.send('/api/entries', {
      method: 'POST',
      body: { entries: [{ exerciseId: pushUps.id, amount: 10 }] },
    });

    await expectError(
      await patchExercise(app, pushUps.id, { unit: 'seconds' }),
      409,
      'exercise_has_entries',
    );
  });
});

describe('the exercises limit (AC 5, §3.3, A25)', () => {
  test('exercise number 500 is stored', async () => {
    const app = await open({
      data: dataFile({ exercises: exercisesNamed(MAX_EXERCISES - 1) }),
    });

    await created(app, plank);

    expect((await app.stored()).exercises).toHaveLength(MAX_EXERCISES);
  });

  test('exercise number 501 answers 409 limit_reached and stores nothing', async () => {
    const app = await open({
      data: dataFile({ exercises: exercisesNamed(MAX_EXERCISES) }),
    });
    const before = await app.storedText();

    await expectError(await postExercise(app, plank), 409, 'limit_reached');

    expect(await app.storedText()).toBe(before);
    expect(await listed(app)).toHaveLength(MAX_EXERCISES);
  });

  test('archived exercises count towards the limit', async () => {
    const app = await open({
      data: dataFile({ exercises: exercisesNamed(MAX_EXERCISES, 100) }),
    });

    await expectError(await postExercise(app, plank), 409, 'limit_reached');
  });

  test('of two POSTs at once for the last place, one is stored', async () => {
    const app = await open({
      data: dataFile({ exercises: exercisesNamed(MAX_EXERCISES - 1) }),
    });

    const responses = await Promise.all([
      postExercise(app, plank),
      postExercise(app, { ...plank, name: 'Side plank' }),
    ]);

    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect((await app.stored()).exercises).toHaveLength(MAX_EXERCISES);
  });
});

describe('path ids and check order (AC 5, SPEC §7)', () => {
  const pushUps = exercise({ name: 'Push-ups', defaultTarget: 15 });
  const squats = exercise({ name: 'Squats', category: 'legs' });
  const archived = exercise({ name: 'Dips', active: false });
  const logged = entry(archived.id, { at: '2026-11-18T09:00:00.000Z' });

  async function withExercises(): Promise<TestApp> {
    return open({
      data: dataFile({
        exercises: [pushUps, squats, archived],
        entries: [logged],
      }),
    });
  }

  test.each(['not-a-uuid', '123'])(
    'a malformed id %s answers 400 invalid_request naming id',
    async (id) => {
      const app = await withExercises();

      const message = await expectError(
        await patchExercise(app, id, { disabled: true }),
        400,
        'invalid_request',
      );

      expect(message).toMatch(/^id\b/);
    },
  );

  // The route answers a known id first, so the 404 is the exercise's, not
  // the one for a missing route.
  test('an unknown id answers 404 not_found', async () => {
    const app = await withExercises();
    await patched(app, pushUps.id, { disabled: true });
    const before = await app.storedText();

    await expectError(
      await patchExercise(app, unknownExerciseId, { disabled: true }),
      404,
      'not_found',
    );
    expect(await app.storedText()).toBe(before);
  });

  test('PATCH: a malformed id before a bad body', async () => {
    const app = await withExercises();

    const message = await expectError(
      await patchExercise(app, 'not-a-uuid', { defaultTarget: 0 }),
      400,
      'invalid_request',
    );

    expect(message).toMatch(/^id\b/);
  });

  test.each<[string, string, unknown, number, ErrorCode]>([
    [
      'a bad body before an unknown id',
      unknownExerciseId,
      { defaultTarget: 0 },
      400,
      'invalid_request',
    ],
    [
      'an empty body before an unknown id',
      unknownExerciseId,
      {},
      400,
      'invalid_request',
    ],
    [
      'active true before an unknown id',
      unknownExerciseId,
      { active: true },
      400,
      'invalid_request',
    ],
    [
      'active true before an archived exercise',
      archived.id,
      { active: true },
      400,
      'invalid_request',
    ],
    [
      'a bad body before an archived exercise',
      archived.id,
      { name: '' },
      400,
      'invalid_request',
    ],
    [
      'an archived exercise before a taken name',
      archived.id,
      { name: 'Squats' },
      409,
      'exercise_archived',
    ],
    [
      'an archived exercise before a unit change on one with entries',
      archived.id,
      { unit: 'seconds' },
      409,
      'exercise_archived',
    ],
    [
      'an archived exercise before maxTarget below defaultTarget',
      archived.id,
      { maxTarget: 1 },
      409,
      'exercise_archived',
    ],
  ])('PATCH: %s', async (_case, id, body, status, code) => {
    const app = await withExercises();
    const before = await app.storedText();

    await expectError(await patchExercise(app, id, body), status, code);

    expect(await app.storedText()).toBe(before);
  });

  test('PATCH: an unknown id before a taken name', async () => {
    const app = await withExercises();
    await patched(app, pushUps.id, { disabled: true });

    await expectError(
      await patchExercise(app, unknownExerciseId, { name: 'Squats' }),
      404,
      'not_found',
    );
  });

  test('POST: maxTarget below defaultTarget before a taken name', async () => {
    const app = await withExercises();

    const message = await expectError(
      await postExercise(app, {
        ...plank,
        name: 'Squats',
        defaultTarget: 30,
        maxTarget: 10,
      }),
      400,
      'invalid_request',
    );

    expect(message).toContain('maxTarget');
  });

  test('POST: a bad body before the exercises limit', async () => {
    const app = await open({
      data: dataFile({ exercises: exercisesNamed(MAX_EXERCISES) }),
    });

    await expectError(
      await postExercise(app, { ...plank, defaultTarget: 0 }),
      400,
      'invalid_request',
    );
  });
});

describe('a write that fails (AC 5, SPEC §3.5)', () => {
  const pushUps = exercise({ name: 'Push-ups' });

  test.skipIf(process.getuid?.() === 0)(
    'POST answers 500 storage_error and changes nothing, in the file or in memory',
    async () => {
      const app = await open({ data: dataFile({ exercises: [pushUps] }) });
      const before = await app.storedText();
      const listedBefore = await listed(app);
      await app.makeReadOnly();

      const message = await expectError(
        await postExercise(app, plank),
        500,
        'storage_error',
      );

      expect(message).not.toContain(app.dataDir);
      expect(await app.storedText()).toBe(before);
      expect(await listed(app)).toEqual(listedBefore);
      await app.makeWritable();
      await created(app, plank);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'PATCH answers 500 storage_error and changes nothing, in the file or in memory',
    async () => {
      const app = await open({ data: dataFile({ exercises: [pushUps] }) });
      const before = await app.storedText();
      await app.makeReadOnly();

      await expectError(
        await patchExercise(app, pushUps.id, { disabled: true }),
        500,
        'storage_error',
      );

      expect(await app.storedText()).toBe(before);
      expect(await listed(app)).toEqual([{ ...pushUps, hasEntries: false }]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    'a failed write sends no changed event',
    async () => {
      const app = await open({ data: dataFile({ exercises: [pushUps] }) });
      const stream = await tab(app);
      await app.makeReadOnly();

      await expectError(await postExercise(app, plank), 500, 'storage_error');

      expect(changedKinds(await stream.eventsSoFar())).toEqual([]);
    },
  );
});

describe('events (AC 6, SPEC §7 Events)', () => {
  // Candidates in createdAt order, so with no suggestion stored the rule of
  // §4.4 suggests pushUps first.
  const pushUps = exercise({
    name: 'Push-ups',
    defaultTarget: 15,
    createdAt: '2026-11-01T08:00:00.000Z',
  });
  const squats = exercise({
    name: 'Squats',
    category: 'legs',
    defaultTarget: 20,
    createdAt: '2026-11-02T08:00:00.000Z',
  });

  async function withTwo(): Promise<TestApp> {
    return open({ data: dataFile({ exercises: [pushUps, squats] }) });
  }

  test('POST sends changed: exercises', async () => {
    const app = await withTwo();
    const stream = await tab(app);

    await created(app, plank);

    expect(changedKinds(await stream.eventsSoFar())).toEqual(['exercises']);
  });

  test('PATCH sends changed: exercises', async () => {
    const app = await withTwo();
    const stream = await tab(app);

    await patched(app, squats.id, { name: 'Air squats' });

    expect(changedKinds(await stream.eventsSoFar())).toEqual(['exercises']);
  });

  test('archiving sends changed: exercises', async () => {
    const app = await withTwo();
    const stream = await tab(app);

    await patched(app, squats.id, { active: false });

    expect(changedKinds(await stream.eventsSoFar())).toEqual(['exercises']);
  });

  test.each<[string, unknown, number, ErrorCode]>([
    ['a taken name', { name: 'Squats' }, 409, 'exercise_name_taken'],
    ['maxTarget below defaultTarget', { maxTarget: 1 }, 400, 'invalid_request'],
  ])(
    'a PATCH refused for %s sends no event',
    async (_case, body, status, code) => {
      const app = await withTwo();
      const stream = await tab(app);

      await expectError(
        await patchExercise(app, pushUps.id, body),
        status,
        code,
      );

      expect(await stream.eventsSoFar()).toEqual([]);
    },
  );

  test('a POST refused for a taken name sends no event', async () => {
    const app = await withTwo();
    const stream = await tab(app);

    await expectError(
      await postExercise(app, { ...plank, name: 'push-ups' }),
      409,
      'exercise_name_taken',
    );

    expect(await stream.eventsSoFar()).toEqual([]);
  });

  test.each([
    ['disabling', { disabled: true }],
    ['archiving', { active: false }],
  ])(
    '%s the suggested exercise sends state with the new suggestion',
    async (_case, body) => {
      const app = await withTwo();
      expect((await app.state()).suggestion?.exerciseId).toBe(pushUps.id);
      const stream = await tab(app);

      await patched(app, pushUps.id, body);

      const sent = stateEvents(await stream.eventsSoFar());
      expect(sent.at(-1)).toEqual(await app.state());
      expect(sent.at(-1)?.suggestion?.exerciseId).toBe(squats.id);
    },
  );

  test('adding an exercise when there was none sends state with its suggestion', async () => {
    const app = await open();
    expect((await app.state()).suggestion).toBeNull();
    const stream = await tab(app);

    const added = await created(app, plank);

    const sent = stateEvents(await stream.eventsSoFar());
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.suggestion?.exerciseId).toBe(added.id);
  });

  test('disabling the only candidate sends state without a suggestion', async () => {
    const app = await open({ data: dataFile({ exercises: [pushUps] }) });
    const stream = await tab(app);

    await patched(app, pushUps.id, { disabled: true });

    const sent = stateEvents(await stream.eventsSoFar());
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.suggestion).toBeNull();
  });

  test('changing the suggested exercise’s defaultTarget sends state with the new amount', async () => {
    const app = await withTwo();
    const stream = await tab(app);

    await patched(app, pushUps.id, { defaultTarget: 18 });

    const sent = stateEvents(await stream.eventsSoFar());
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.suggestion?.amount).toBe(18);
  });

  test('renaming the suggested exercise sends state with the new reason', async () => {
    const app = await withTwo();
    const stream = await tab(app);

    await patched(app, pushUps.id, { name: 'Knee push-ups' });

    const sent = stateEvents(await stream.eventsSoFar());
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.suggestion?.reason).toContain('Knee push-ups');
  });

  test('enabling an exercise that becomes the suggestion sends state', async () => {
    const app = await open({
      data: dataFile({
        exercises: [{ ...pushUps, disabled: true }, squats],
      }),
    });
    expect((await app.state()).suggestion?.exerciseId).toBe(squats.id);
    const stream = await tab(app);

    await patched(app, pushUps.id, { disabled: false });

    const sent = stateEvents(await stream.eventsSoFar());
    expect(sent.at(-1)).toEqual(await app.state());
    expect(sent.at(-1)?.suggestion?.exerciseId).toBe(pushUps.id);
  });
});

describe('suggestions after disabling or archiving (AC 7, §4.4, A2)', () => {
  const pushUps = exercise({
    name: 'Push-ups',
    defaultTarget: 15,
    createdAt: '2026-11-01T08:00:00.000Z',
  });
  const squats = exercise({
    name: 'Squats',
    category: 'legs',
    defaultTarget: 20,
    createdAt: '2026-11-02T08:00:00.000Z',
  });
  const plankExercise = exercise({
    name: 'Plank',
    unit: 'seconds',
    category: 'core',
    defaultTarget: 30,
    createdAt: '2026-11-03T08:00:00.000Z',
  });

  function doneWith(suggested: Exercise): Reminder {
    return reminder({
      scheduledFor: '2026-11-18T15:00:00.000Z',
      fireTime: '2026-11-18T15:00:00.000Z',
      firedAt: '2026-11-18T15:00:00.000Z',
      status: 'done',
      resolvedAt: '2026-11-18T15:05:00.000Z',
      suggestion: {
        exerciseId: suggested.id,
        amount: suggested.defaultTarget,
        reason: `${suggested.name}: starting amount → try ${String(suggested.defaultTarget)}.`,
      },
    });
  }

  // The latest stored suggestion names `lastSuggested`; the rotation goes on
  // with the candidate after it.
  async function afterSuggesting(lastSuggested: Exercise): Promise<TestApp> {
    return open({
      data: dataFile({
        exercises: [pushUps, squats, plankExercise],
        reminders: [doneWith(lastSuggested)],
      }),
    });
  }

  test.each([
    ['disabling', { disabled: true }],
    ['archiving', { active: false }],
  ])(
    '%s the next exercise moves the suggestion to the one after it',
    async (_case, body) => {
      const app = await afterSuggesting(pushUps);
      expect((await app.state()).suggestion?.exerciseId).toBe(squats.id);

      await patched(app, squats.id, body);

      expect((await app.state()).suggestion).toEqual({
        exerciseId: plankExercise.id,
        amount: 30,
        reason: 'Plank: starting amount → try 30.',
      });
    },
  );

  test.each([
    ['disabling', { disabled: true }],
    ['archiving', { active: false }],
  ])(
    '%s the last suggested exercise starts the rotation at the first candidate',
    async (_case, body) => {
      const app = await afterSuggesting(squats);
      expect((await app.state()).suggestion?.exerciseId).toBe(plankExercise.id);

      await patched(app, squats.id, body);

      expect((await app.state()).suggestion?.exerciseId).toBe(pushUps.id);
    },
  );

  test('enabling a disabled exercise makes it a candidate again', async () => {
    const app = await afterSuggesting(pushUps);
    await patched(app, squats.id, { disabled: true });

    await patched(app, squats.id, { disabled: false });

    expect((await app.state()).suggestion?.exerciseId).toBe(squats.id);
  });

  test('a disabled exercise can still be logged (A2)', async () => {
    const app = await afterSuggesting(pushUps);
    await patched(app, squats.id, { disabled: true });

    const response = await app.send('/api/entries', {
      method: 'POST',
      body: { entries: [{ exerciseId: squats.id, amount: 20 }] },
    });

    expect(response.status).toBe(201);
  });

  test('an exercise archived through PATCH can no longer be logged (A2)', async () => {
    const app = await afterSuggesting(pushUps);
    await patched(app, squats.id, { active: false });

    await expectError(
      await app.send('/api/entries', {
        method: 'POST',
        body: { entries: [{ exerciseId: squats.id, amount: 20 }] },
      }),
      409,
      'exercise_archived',
    );
  });

  test.each([
    ['disabling', { disabled: true }],
    ['archiving', { active: false }],
  ])(
    '%s the exercise of the open reminder leaves its stored suggestion unchanged',
    async (_case, body) => {
      const app = await open({
        data: dataFile({ exercises: [pushUps, squats] }),
      });
      const fired = await withPending(app);
      expect(fired.suggestion?.exerciseId).toBe(pushUps.id);

      await patched(app, pushUps.id, body);

      expect((await app.state()).openReminder).toEqual(fired);
      expect(
        (await app.stored()).reminders.find(({ id }) => id === fired.id)
          ?.suggestion,
      ).toEqual(fired.suggestion);
    },
  );
});
