import { afterEach, describe, expect, test } from 'vitest';

import { StateResponseSchema } from '../../src/api/contract.js';
import type { Exercise, Reminder } from '../../src/domain/types.js';
import {
  instant,
  minutesAfter,
  openTestApp,
  sessionStart,
  testConfig,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';
import { dataFile, exercise, reminder } from '../helpers/data-file.js';

// ACs 2, 17 and 20: GET /api/state in its §7 shape, and the placeholder
// suggestion of SPEC §4.4 (A56).

const pushUps = exercise({
  name: 'Push-ups',
  defaultTarget: 15,
  createdAt: '2026-11-01T08:00:00.000Z',
});
const pullUps = exercise({
  name: 'Pull-ups',
  category: 'pull',
  defaultTarget: 5,
  createdAt: '2026-11-02T08:00:00.000Z',
});
const plank = exercise({
  name: 'Plank',
  unit: 'seconds',
  category: 'core',
  defaultTarget: 45,
  createdAt: '2026-11-03T08:00:00.000Z',
});

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({ exercises: [pushUps, pullUps, plank] }),
    ...options,
  });
  return harness;
}

function suggested(exerciseId: string, scheduledFor: string): Reminder {
  return reminder({
    scheduledFor,
    fireTime: scheduledFor,
    status: 'done',
    resolvedAt: scheduledFor,
    suggestion: { exerciseId, amount: 7, reason: 'Earlier suggestion.' },
  });
}

describe('GET /api/state (AC 2, AC 17)', () => {
  test('answers 200 in the contract shape', async () => {
    const app = await open();

    const response = await app.send('/api/state');

    expect(response.status).toBe(200);
    expect(StateResponseSchema.safeParse(await response.json()).success).toBe(
      true,
    );
  });

  test('at the start of a session', async () => {
    const app = await open();

    const state = await app.state();

    expect(instant(state.session.startedAt)).toBe(sessionStart.getTime());
    expect(state.openReminder).toBeNull();
    expect(instant(state.nextDueAt ?? undefined)).toBe(
      minutesAfter(sessionStart, 60).getTime(),
    );
    expect(state.pause).toBeNull();
    expect(state.meeting).toEqual({
      inMeeting: false,
      since: null,
      source: null,
    });
    expect(state.warnings).toEqual([]);
  });

  test('the session start stays while time passes', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 45));

    const state = await app.state();

    expect(instant(state.session.startedAt)).toBe(sessionStart.getTime());
  });

  test('nextDueAt follows the configured interval', async () => {
    const app = await open({ config: { ...testConfig, intervalMinutes: 90 } });

    const state = await app.state();

    expect(instant(state.nextDueAt ?? undefined)).toBe(
      minutesAfter(sessionStart, 90).getTime(),
    );
  });

  test('shows the open reminder once one fires', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 60));
    await app.reminders.tick();

    const state = await app.state();

    expect(state.openReminder?.status).toBe('pending');
    expect(state.openReminder).toEqual((await app.stored()).reminders[0]);
  });

  test('carries the suggestion for a manual log', async () => {
    const app = await open();

    expect((await app.state()).suggestion).toEqual({
      exerciseId: pushUps.id,
      amount: 15,
      reason: 'Push-ups: starting amount → try 15.',
    });
  });

  test('the suggestion is null with no candidate', async () => {
    const app = await open({
      data: dataFile({
        exercises: [
          { ...pushUps, disabled: true },
          { ...pullUps, active: false },
        ],
      }),
    });

    expect((await app.state()).suggestion).toBeNull();
  });

  test('the suggestion is null with no exercises at all', async () => {
    const app = await open({ data: dataFile() });

    expect((await app.state()).suggestion).toBeNull();
  });
});

describe('placeholder suggestion (AC 20, A56)', () => {
  async function suggestionFor(
    exercises: Exercise[],
    reminders: Reminder[] = [],
  ) {
    const app = await open({ data: dataFile({ exercises, reminders }) });
    return (await app.state()).suggestion;
  }

  test('with no suggestion yet, the first candidate by createdAt', async () => {
    // Listed out of order, so the order comes from createdAt.
    const suggestion = await suggestionFor([plank, pullUps, pushUps]);

    expect(suggestion?.exerciseId).toBe(pushUps.id);
  });

  test('candidates with the same createdAt are ordered by name', async () => {
    const squats = exercise({
      name: 'Squats',
      category: 'legs',
      createdAt: '2026-10-01T08:00:00.000Z',
    });
    const dips = exercise({
      name: 'Dips',
      createdAt: '2026-10-01T08:00:00.000Z',
    });

    const suggestion = await suggestionFor([squats, dips, pushUps]);

    expect(suggestion?.exerciseId).toBe(dips.id);
  });

  test('the candidate after the exercise of the latest suggestion', async () => {
    const suggestion = await suggestionFor(
      [pushUps, pullUps, plank],
      [suggested(pushUps.id, '2026-11-18T10:00:00.000Z')],
    );

    expect(suggestion?.exerciseId).toBe(pullUps.id);
  });

  test('wraps round after the last candidate', async () => {
    const suggestion = await suggestionFor(
      [pushUps, pullUps, plank],
      [suggested(plank.id, '2026-11-18T10:00:00.000Z')],
    );

    expect(suggestion?.exerciseId).toBe(pushUps.id);
  });

  test('the latest suggestion is the one of the greatest scheduledFor, not the last stored', async () => {
    const suggestion = await suggestionFor(
      [pushUps, pullUps, plank],
      [
        suggested(pullUps.id, '2026-11-18T12:00:00.000Z'),
        suggested(pushUps.id, '2026-11-18T10:00:00.000Z'),
      ],
    );

    expect(suggestion?.exerciseId).toBe(plank.id);
  });

  test('when the latest reminder has no suggestion, continues from the latest one that has', async () => {
    const unsuggested = reminder({
      scheduledFor: '2026-11-18T12:00:00.000Z',
      fireTime: '2026-11-18T12:00:00.000Z',
      status: 'done',
      resolvedAt: '2026-11-18T12:05:00.000Z',
    });

    const suggestion = await suggestionFor(
      [pushUps, pullUps, plank],
      [
        suggested(pullUps.id, '2026-11-18T11:00:00.000Z'),
        unsuggested,
        suggested(pushUps.id, '2026-11-18T10:00:00.000Z'),
      ],
    );

    expect(suggestion?.exerciseId).toBe(plank.id);
  });

  test('with only reminders that have no suggestion, the first candidate', async () => {
    const unsuggested = reminder({
      scheduledFor: '2026-11-18T12:00:00.000Z',
      fireTime: '2026-11-18T12:00:00.000Z',
      status: 'skipped',
      resolvedAt: '2026-11-18T12:05:00.000Z',
    });

    const suggestion = await suggestionFor(
      [pullUps, pushUps, plank],
      [unsuggested],
    );

    expect(suggestion?.exerciseId).toBe(pushUps.id);
  });

  test('skips exercises that are not candidates', async () => {
    const suggestion = await suggestionFor(
      [pushUps, { ...pullUps, disabled: true }, plank],
      [suggested(pushUps.id, '2026-11-18T10:00:00.000Z')],
    );

    expect(suggestion?.exerciseId).toBe(plank.id);
  });

  test.each([
    ['disabled', { disabled: true }],
    ['archived', { active: false }],
  ])(
    'the first candidate when the latest suggested exercise is %s',
    async (_name, change) => {
      const suggestion = await suggestionFor(
        [pushUps, { ...pullUps, ...change }, plank],
        [suggested(pullUps.id, '2026-11-18T10:00:00.000Z')],
      );

      expect(suggestion?.exerciseId).toBe(pushUps.id);
    },
  );

  test('the first candidate when the latest suggested exercise was deleted', async () => {
    const suggestion = await suggestionFor(
      [pushUps, plank],
      [suggested(pullUps.id, '2026-11-18T10:00:00.000Z')],
    );

    expect(suggestion?.exerciseId).toBe(pushUps.id);
  });

  test('a single candidate is suggested again after itself', async () => {
    const suggestion = await suggestionFor(
      [pushUps],
      [suggested(pushUps.id, '2026-11-18T10:00:00.000Z')],
    );

    expect(suggestion?.exerciseId).toBe(pushUps.id);
  });

  test('amount is the defaultTarget and reason the no-history text, seconds too', async () => {
    const suggestion = await suggestionFor(
      [pushUps, pullUps, plank],
      [suggested(pullUps.id, '2026-11-18T10:00:00.000Z')],
    );

    expect(suggestion).toEqual({
      exerciseId: plank.id,
      amount: 45,
      reason: 'Plank: starting amount → try 45.',
    });
  });

  test('after a reminder fires with a suggestion, the state suggests the next candidate', async () => {
    const app = await open();
    app.clock.set(minutesAfter(sessionStart, 60));
    await app.reminders.tick();

    const state = await app.state();

    expect(state.openReminder?.suggestion?.exerciseId).toBe(pushUps.id);
    expect(state.suggestion?.exerciseId).toBe(pullUps.id);
  });

  test('a reminder created with no candidate has no suggestion', async () => {
    const app = await open({
      data: dataFile({ exercises: [{ ...pushUps, disabled: true }] }),
    });
    app.clock.set(minutesAfter(sessionStart, 60));
    await app.reminders.tick();

    const [created] = (await app.stored()).reminders;
    expect(created).toBeDefined();
    expect(created?.suggestion).toBeUndefined();
  });
});
