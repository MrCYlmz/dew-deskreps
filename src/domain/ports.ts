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
  // Sets no_tab_connected, for a body click with no tab connected (A31).
  warnNoTab(): void;
  // The GET /api/state body changed: every client gets it again.
  stateChanged(): void;
  // Stored data of that kind changed: every client refetches it.
  changed(kind: ChangeKind): void;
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
  // The no-tab hint of FR-9.
  showNoTabHint(): void;
}

export interface SoundPlayer {
  // Resolves once the sound has played or failed; never rejects.
  playReminder(): Promise<void>;
  // The nag sound (FR-12, SPEC §5); resolves and never rejects the same way.
  playNag(): Promise<void>;
}

// Starts an external program with an argument array, never a shell (SPEC §5,
// SR-8). Only the adapters in src/notify/ and src/meetings/ run programs.
export interface ProgramOptions {
  // Kills the program with SIGTERM once it has run this long.
  timeoutMs?: number;
  // Added to the environment the daemon passes on.
  env?: Record<string, string>;
}

// The signals the daemon sends: SIGINT at its stop (which also closes a
// notification), SIGTERM at a timeout, SIGKILL for a program that ignores
// either.
export type StopSignal = 'SIGINT' | 'SIGTERM' | 'SIGKILL';

export type ProgramExit =
  | { kind: 'exited'; code: number; stdout: string }
  // `signal` is whichever signal ended the program, its name as Node gives it.
  | { kind: 'signalled'; signal: string; stdout: string }
  // The program could not be started, e.g. ENOENT or EACCES.
  | { kind: 'failed'; message: string };

export interface ProgramRun {
  // Never rejects.
  readonly exit: Promise<ProgramExit>;
  kill(signal: StopSignal): void;
}

export type RunProgram = (
  file: string,
  args: readonly string[],
  options?: ProgramOptions,
) => ProgramRun;

// What a meeting source saw (SPEC §6): busy with the reason, or free. The
// meeting rules decide what follows.
export type MeetingCheck = { busy: true; reason: string } | { busy: false };

export interface MeetingSource {
  // Reports each check until the returned function is called.
  start(report: (check: MeetingCheck) => Promise<void>): () => void;
}
