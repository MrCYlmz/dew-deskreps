import { afterEach, describe, expect, test } from 'vitest';

import { ExercisesResponseSchema } from '../../src/api/contract.js';
import {
  openTestApp,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import { dataFile, entry, exercise } from '../helpers/data-file.js';

// AC 18: GET /api/exercises (SPEC §7, FR-14, A28).

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp(options);
  return harness;
}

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

  async function listed(app: TestApp) {
    const response = await app.send('/api/exercises');
    expect(response.status).toBe(200);
    return ExercisesResponseSchema.parse(await response.json()).exercises;
  }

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
});
