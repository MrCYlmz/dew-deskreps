export type ActionName = 'done' | 'snooze' | 'skip' | 'pause' | 'resume';

export type ActionFailure =
  | { kind: 'daemon'; message: string }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' };

const prefixes: Record<ActionName, string> = {
  done: 'Couldn’t log it.',
  snooze: 'Couldn’t snooze.',
  skip: 'Couldn’t skip.',
  pause: 'Couldn’t pause.',
  resume: 'Couldn’t resume.',
};

// A fixed sentence per action, then what went wrong; the daemon's message is
// shown as sent, with a full stop when it has none (UI draft §2.3).
export function actionErrorText(
  action: ActionName,
  failure: ActionFailure,
): string {
  return `${prefixes[action]} ${failureText(failure)}`;
}

function failureText(failure: ActionFailure): string {
  switch (failure.kind) {
    case 'daemon':
      return /[.!?]$/.test(failure.message)
        ? failure.message
        : `${failure.message}.`;
    case 'unreachable':
      return 'Can’t reach the daemon. Check that DeskReps is running, then try again.';
    case 'unreadable':
      return 'The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.';
  }
}
