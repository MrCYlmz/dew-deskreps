import type {
  NotificationAction,
  Notifier,
  OpenNotification,
  ReminderNotice,
  SoundPlayer,
} from '../../src/domain/ports.js';

// Stand in for the desktop adapters at the Notifier and SoundPlayer ports,
// so the reminder service is tested without notify-send or a sound player.

export class FakeNotification implements OpenNotification {
  readonly notice: ReminderNotice;
  readonly outcome: Promise<NotificationAction | undefined>;
  // On screen unless a test sets it false: notify-send missing or failing.
  shown = true;
  #resolve: (action: NotificationAction | undefined) => void;
  #closed = false;
  #finished = false;

  constructor(notice: ReminderNotice) {
    this.notice = notice;
    const { promise, resolve } = Promise.withResolvers<
      NotificationAction | undefined
    >();
    this.outcome = promise;
    this.#resolve = resolve;
  }

  // Asked to close by the service. The outcome is left to the test, so an
  // action that raced the close can still arrive (SR-13).
  close(): void {
    this.#closed = true;
  }

  get closed(): boolean {
    return this.#closed;
  }

  // On screen: neither closed by the service nor gone by itself.
  get open(): boolean {
    return !this.#closed && !this.#finished;
  }

  // The user chose an action, or with none it was dismissed or could not be
  // shown.
  finish(action?: NotificationAction): void {
    this.#finished = true;
    this.#resolve(action);
  }
}

export class FakeNotifier implements Notifier {
  readonly shown: FakeNotification[] = [];
  noTabHints = 0;

  showReminder(notice: ReminderNotice): FakeNotification {
    const notification = new FakeNotification(notice);
    this.shown.push(notification);
    return notification;
  }

  showNoTabHint(): void {
    this.noTabHints++;
  }

  open(): FakeNotification[] {
    return this.shown.filter(({ open }) => open);
  }

  last(): FakeNotification {
    const notification = this.shown.at(-1);
    if (notification === undefined) throw new Error('nothing was shown');
    return notification;
  }
}

export class FakeSoundPlayer implements SoundPlayer {
  plays = 0;

  playReminder(): Promise<void> {
    this.plays++;
    return Promise.resolve();
  }
}
