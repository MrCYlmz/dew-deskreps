import { CHILD_TIMEOUT_MS } from '../config.js';
import type {
  Logger,
  NotificationAction,
  Notifier,
  OpenNotification,
  ReminderNotice,
} from '../domain/ports.js';
import { describeExit, type ProgramExit, type RunProgram } from './programs.js';

export interface NotifierOptions {
  // Undefined when missing or too old (SPEC §5): nothing is shown then.
  notifySend: string | undefined;
  // Undefined when missing (SPEC §5): no browser is opened then.
  xdgOpen: string | undefined;
  run: RunProgram;
  logger: Logger;
  // The bound port, for the browser URL.
  port: number;
}

// The texts of the approved GH-4 UI draft (§1).
const APP_NAME = 'DeskReps';
const REMINDER_SUMMARY = 'Time to move';
const WITH_SUGGESTION_LINE_2 = 'Click to log something else.';
const WITHOUT_SUGGESTION = 'No exercise to suggest.\nClick to log one.';
const DEFAULT_LABEL = 'Log other…';
const DONE_LABEL = 'Done';
const SKIP_LABEL = 'Skip';

// SPEC §5: libnotify otherwise sends through the desktop portal when the
// daemon was started from a snap-confined process.
const NOTIFY_ENV = { NOTIFY_IGNORE_PORTAL: '1' };

const ACTIONS: readonly NotificationAction[] = [
  'default',
  'done',
  'snooze',
  'skip',
];

const NOT_SHOWN: OpenNotification = {
  outcome: Promise.resolve(undefined),
  shown: false,
  close() {
    // Nothing is on screen.
  },
};

export function createNotifier({
  notifySend,
  xdgOpen,
  run,
  logger,
  port,
}: NotifierOptions): Notifier {
  return {
    showReminder(notice) {
      if (notifySend === undefined) return NOT_SHOWN;
      const program = run(
        notifySend,
        [
          `--app-name=${APP_NAME}`,
          '--urgency=critical',
          '--wait',
          '--print-id',
          ...actionOptions(notice),
          // SR-8: the texts are data, never options.
          '--',
          REMINDER_SUMMARY,
          escapeMarkup(reminderBody(notice)),
        ],
        { env: NOTIFY_ENV },
      );
      let closed = false;
      let shown = true;
      return {
        outcome: program.exit.then((exit) => {
          // Ended by close(): whatever it reports is no outcome.
          if (closed) return undefined;
          if (failed(exit)) {
            shown = false;
            logger.warn(`notify-send failed: ${describeExit(exit)}`);
            return undefined;
          }
          return exit.kind === 'exited' ? chosenAction(exit) : undefined;
        }),
        get shown() {
          return shown;
        },
        close() {
          closed = true;
          // notify-send closes its notification itself on SIGINT (SPEC §5).
          program.kill('SIGINT');
        },
      };
    },

    async openBrowser() {
      if (xdgOpen === undefined) {
        logger.warn('xdg-open was not found at startup; no browser is opened');
        return false;
      }
      // SR-11: the fixed origin and the bound port, nothing else. No `--`:
      // xdg-open rejects it, and the URL never starts with `-` (SR-8).
      const exit = await run(xdgOpen, [`http://127.0.0.1:${String(port)}`], {
        timeoutMs: CHILD_TIMEOUT_MS,
      }).exit;
      if (exit.kind === 'exited' && exit.code === 0) return true;
      if (!endedByStop(exit)) {
        logger.warn(`xdg-open failed: ${describeExit(exit)}`);
      }
      return false;
    },
  };
}

// The daemon's stop sends SIGINT, then SIGKILL to a program that ignored it
// (SPEC §5 lifecycle); the timeout sends SIGTERM, which is a failure (A59).
function endedByStop(exit: ProgramExit): boolean {
  return (
    exit.kind === 'signalled' &&
    (exit.signal === 'SIGINT' || exit.signal === 'SIGKILL')
  );
}

// SIGINT comes only from close() or the daemon's stop (SPEC §5), so a
// notify-send it ended did not fail.
function failed(exit: ProgramExit): boolean {
  if (exit.kind === 'signalled') return exit.signal !== 'SIGINT';
  return exit.kind === 'failed' || exit.code !== 0;
}

// The order of the options is the order of the buttons (UI draft §4).
function actionOptions({
  suggestion,
  snoozeMinutes,
}: ReminderNotice): string[] {
  return [
    `--action=default=${DEFAULT_LABEL}`,
    // FR-8: no Done without a usable suggestion.
    ...(suggestion === undefined ? [] : [`--action=done=${DONE_LABEL}`]),
    `--action=snooze=Snooze ${String(snoozeMinutes)} min`,
    `--action=skip=${SKIP_LABEL}`,
  ];
}

function reminderBody({ suggestion }: ReminderNotice): string {
  if (suggestion === undefined) return WITHOUT_SUGGESTION;
  const { exerciseName, amount, unit } = suggestion;
  const singular = unit === 'reps' ? 'rep' : 'second';
  const unitText = amount === 1 ? singular : unit;
  return `${exerciseName}: ${String(amount)} ${unitText}?\n${WITH_SUGGESTION_LINE_2}`;
}

// SR-9: the body is markup to the notification server; `&` goes first.
function escapeMarkup(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

// --print-id prints the id first, then the chosen action, if any.
function chosenAction(
  exit: Extract<ProgramExit, { kind: 'exited' }>,
): NotificationAction | undefined {
  const lines = exit.stdout.split('\n').filter((line) => line !== '');
  const last = lines.at(-1);
  return ACTIONS.find((action) => action === last);
}
