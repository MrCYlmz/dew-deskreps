import { afterEach, expect, test, vi } from 'vitest';

import { systemClock } from '../../src/daemon/clock.js';

afterEach(() => {
  vi.useRealTimers();
});

test('the system clock reports the current wall-clock time', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-19T08:15:30.000Z'));

  expect(systemClock.now()).toEqual(new Date('2026-11-19T08:15:30.000Z'));
});

test('the system clock follows wall-clock time as it passes', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-19T08:15:30.000Z'));
  vi.setSystemTime(new Date('2026-11-19T09:00:00.000Z'));

  expect(systemClock.now()).toEqual(new Date('2026-11-19T09:00:00.000Z'));
});
