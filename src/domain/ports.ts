import type { ReminderTexts } from './notification-texts.js';
import type { DataFile, Unit } from './types.js';

export interface Clock {
  now(): Date;
  // Runs `run` every `intervalMs` until the returned function is called.
  every(intervalMs: number, run: () => Promise<void>): () => void;
}

export interface Repository {
  data(): DataFile;
  // Changes run one at a time in call order, each on the result of the one
  // before; data() shows a change only once it is written. The data is frozen,
  // so a change returns a new value instead of editing the current one.
  update(change: (current: DataFile) => DataFile): Promise<DataFile>;
  // Resolves once every change asked for so far is written or has failed.
  settled(): Promise<void>;
}

// One line per event; a call has written its line when it returns. Messages
// hold ids, statuses and errors, never values from input (SR-19, A57).
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export type ChangeKind = 'exercises' | 'entries' | 'reminders' | 'config';

// Live updates to every open tab (SPEC §7 Events, FR-9).
export interface LiveUpdates {
  // True while any client holds the event stream open.
  hasClients(): boolean;
  // The notification body was clicked (FR-9).
  openLogForm(reminderId: string): void;
  // The body was clicked with no tab connected (FR-9, A58): the first client
  // that connects within the handoff window, while `stillWanted` holds, gets
  // openLogForm for the reminder. Replaces an earlier handoff. The returned
  // function drops this handoff unless a later one replaced it.
  handOffLogForm(reminderId: string, stillWanted: () => boolean): () => void;
  // The GET /api/state body changed: every client gets it again.
  stateChanged(): void;
  // Stored data of that kind changed: every client refetches it.
  changed(kind: ChangeKind): void;
  // True while any client that can show notifications holds the stream open
  // (A60).
  canShowNotifications(): boolean;
  // A reminder fired or nags: every client that can show notifications shows
  // it as a browser notification, instead of the desktop one (FR-7, SPEC §5).
  showNotification(reminderId: string, texts: ReminderTexts): void;
  // The reminder's notification closes: every client closes its browser
  // notification of it, if it shows one (SPEC §5).
  closeNotification(reminderId: string): void;
}

// The actions of a reminder notification; `default` is the body click
// (SPEC §5, FR-9).
export type NotificationAction = 'default' | 'done' | 'snooze' | 'skip';

// What a reminder notification shows (FR-7).
export interface ReminderNotice {
  // Undefined without a usable suggestion: none, or its exercise deleted or
  // archived (FR-8). A disabled exercise stays usable (A2).
  suggestion: { exerciseName: string; amount: number; unit: Unit } | undefined;
  // The value the reminder fired with (FR-28).
  snoozeMinutes: number;
}

export interface OpenNotification {
  // The chosen action; undefined when dismissed, closed or not shown. Never
  // rejects. An action can still arrive after close(): the caller ignores it
  // (SR-13).
  readonly outcome: Promise<NotificationAction | undefined>;
  // False when it never reached the screen: no usable notify-send, a start
  // that failed or a non-zero exit (SPEC §5). Known once `outcome` settled.
  readonly shown: boolean;
  close(): void;
}

// Desktop notifications (SPEC §5).
export interface Notifier {
  showReminder(notice: ReminderNotice): OpenNotification;
  // Opens the web UI in the browser, for a body click with no tab connected
  // (FR-9, SPEC §5). True once xdg-open exited with 0; false when it is
  // missing or failed, which is logged (A59). Never rejects.
  openBrowser(): Promise<boolean>;
}

export interface SoundPlayer {
  // Resolves once the sound has played or failed; never rejects.
  playReminder(): Promise<void>;
  // The nag sound (FR-12, SPEC §5); resolves and never rejects the same way.
  playNag(): Promise<void>;
}
