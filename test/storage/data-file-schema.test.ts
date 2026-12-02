import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { LoadRefusedError } from '../../src/storage/errors.js';
import { openJsonStore } from '../../src/storage/json-store.js';
import {
  dataFile,
  entry,
  exercise,
  makeTempDir,
  reminder,
  removeTempDir,
  writeDataFile,
} from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';

// SPEC §3.1 data model, §3.3 limits and the text rule (A32), checked where the
// schema applies: loading data.json (§3.5).

let tempDir: string;
let dataDir: string;
const clock = new FakeClock(new Date('2026-11-20T09:15:30.000Z'));

beforeEach(async () => {
  tempDir = await makeTempDir();
  dataDir = join(tempDir, 'deskreps');
  await mkdir(dataDir, { mode: 0o700 });
});

afterEach(async () => {
  await removeTempDir(tempDir);
});

async function expectLoads(file: unknown): Promise<void> {
  await writeDataFile(dataDir, file);

  await expect(openJsonStore({ dataDir, clock })).resolves.toBeDefined();
}

// Refused as invalid: the refusal names the first failing field by its
// dot-joined path, and data.json is left untouched (GH-51 AC 6).
async function expectRefused(file: unknown, path: string): Promise<void> {
  await writeDataFile(dataDir, file);
  const before = await readFile(join(dataDir, 'data.json'), 'utf8');

  const error = await openJsonStore({ dataDir, clock }).then(
    () => undefined,
    (reason: unknown) => reason,
  );

  expect(error).toBeInstanceOf(LoadRefusedError);
  expect(error instanceof Error ? error.message : '').toContain(path);
  expect(await readdir(dataDir)).toEqual(['data.json']);
  expect(await readFile(join(dataDir, 'data.json'), 'utf8')).toBe(before);
}

function without(value: object, key: string): unknown {
  return Object.fromEntries(
    Object.entries(value).filter(([field]) => field !== key),
  );
}

function fileWithExercise(fields: Record<string, unknown>): unknown {
  return { ...dataFile(), exercises: [{ ...exercise(), ...fields }] };
}

const pushUps = exercise();

function fileWithEntry(fields: Record<string, unknown>): unknown {
  return {
    ...dataFile({ exercises: [pushUps] }),
    entries: [{ ...entry(pushUps.id), ...fields }],
  };
}

function fileWithReminder(fields: Record<string, unknown>): unknown {
  return { ...dataFile(), reminders: [{ ...reminder(), ...fields }] };
}

const suggestion = { exerciseId: pushUps.id, amount: 15, reason: 'rotation' };

const controlCharacters = [
  ['U+0000', '\u0000'],
  ['a tab', '\t'],
  ['a newline', '\n'],
  ['U+001F', '\u001f'],
  ['U+007F', '\u007f'],
  ['U+0080', '\u0080'],
  ['U+009F', '\u009f'],
];

describe('every field of SPEC §3.1', () => {
  test('a file using every optional field loads', async () => {
    const reminderId = '5f0c6a8e-2b1d-4c3e-9f4a-0b1c2d3e4f50';
    await expectLoads(
      dataFile({
        exercises: [{ ...pushUps, maxTarget: 30, dailyGoal: 100 }],
        entries: [
          entry(pushUps.id, { sets: 2, reminderId, note: 'felt good' }),
        ],
        reminders: [
          reminder({
            id: reminderId,
            firedAt: '2026-11-19T09:00:00.000Z',
            status: 'skipped',
            deferredBecause: 'meeting',
            snoozedUntil: '2026-11-19T09:10:00.000Z',
            snoozeCount: 1,
            nagCount: 2,
            missedAt: '2026-11-19T09:20:00.000Z',
            skipReason: 'tired',
            resolvedAt: '2026-11-19T09:30:00.000Z',
            suggestion,
          }),
        ],
      }),
    );
  });

  test.each([
    'id',
    'name',
    'unit',
    'category',
    'defaultTarget',
    'favorite',
    'disabled',
    'active',
    'createdAt',
  ] as const)('an exercise without %s is refused', async (field) => {
    await expectRefused(
      { ...dataFile(), exercises: [without(exercise(), field)] },
      `exercises.0.${field}`,
    );
  });

  test.each(['id', 'exerciseId', 'amount', 'at'] as const)(
    'an entry without %s is refused',
    async (field) => {
      await expectRefused(
        {
          ...dataFile({ exercises: [pushUps] }),
          entries: [without(entry(pushUps.id), field)],
        },
        `entries.0.${field}`,
      );
    },
  );

  test.each([
    'id',
    'scheduledFor',
    'fireTime',
    'status',
    'snoozeCount',
    'nagCount',
  ] as const)('a reminder without %s is refused', async (field) => {
    await expectRefused(
      { ...dataFile(), reminders: [without(reminder(), field)] },
      `reminders.0.${field}`,
    );
  });

  test.each(['exerciseId', 'amount', 'reason'] as const)(
    'a suggestion without %s is refused',
    async (field) => {
      await expectRefused(
        fileWithReminder({ suggestion: without(suggestion, field) }),
        `reminders.0.suggestion.${field}`,
      );
    },
  );

  test('schemaVersion must be the number 1, not the string', async () => {
    await expectRefused({ ...dataFile(), schemaVersion: '1' }, 'schemaVersion');
  });

  test.each(['exercises', 'entries', 'reminders'] as const)(
    'a file without %s is refused',
    async (field) => {
      await expectRefused(without(dataFile(), field), field);
    },
  );

  test.each([
    ['unit', 'kg'],
    ['category', 'arms'],
  ])('an exercise %s outside the enum is refused', async (field, value) => {
    await expectRefused(
      fileWithExercise({ [field]: value }),
      `exercises.0.${field}`,
    );
  });

  test.each(['seconds', 'reps'])('unit %s is accepted', async (unit) => {
    await expectLoads(fileWithExercise({ unit }));
  });

  test.each(['push', 'pull', 'legs', 'core', 'mobility'])(
    'category %s is accepted',
    async (category) => {
      await expectLoads(fileWithExercise({ category }));
    },
  );

  test.each(['pending', 'snoozed', 'deferred', 'done', 'skipped', 'missed'])(
    'reminder status %s is accepted',
    async (status) => {
      await expectLoads(fileWithReminder({ status }));
    },
  );

  test('an unknown reminder status is refused', async () => {
    await expectRefused(
      fileWithReminder({ status: 'expired' }),
      'reminders.0.status',
    );
  });

  test("deferredBecause 'paused', dropped in v0.3, is refused", async () => {
    await expectRefused(
      fileWithReminder({ deferredBecause: 'paused' }),
      'reminders.0.deferredBecause',
    );
  });

  test.each(['favorite', 'disabled', 'active'])(
    'exercise %s must be a boolean',
    async (field) => {
      await expectRefused(
        fileWithExercise({ [field]: 'yes' }),
        `exercises.0.${field}`,
      );
    },
  );
});

describe('ids (SR-11)', () => {
  test.each([
    ['not a UUID', 'push-ups'],
    ['without the RFC variant bits', '12345678-1234-4234-c234-123456789abc'],
  ])('an exercise id %s is refused', async (_name, id) => {
    await expectRefused(fileWithExercise({ id }), 'exercises.0.id');
  });

  test.each([
    ['entries.0.id', fileWithEntry({ id: 'entry-1' })],
    ['entries.0.reminderId', fileWithEntry({ reminderId: 'reminder-1' })],
    ['reminders.0.id', fileWithReminder({ id: 'reminder-1' })],
    [
      'reminders.0.suggestion.exerciseId',
      fileWithReminder({
        suggestion: { ...suggestion, exerciseId: 'push-ups' },
      }),
    ],
  ])('a malformed id at %s is refused', async (path, file) => {
    await expectRefused(file, path);
  });

  test('a duplicate exercise id is refused at the second exercise', async () => {
    const first = exercise({ name: 'Push-ups' });
    await expectRefused(
      dataFile({
        exercises: [first, exercise({ id: first.id, name: 'Dips' })],
      }),
      'exercises.1.id',
    );
  });

  test('a duplicate entry id is refused at the second entry', async () => {
    const first = entry(pushUps.id);
    await expectRefused(
      dataFile({
        exercises: [pushUps],
        entries: [first, entry(pushUps.id, { id: first.id })],
      }),
      'entries.1.id',
    );
  });

  test('a duplicate reminder id is refused at the second reminder', async () => {
    const first = reminder();
    await expectRefused(
      dataFile({ reminders: [first, reminder({ id: first.id })] }),
      'reminders.1.id',
    );
  });

  test('an entry for an exercise that does not exist is refused', async () => {
    await expectRefused(
      dataFile({ exercises: [pushUps], entries: [entry(exercise().id)] }),
      'entries.0.exerciseId',
    );
  });

  test('an entry for a reminder that does not exist is refused', async () => {
    await expectRefused(
      dataFile({
        exercises: [pushUps],
        entries: [entry(pushUps.id, { reminderId: reminder().id })],
      }),
      'entries.0.reminderId',
    );
  });

  test('an entry for an archived exercise loads', async () => {
    const archived = exercise({ active: false });
    await expectLoads(
      dataFile({ exercises: [archived], entries: [entry(archived.id)] }),
    );
  });

  test('a suggestion for an exercise that no longer exists loads (FR-15)', async () => {
    await expectLoads(
      dataFile({
        reminders: [
          reminder({
            suggestion: { ...suggestion, exerciseId: exercise().id },
          }),
        ],
      }),
    );
  });
});

describe('number limits (SPEC §3.3)', () => {
  const ranges: [string, (value: number) => unknown, string, number, number][] =
    [
      [
        'defaultTarget',
        (value) => fileWithExercise({ defaultTarget: value, maxTarget: 1000 }),
        'exercises.0.defaultTarget',
        1,
        1000,
      ],
      [
        'maxTarget',
        (value) => fileWithExercise({ defaultTarget: 1, maxTarget: value }),
        'exercises.0.maxTarget',
        1,
        1000,
      ],
      [
        'dailyGoal',
        (value) => fileWithExercise({ dailyGoal: value }),
        'exercises.0.dailyGoal',
        1,
        10_000,
      ],
      [
        'entry amount',
        (value) => fileWithEntry({ amount: value }),
        'entries.0.amount',
        1,
        10_000,
      ],
      [
        'entry sets',
        (value) => fileWithEntry({ sets: value }),
        'entries.0.sets',
        1,
        100,
      ],
      [
        'snoozeCount',
        (value) => fileWithReminder({ snoozeCount: value }),
        'reminders.0.snoozeCount',
        0,
        10_000,
      ],
      [
        'nagCount',
        (value) => fileWithReminder({ nagCount: value }),
        'reminders.0.nagCount',
        0,
        10,
      ],
      [
        'suggestion amount',
        (value) =>
          fileWithReminder({ suggestion: { ...suggestion, amount: value } }),
        'reminders.0.suggestion.amount',
        1,
        10_000,
      ],
    ];

  describe.each(ranges)('%s', (_name, fileWith, path, min, max) => {
    test(`accepts ${String(min)}`, async () => {
      await expectLoads(fileWith(min));
    });

    test(`accepts ${String(max)}`, async () => {
      await expectLoads(fileWith(max));
    });

    test(`refuses ${String(min - 1)}`, async () => {
      await expectRefused(fileWith(min - 1), path);
    });

    test(`refuses ${String(max + 1)}`, async () => {
      await expectRefused(fileWith(max + 1), path);
    });

    test('refuses a fraction', async () => {
      await expectRefused(fileWith(min + 0.5), path);
    });
  });

  test('maxTarget below defaultTarget is refused', async () => {
    await expectRefused(
      fileWithExercise({ defaultTarget: 10, maxTarget: 9 }),
      'exercises.0.maxTarget',
    );
  });

  test('maxTarget equal to defaultTarget is accepted', async () => {
    await expectLoads(fileWithExercise({ defaultTarget: 10, maxTarget: 10 }));
  });
});

describe('text limits (SPEC §3.3, A32)', () => {
  const lengths: [
    string,
    (value: string) => unknown,
    string,
    number,
    number,
  ][] = [
    [
      'exercise name',
      (value) => fileWithExercise({ name: value }),
      'exercises.0.name',
      1,
      60,
    ],
    [
      'entry note',
      (value) => fileWithEntry({ note: value }),
      'entries.0.note',
      0,
      500,
    ],
    [
      'skipReason',
      (value) => fileWithReminder({ skipReason: value }),
      'reminders.0.skipReason',
      1,
      100,
    ],
    [
      'suggestion reason',
      (value) =>
        fileWithReminder({ suggestion: { ...suggestion, reason: value } }),
      'reminders.0.suggestion.reason',
      1,
      200,
    ],
  ];

  describe.each(lengths)('%s', (_name, fileWith, path, min, max) => {
    test(`accepts ${String(max)} characters`, async () => {
      await expectLoads(fileWith('x'.repeat(max)));
    });

    test(`refuses ${String(max + 1)} characters`, async () => {
      await expectRefused(fileWith('x'.repeat(max + 1)), path);
    });

    if (min > 0) {
      test('refuses an empty string', async () => {
        await expectRefused(fileWith(''), path);
      });
    } else {
      test('accepts an empty string', async () => {
        await expectLoads(fileWith(''));
      });
    }

    test.each(controlCharacters)('refuses %s', async (_char, character) => {
      await expectRefused(fileWith(`ab${character}cd`), path);
    });
  });

  // The API trims names on input, so a stored name is already trimmed (AC 1).
  test.each([
    ['leading spaces', '  Push-ups'],
    ['trailing spaces', 'Push-ups '],
    ['only spaces', '   '],
  ])('an exercise name with %s is refused', async (_name, name) => {
    await expectRefused(fileWithExercise({ name }), 'exercises.0.name');
  });

  test('an exercise name with spaces inside is accepted', async () => {
    await expectLoads(fileWithExercise({ name: 'Archer push ups' }));
  });

  test('text outside the control ranges, such as umlauts and arrows, is accepted', async () => {
    await expectLoads(fileWithEntry({ note: 'Übung → 6, 6, 7 – gut' }));
  });
});

describe('timestamps (SPEC §3.3, A33)', () => {
  const timestampFields: [string, (value: string) => unknown, string][] = [
    [
      'exercise createdAt',
      (value) => fileWithExercise({ createdAt: value }),
      'exercises.0.createdAt',
    ],
    ['entry at', (value) => fileWithEntry({ at: value }), 'entries.0.at'],
    [
      'reminder scheduledFor',
      (value) => fileWithReminder({ scheduledFor: value }),
      'reminders.0.scheduledFor',
    ],
    [
      'reminder fireTime',
      (value) => fileWithReminder({ fireTime: value }),
      'reminders.0.fireTime',
    ],
    [
      'reminder firedAt',
      (value) => fileWithReminder({ firedAt: value }),
      'reminders.0.firedAt',
    ],
    [
      'reminder snoozedUntil',
      (value) => fileWithReminder({ snoozedUntil: value }),
      'reminders.0.snoozedUntil',
    ],
    [
      'reminder missedAt',
      (value) => fileWithReminder({ missedAt: value }),
      'reminders.0.missedAt',
    ],
    [
      'reminder resolvedAt',
      (value) => fileWithReminder({ resolvedAt: value }),
      'reminders.0.resolvedAt',
    ],
  ];

  describe.each(timestampFields)('%s', (_name, fileWith, path) => {
    test('accepts 2000-01-01T00:00:00Z, the earliest allowed', async () => {
      await expectLoads(fileWith('2000-01-01T00:00:00.000Z'));
    });

    test('refuses a time before 2000-01-01', async () => {
      await expectRefused(fileWith('1999-12-31T23:59:59.999Z'), path);
    });

    test('refuses a time with an offset instead of Z', async () => {
      await expectRefused(fileWith('2026-11-19T10:00:00+01:00'), path);
    });

    test('refuses a time without a zone', async () => {
      await expectRefused(fileWith('2026-11-19T09:00:00'), path);
    });

    test('refuses a date without a time', async () => {
      await expectRefused(fileWith('2026-11-19'), path);
    });
  });

  test('timestamps after the clock time load: loading does not check the past', async () => {
    const pushUps2 = exercise({ createdAt: '2031-01-01T00:00:00.000Z' });
    await expectLoads(
      dataFile({
        exercises: [pushUps2],
        entries: [entry(pushUps2.id, { at: '2031-01-02T00:00:00.000Z' })],
        reminders: [
          reminder({
            scheduledFor: '2031-01-02T00:00:00.000Z',
            fireTime: '2031-01-02T00:00:00.000Z',
          }),
        ],
      }),
    );
  });
});

describe('count limits on load (SPEC §3.3)', () => {
  test('501 exercises are refused', async () => {
    await expectRefused(
      dataFile({
        exercises: Array.from({ length: 501 }, (_, index) =>
          exercise({ name: `Exercise ${String(index)}` }),
        ),
      }),
      'exercises',
    );
  });

  test('50 001 entries are refused', async () => {
    await expectRefused(
      dataFile({
        exercises: [pushUps],
        entries: Array.from({ length: 50_001 }, () => entry(pushUps.id)),
      }),
      'entries',
    );
  }, 60_000);

  test('50 001 reminders are refused', async () => {
    await expectRefused(
      dataFile({ reminders: Array.from({ length: 50_001 }, () => reminder()) }),
      'reminders',
    );
  }, 60_000);

  test('50 000 entries and 50 000 reminders load', async () => {
    await expectLoads(
      dataFile({
        exercises: [pushUps],
        entries: Array.from({ length: 50_000 }, () => entry(pushUps.id)),
        reminders: Array.from({ length: 50_000 }, () => reminder()),
      }),
    );
  }, 60_000);
});
