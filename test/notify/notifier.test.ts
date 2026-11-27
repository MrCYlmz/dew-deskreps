import { describe, expect, test } from 'vitest';

import type { ReminderNotice } from '../../src/domain/ports.js';
import { createNotifier } from '../../src/notify/notifier.js';
import {
  FakePrograms,
  onlyOne,
  splitAtDashes,
  type StartedProgram,
} from '../helpers/fake-programs.js';
import { settle } from '../helpers/sse.js';
import { RecordingLogger } from '../helpers/recording-logger.js';

// GH-4 ACs 2, 4, 6, 9, 13 and 17: the notify-send adapter. The texts are the
// approved UI draft's (tasks/GH-4/ui-draft.md §1, §2); SPEC §5, SR-8, SR-9.

const NOTIFY_SEND = '/opt/test-bin/notify-send';
const CHILD_TIMEOUT_MS = 5_000;

const SUMMARY = 'Time to move';
const LINE_2 = 'Click to log something else.';

function setUp(
  options: { notifySend?: string | undefined; port?: number } = {},
) {
  const programs = new FakePrograms(() => undefined);
  const logger = new RecordingLogger();
  const notifier = createNotifier({
    notifySend: 'notifySend' in options ? options.notifySend : NOTIFY_SEND,
    run: programs.run,
    logger,
    port: options.port ?? 4777,
  });
  return { programs, logger, notifier };
}

const pushUps: ReminderNotice = {
  suggestion: { exerciseName: 'Push-ups', amount: 15, unit: 'reps' },
  snoozeMinutes: 10,
};

function shown(notice: ReminderNotice): StartedProgram {
  const { programs, notifier } = setUp();
  notifier.showReminder(notice);
  return onlyOne(programs.started);
}

function bodyOf(program: StartedProgram): string | undefined {
  return splitAtDashes(program.args).positional[1];
}

function actionsOf(program: StartedProgram): string[] {
  return splitAtDashes(program.args).options.filter((option) =>
    option.startsWith('--action='),
  );
}

function errorLines(logger: RecordingLogger): string[] {
  return [...logger.messages('warn'), ...logger.messages('error')];
}

describe('the reminder notification (AC 6, FR-7, FR-13)', () => {
  test('runs notify-send by its absolute path with the app name, critical urgency, --wait and --print-id', () => {
    const program = shown(pushUps);

    expect(program.file).toBe(NOTIFY_SEND);
    const { options } = splitAtDashes(program.args);
    expect(
      options.filter((option) => !option.startsWith('--action=')).sort(),
    ).toEqual(
      [
        '--app-name=DeskReps',
        '--print-id',
        '--urgency=critical',
        '--wait',
      ].sort(),
    );
  });

  test('offers the body click, Done, Snooze and Skip, in that order', () => {
    expect(actionsOf(shown(pushUps))).toEqual([
      '--action=default=Log other…',
      '--action=done=Done',
      '--action=snooze=Snooze 10 min',
      '--action=skip=Skip',
    ]);
  });

  test('without a usable suggestion the done action is left out', () => {
    expect(
      actionsOf(shown({ suggestion: undefined, snoozeMinutes: 10 })),
    ).toEqual([
      '--action=default=Log other…',
      '--action=snooze=Snooze 10 min',
      '--action=skip=Skip',
    ]);
  });

  test('the summary and body are the only arguments after -- (SR-8)', () => {
    expect(splitAtDashes(shown(pushUps).args).positional).toEqual([
      SUMMARY,
      `Push-ups: 15 reps?\n${LINE_2}`,
    ]);
  });

  test('an exercise name that looks like an option stays data after -- (SR-8)', () => {
    const program = shown({
      suggestion: { exerciseName: '--help', amount: 5, unit: 'reps' },
      snoozeMinutes: 10,
    });

    expect(splitAtDashes(program.args).options).not.toContain('--help');
    expect(bodyOf(program)).toBe(`--help: 5 reps?\n${LINE_2}`);
  });

  test('runs with NOTIFY_IGNORE_PORTAL=1 and no timeout: it lives as long as its notification', () => {
    const { options } = shown(pushUps);

    expect(options.env).toEqual({ NOTIFY_IGNORE_PORTAL: '1' });
    expect(options.timeoutMs).toBeUndefined();
  });
});

describe('the reminder texts (AC 2, UI draft §1.1)', () => {
  test.each([
    ['reps', 'Push-ups', 15, 'reps', 'Push-ups: 15 reps?'],
    ['seconds', 'Plank', 45, 'seconds', 'Plank: 45 seconds?'],
    ['one rep', 'Pull-ups', 1, 'reps', 'Pull-ups: 1 rep?'],
    ['one second', 'Hang', 1, 'seconds', 'Hang: 1 second?'],
    [
      'no thousands separator',
      'Wall sit',
      10_000,
      'seconds',
      'Wall sit: 10000 seconds?',
    ],
    ['the name as stored', 'TRX rows', 12, 'reps', 'TRX rows: 12 reps?'],
  ] as const)('body for %s', (_case, exerciseName, amount, unit, line1) => {
    const program = shown({
      suggestion: { exerciseName, amount, unit },
      snoozeMinutes: 10,
    });

    expect(bodyOf(program)).toBe(`${line1}\n${LINE_2}`);
  });

  test('body without a usable suggestion', () => {
    expect(bodyOf(shown({ suggestion: undefined, snoozeMinutes: 10 }))).toBe(
      'No exercise to suggest.\nClick to log one.',
    );
  });

  test('the summary is fixed text, whatever the suggestion', () => {
    const program = shown({
      suggestion: { exerciseName: 'Rows <b>', amount: 3, unit: 'reps' },
      snoozeMinutes: 10,
    });

    expect(splitAtDashes(program.args).positional[0]).toBe(SUMMARY);
  });

  test.each([1, 25, 120])(
    'the Snooze label uses the snoozeMinutes given: %i',
    (snoozeMinutes) => {
      expect(actionsOf(shown({ ...pushUps, snoozeMinutes }))).toContain(
        `--action=snooze=Snooze ${String(snoozeMinutes)} min`,
      );
    },
  );

  test('the body escapes &, < and > (SR-9)', () => {
    const program = shown({
      suggestion: {
        exerciseName: 'Rows <band> & bar',
        amount: 12,
        unit: 'reps',
      },
      snoozeMinutes: 10,
    });

    expect(bodyOf(program)).toBe(
      `Rows &lt;band&gt; &amp; bar: 12 reps?\n${LINE_2}`,
    );
  });

  test('an entity already in the name is escaped too: & goes first', () => {
    const program = shown({
      suggestion: { exerciseName: 'A &lt; B', amount: 2, unit: 'reps' },
      snoozeMinutes: 10,
    });

    expect(bodyOf(program)).toBe(`A &amp;lt; B: 2 reps?\n${LINE_2}`);
  });

  test('a 60-character name is shown whole', () => {
    const name = 'N'.repeat(60);

    const program = shown({
      suggestion: { exerciseName: name, amount: 10_000, unit: 'seconds' },
      snoozeMinutes: 120,
    });

    expect(bodyOf(program)).toBe(`${name}: 10000 seconds?\n${LINE_2}`);
  });
});

describe('the outcome of a reminder notification (AC 6, AC 13)', () => {
  test.each(['default', 'done', 'snooze', 'skip'] as const)(
    'the %s action notify-send prints is the outcome',
    async (action) => {
      const { programs, notifier } = setUp();
      const notification = notifier.showReminder(pushUps);

      onlyOne(programs.started).choose(action);

      expect(await notification.outcome).toBe(action);
    },
  );

  test('dismissed without an action, the outcome is none', async () => {
    const { programs, notifier } = setUp();
    const notification = notifier.showReminder(pushUps);

    onlyOne(programs.started).dismiss();

    expect(await notification.outcome).toBeUndefined();
  });

  test('a line that names no action is no outcome', async () => {
    const { programs, notifier } = setUp();
    const notification = notifier.showReminder(pushUps);

    onlyOne(programs.started).choose('reboot');

    expect(await notification.outcome).toBeUndefined();
  });

  test('close sends SIGINT to its notify-send, which closes the notification (SPEC §5)', async () => {
    const { programs, notifier } = setUp();
    const notification = notifier.showReminder(pushUps);

    notification.close();

    const program = onlyOne(programs.started);
    expect(program.signals).toEqual(['SIGINT']);
    expect(await notification.outcome).toBeUndefined();
  });
});

describe('notify-send failing at fire time (AC 9)', () => {
  test('a non-zero exit is no outcome and is logged with its exit code', async () => {
    const { programs, notifier, logger } = setUp();
    const notification = notifier.showReminder(pushUps);

    onlyOne(programs.started).end({ kind: 'exited', code: 42, stdout: '' });

    expect(await notification.outcome).toBeUndefined();
    expect(
      errorLines(logger).some(
        (line) => line.includes('notify-send') && line.includes('42'),
      ),
    ).toBe(true);
  });

  test('a program that could not start is no outcome and is logged', async () => {
    const { programs, notifier, logger } = setUp();
    const notification = notifier.showReminder(pushUps);

    onlyOne(programs.started).end({ kind: 'failed', message: 'spawn EACCES' });

    expect(await notification.outcome).toBeUndefined();
    expect(
      errorLines(logger).some((line) => line.includes('notify-send')),
    ).toBe(true);
  });

  test('a notification that ends normally logs no failure', async () => {
    const { programs, notifier, logger } = setUp();
    const notification = notifier.showReminder(pushUps);

    onlyOne(programs.started).choose('skip');
    await notification.outcome;
    await settle();

    expect(errorLines(logger)).toEqual([]);
  });
});

describe('the no-tab hint (AC 12, AC 17, UI draft §1.2)', () => {
  test('is a plain notification at normal urgency with the hint texts and the bound port', () => {
    const { programs, notifier } = setUp({ port: 5123 });

    notifier.showNoTabHint();

    const program = onlyOne(programs.started);
    expect(program.file).toBe(NOTIFY_SEND);
    const { options, positional } = splitAtDashes(program.args);
    expect(options.sort()).toEqual(
      ['--app-name=DeskReps', '--urgency=normal'].sort(),
    );
    expect(positional).toEqual([
      'No DeskReps tab open',
      'Open http://127.0.0.1:5123 in a pinned tab to log from notifications.',
    ]);
  });

  test('is killed after the short-lived timeout and runs with NOTIFY_IGNORE_PORTAL=1', () => {
    const { programs, notifier } = setUp();

    notifier.showNoTabHint();

    expect(onlyOne(programs.started).options).toEqual({
      timeoutMs: CHILD_TIMEOUT_MS,
      env: { NOTIFY_IGNORE_PORTAL: '1' },
    });
  });
});

describe('without a usable notify-send (AC 5)', () => {
  test('no notification is attempted and the outcome is none', async () => {
    const { programs, notifier } = setUp({ notifySend: undefined });

    const notification = notifier.showReminder(pushUps);
    notifier.showNoTabHint();

    expect(programs.started).toEqual([]);
    expect(await notification.outcome).toBeUndefined();
  });
});
