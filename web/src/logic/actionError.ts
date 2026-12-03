export type ActionName =
  | 'done'
  | 'log'
  | 'snooze'
  | 'skip'
  | 'pause'
  | 'resume'
  | 'add'
  | 'save'
  | 'disable'
  | 'enable'
  | 'remove'
  | 'delete';

export type ActionFailure =
  | { kind: 'daemon'; message: string }
  | { kind: 'unreachable' }
  | { kind: 'unreadable' };

const prefixes: Record<ActionName, string> = {
  done: 'Couldn’t log it.',
  log: 'Couldn’t log it.',
  snooze: 'Couldn’t snooze.',
  skip: 'Couldn’t skip.',
  pause: 'Couldn’t pause.',
  resume: 'Couldn’t resume.',
  add: 'Couldn’t add the exercise.',
  save: 'Couldn’t save the changes.',
  disable: 'Couldn’t disable it.',
  enable: 'Couldn’t enable it.',
  remove: 'Couldn’t remove it.',
  delete: 'Couldn’t delete it.',
};

// A fixed sentence per action, then what went wrong; the daemon's message is
// shown as sent, with a full stop when it has none (UI draft §2.3).
export function actionErrorText(
  action: ActionName,
  failure: ActionFailure,
): string {
  return `${prefixes[action]} ${failureText(failure)}`;
}

export function withFullStop(message: string): string {
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

function failureText(failure: ActionFailure): string {
  switch (failure.kind) {
    case 'daemon':
      return withFullStop(failure.message);
    case 'unreachable':
      return 'Can’t reach the daemon. Check that DeskReps is running, then try again.';
    case 'unreadable':
      return 'The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.';
  }
}
