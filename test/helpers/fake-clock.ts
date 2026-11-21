import type { Clock } from '../../src/domain/ports.js';

interface FakeTimer {
  intervalMs: number;
  nextAt: number;
  run: () => Promise<void>;
}

export class FakeClock implements Clock {
  #now: Date;
  #timers = new Set<FakeTimer>();

  constructor(start: Date) {
    this.#now = new Date(start);
  }

  now(): Date {
    return new Date(this.#now);
  }

  every(intervalMs: number, run: () => Promise<void>): () => void {
    const timer = { intervalMs, nextAt: this.#now.getTime() + intervalMs, run };
    this.#timers.add(timer);
    return () => {
      this.#timers.delete(timer);
    };
  }

  // The intervals of the timers still running, so a test can see that no
  // long timer stands in for the tick.
  intervals(): number[] {
    return [...this.#timers].map(({ intervalMs }) => intervalMs);
  }

  set(time: Date): void {
    this.#now = new Date(time);
  }

  // Moves the time without firing timers, like a suspend.
  advance(ms: number): void {
    this.#now = new Date(this.#now.getTime() + ms);
  }

  // Moves the wall-clock time by `ms`, forward for a suspend or back for a
  // clock set back, while each timer keeps its pace: like Node's timers, which
  // run on the monotonic clock, the next run comes one interval after the
  // last, not at once.
  jump(ms: number): void {
    this.#now = new Date(this.#now.getTime() + ms);
    for (const timer of this.#timers) timer.nextAt += ms;
  }

  // Moves the time forward, firing every timer at each of its due times in
  // order and waiting for each run before the next.
  async runFor(ms: number): Promise<void> {
    const end = this.#now.getTime() + ms;
    for (;;) {
      const due = [...this.#timers]
        .filter(({ nextAt }) => nextAt <= end)
        .sort((first, second) => first.nextAt - second.nextAt)[0];
      if (due === undefined) break;
      this.#now = new Date(due.nextAt);
      due.nextAt += due.intervalMs;
      await due.run();
    }
    this.#now = new Date(end);
  }
}
