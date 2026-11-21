import { describe, expect, test } from 'vitest';

import { FakeClock } from './fake-clock.js';

describe('FakeClock', () => {
  test('reports the time the test started it at', () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));

    expect(clock.now()).toEqual(new Date('2026-11-19T08:00:00.000Z'));
  });

  test('stands still until the test moves it', () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));

    expect(clock.now()).toEqual(clock.now());
  });

  test('advances by the given milliseconds', () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));

    clock.advance(90 * 60 * 1000);

    expect(clock.now()).toEqual(new Date('2026-11-19T09:30:00.000Z'));
  });

  test('jumps to a time the test sets', () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));

    clock.set(new Date('2026-11-20T07:45:00.000Z'));

    expect(clock.now()).toEqual(new Date('2026-11-20T07:45:00.000Z'));
  });

  test('a returned time cannot move the clock', () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));

    clock.now().setUTCHours(12);

    expect(clock.now()).toEqual(new Date('2026-11-19T08:00:00.000Z'));
  });
});

describe('FakeClock timers', () => {
  test('fires a timer at each of its due times while running', async () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
    const firedAt: string[] = [];
    clock.every(15_000, () => {
      firedAt.push(clock.now().toISOString());
      return Promise.resolve();
    });

    await clock.runFor(45_000);

    expect(firedAt).toEqual([
      '2026-11-19T08:00:15.000Z',
      '2026-11-19T08:00:30.000Z',
      '2026-11-19T08:00:45.000Z',
    ]);
  });

  test('ends a run at the requested time between due times', async () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
    clock.every(15_000, () => Promise.resolve());

    await clock.runFor(20_000);

    expect(clock.now()).toEqual(new Date('2026-11-19T08:00:20.000Z'));
  });

  test('a stopped timer no longer fires and is no longer listed', async () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
    let runs = 0;
    const stop = clock.every(15_000, () => {
      runs++;
      return Promise.resolve();
    });

    stop();
    await clock.runFor(60_000);

    expect(runs).toBe(0);
    expect(clock.intervals()).toEqual([]);
  });

  test('moving the time with advance fires no timer', () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
    let runs = 0;
    clock.every(15_000, () => {
      runs++;
      return Promise.resolve();
    });

    clock.advance(60_000);

    expect(runs).toBe(0);
  });

  test('a jump forward fires no timer, and the next run comes one interval after the last', async () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
    const firedAt: string[] = [];
    clock.every(15_000, () => {
      firedAt.push(clock.now().toISOString());
      return Promise.resolve();
    });
    await clock.runFor(15_000);

    clock.jump(60 * 60 * 1000);
    expect(firedAt).toEqual(['2026-11-19T08:00:15.000Z']);
    await clock.runFor(15_000);

    expect(firedAt).toEqual([
      '2026-11-19T08:00:15.000Z',
      '2026-11-19T09:00:30.000Z',
    ]);
  });

  test('a jump back moves the time back, and the next run comes one interval after the last', async () => {
    const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
    const firedAt: string[] = [];
    clock.every(15_000, () => {
      firedAt.push(clock.now().toISOString());
      return Promise.resolve();
    });
    await clock.runFor(15_000);

    clock.jump(-60 * 60 * 1000);
    await clock.runFor(15_000);

    expect(firedAt).toEqual([
      '2026-11-19T08:00:15.000Z',
      '2026-11-19T07:00:30.000Z',
    ]);
  });
});
