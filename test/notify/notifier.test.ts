import { describe, expect, test } from 'vitest';

import type { ReminderNotice } from '../../src/domain/ports.js';
import { createNotifier } from '../../src/notify/notifier.js';
import type { ProgramExit } from '../../src/notify/programs.js';
import {
  FakePrograms,
  onlyOne,
  splitAtDashes,
  type StartedProgram,
} from '../helpers/fake-programs.js';
import { settle } from '../helpers/sse.js';
import { RecordingLogger } from '../helpers/recording-logger.js';

// GH-4 ACs 2, 4, 6, 9 and 13: the notify-send adapter. The texts are the
// approved UI draft's (tasks/GH-4/ui-draft.md §1, §2); SPEC §5, SR-8, SR-9.
// GH-49 ACs 2 and 4: opening the browser with xdg-open (FR-9, A59).

const NOTIFY_SEND = '/opt/test-bin/notify-send';
const XDG_OPEN = '/opt/test-bin/xdg-open';
const CHILD_TIMEOUT_MS = 5_000;

const SUMMARY = 'Time to move';
const LINE_2 = 'Click to log something else.';

function setUp(
  options: {
    notifySend?: string | undefined;
    xdgOpen?: string | undefined;
    port?: number;
  } = {},
) {
  const programs = new FakePrograms(() => undefined);
  const logger = new RecordingLogger();
  const notifier = createNotifier({
    notifySend: 'notifySend' in options ? options.notifySend : NOTIFY_SEND,
    xdgOpen: 'xdgOpen' in options ? options.xdgOpen : XDG_OPEN,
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

describe('opening the browser (GH-49 AC 2, SPEC §5, SR-8, SR-10, SR-11)', () => {
  test('runs xdg-open by its path with the one argument http://127.0.0.1:<port>, no --', () => {
    const { programs, notifier } = setUp({ port: 5123 });

    void notifier.openBrowser();

    const program = onlyOne(programs.started);
    expect(program.file).toBe(XDG_OPEN);
    expect(program.args).toEqual(['http://127.0.0.1:5123']);
  });

  test('xdg-open is killed after the 5 s timeout of a short-lived call (A18)', () => {
    const { programs, notifier } = setUp();

    void notifier.openBrowser();

    expect(onlyOne(programs.started).options.timeoutMs).toBe(CHILD_TIMEOUT_MS);
  });

  test('the URL is the same for every open: nothing but the port goes into it', () => {
    const { programs, notifier } = setUp({ port: 4777 });

    void notifier.openBrowser();
    void notifier.openBrowser();

    expect(programs.started.map(({ args }) => args)).toEqual([
      ['http://127.0.0.1:4777'],
      ['http://127.0.0.1:4777'],
    ]);
  });

  test('resolves true when xdg-open exits with 0, and logs no failure', async () => {
    const { programs, logger, notifier } = setUp();

    const opened = notifier.openBrowser();
    onlyOne(programs.started).end({ kind: 'exited', code: 0, stdout: '' });

    expect(await opened).toBe(true);
    expect(errorLines(logger)).toEqual([]);
  });

  test('does not resolve while xdg-open still runs', async () => {
    const { notifier } = setUp();
    let settled = false;

    void notifier.openBrowser().then(() => {
      settled = true;
    });
    await settle();

    expect(settled).toBe(false);
  });
});

describe('xdg-open failing (GH-49 AC 4, A59)', () => {
  test.each<[string, ProgramExit]>([
    ['a spawn error', { kind: 'failed', message: 'spawn EACCES' }],
    ['a non-zero exit', { kind: 'exited', code: 4, stdout: '' }],
    [
      'the timeout, which kills it',
      { kind: 'signalled', signal: 'SIGTERM', stdout: '' },
    ],
  ])('%s resolves false and is logged as one warning', async (_, exit) => {
    const { programs, logger, notifier } = setUp();

    const opened = notifier.openBrowser();
    onlyOne(programs.started).end(exit);

    expect(await opened).toBe(false);
    expect(logger.messages('warn')).toHaveLength(1);
    expect(logger.messages('error')).toEqual([]);
  });

  test('a failure shows no notification', async () => {
    const { programs, notifier } = setUp();

    const opened = notifier.openBrowser();
    onlyOne(programs.started).end({ kind: 'exited', code: 1, stdout: '' });
    await opened;
    await settle();

    expect(programs.named('notify-send')).toEqual([]);
  });

  test('with xdg-open missing nothing is started and it resolves false', async () => {
    const { programs, notifier } = setUp({ xdgOpen: undefined });

    expect(await notifier.openBrowser()).toBe(false);
    expect(programs.started).toEqual([]);
  });

  test('without a usable notify-send xdg-open still runs', () => {
    const { programs, notifier } = setUp({ notifySend: undefined });

    void notifier.openBrowser();

    expect(onlyOne(programs.started).file).toBe(XDG_OPEN);
  });
});

describe('without a usable notify-send (AC 5)', () => {
  test('no notification is attempted and the outcome is none', async () => {
    const { programs, notifier } = setUp({ notifySend: undefined });

    const notification = notifier.showReminder(pushUps);

    expect(programs.started).toEqual([]);
    expect(await notification.outcome).toBeUndefined();
  });
});
