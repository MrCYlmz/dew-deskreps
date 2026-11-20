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
