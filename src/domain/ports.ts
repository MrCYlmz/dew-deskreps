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
