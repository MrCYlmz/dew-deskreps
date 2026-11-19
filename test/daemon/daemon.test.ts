import { afterEach, expect, test } from 'vitest';

import { StateResponseSchema } from '../../src/api/contract.js';
import { startDaemon, type RunningDaemon } from '../../src/daemon/daemon.js';
import { FakeClock } from '../helpers/fake-clock.js';

let daemon: RunningDaemon | undefined;

afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
});

// SPEC §8: the daemon starts and the API answers.
test('smoke: the started daemon answers GET /api/state per the contract, and stops', async () => {
  const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
  const running = await startDaemon({ clock, port: 0 });
  daemon = running;
  const url = `http://127.0.0.1:${String(running.port)}/api/state`;

  const response = await fetch(url);

  expect(response.status).toBe(200);
  expect(StateResponseSchema.safeParse(await response.json()).success).toBe(
    true,
  );

  await running.stop();
  daemon = undefined;
  await expect(fetch(url)).rejects.toThrow();
});

test('the session starts at the clock time when the daemon starts, not when asked', async () => {
  const clock = new FakeClock(new Date('2026-11-19T08:00:00.000Z'));
  daemon = await startDaemon({ clock, port: 0 });
  clock.advance(2 * 60 * 60 * 1000);

  const response = await fetch(
    `http://127.0.0.1:${String(daemon.port)}/api/state`,
  );
  const state = StateResponseSchema.parse(await response.json());

  expect(new Date(state.session.startedAt)).toEqual(
    new Date('2026-11-19T08:00:00.000Z'),
  );
});

test('the daemon listens on the free port it was given, not the default', async () => {
  daemon = await startDaemon({
    clock: new FakeClock(new Date('2026-11-19T08:00:00.000Z')),
    port: 0,
  });

  expect(daemon.port).toBeGreaterThan(0);
  expect(daemon.port).not.toBe(4777);
});
