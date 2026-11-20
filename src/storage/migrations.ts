// Older data file shapes exist only here, as `unknown` (SPEC §3.5, G18).
export interface Migration {
  // The step turns version `from` into `from + 1`.
  from: number;
  up(file: unknown): unknown;
}

// Ordered by `from`; each step has its own test. A step never drops entries.
export const MIGRATIONS: readonly Migration[] = [];
