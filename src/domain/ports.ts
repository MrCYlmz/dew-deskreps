import type { DataFile } from './types.js';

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
