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
  #resolve: (action: NotificationAction | undefined) => void;
  #closed = false;
  #finished = false;
  #shown = true;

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

  // False once the test made it fail to reach the screen.
  get shown(): boolean {
    return this.#shown;
  }

  get closed(): boolean {
    return this.#closed;
  }

  // On screen: neither closed by the service nor gone by itself.
  get open(): boolean {
    return !this.#closed && !this.#finished;
  }

  // The user chose an action, or with none dismissed it.
  finish(action?: NotificationAction): void {
    this.#finished = true;
    this.#resolve(action);
  }

  // It never reached the screen: no usable notify-send, a start that failed
  // or a non-zero exit (SPEC §5).
  failToShow(): void {
    this.#shown = false;
    this.finish();
  }
}

// One start of xdg-open (SPEC §5, FR-9): it runs until the test ends it.
export class FakeBrowserOpen {
  readonly result: Promise<boolean>;
  #resolve: (opened: boolean) => void;

  constructor() {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.result = promise;
    this.#resolve = resolve;
  }

  // xdg-open exited with 0.
  succeed(): void {
    this.#resolve(true);
  }

  // A spawn error, a non-zero exit or the timeout (A59).
  fail(): void {
    this.#resolve(false);
  }
}

export class FakeNotifier implements Notifier {
  readonly shown: FakeNotification[] = [];
  // How many were open as each one was shown (SR-13).
  readonly openAtShow: number[] = [];
  readonly browserOpens: FakeBrowserOpen[] = [];

  showReminder(notice: ReminderNotice): FakeNotification {
    this.openAtShow.push(this.open().length);
    const notification = new FakeNotification(notice);
    this.shown.push(notification);
    return notification;
  }

  openBrowser(): Promise<boolean> {
    const browserOpen = new FakeBrowserOpen();
    this.browserOpens.push(browserOpen);
    return browserOpen.result;
  }

  lastBrowserOpen(): FakeBrowserOpen {
    const browserOpen = this.browserOpens.at(-1);
    if (browserOpen === undefined) throw new Error('no browser was opened');
    return browserOpen;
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
  // Reminder sounds only; nag sounds are counted apart (SPEC §5).
  plays = 0;
  nagPlays = 0;

  playReminder(): Promise<void> {
    this.plays++;
    return Promise.resolve();
  }

  playNag(): Promise<void> {
    this.nagPlays++;
    return Promise.resolve();
  }
}
