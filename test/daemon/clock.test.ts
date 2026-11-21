import { afterEach, expect, test, vi } from 'vitest';

import { createSystemClock } from '../../src/daemon/clock.js';
import { RecordingLogger } from '../helpers/recording-logger.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('the system clock reports the current wall-clock time', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-19T08:15:30.000Z'));

  expect(createSystemClock(new RecordingLogger()).now()).toEqual(
    new Date('2026-11-19T08:15:30.000Z'),
  );
});

test('the system clock follows wall-clock time as it passes', () => {
  vi.useFakeTimers();
  const clock = createSystemClock(new RecordingLogger());
  vi.setSystemTime(new Date('2026-11-19T08:15:30.000Z'));
  vi.setSystemTime(new Date('2026-11-19T09:00:00.000Z'));

  expect(clock.now()).toEqual(new Date('2026-11-19T09:00:00.000Z'));
});

// AC 15, decision fix round 1: the daemon logs to its file only, and an
// error that is not the project's own is named, never quoted (SR-19, A57).
test('a failed timed run is logged as one error line naming the error, never its message, and nothing reaches the console', async () => {
  vi.useFakeTimers();
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
    (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
  );
  const logger = new RecordingLogger();
  const clock = createSystemClock(logger);
  const stop = clock.every(1000, () =>
    Promise.reject(new TypeError('quoted-input-8a2f')),
  );

  await vi.advanceTimersByTimeAsync(1000);
  stop();

  const errors = logger.messages('error');
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain('TypeError');
  expect(errors[0]).not.toContain('quoted-input-8a2f');
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});
