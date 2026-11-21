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
}
