import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { StateResponseSchema } from '../../src/api/contract.js';
import { startDaemon, type RunningDaemon } from '../../src/daemon/daemon.js';
import { FakeClock } from '../helpers/fake-clock.js';

let daemon: RunningDaemon | undefined;
let webDist: string | undefined;

afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  if (webDist !== undefined)
    await rm(webDist, { recursive: true, force: true });
  webDist = undefined;
});

function acceptsConnection(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      resolve(false);
    });
  });
}

// On Linux all of 127.0.0.0/8 reaches the loopback device, so 127.0.0.2
// connects to a server on 0.0.0.0 but not to one on 127.0.0.1 only.
const otherAddresses = [
  '127.0.0.2',
  '::1',
  ...Object.values(networkInterfaces())
    .flat()
    .filter((address) => address?.family === 'IPv4' && !address.internal)
    .map((address) => address?.address ?? ''),
];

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

// AC 6: listens on 127.0.0.1 only.
test('the daemon accepts connections on 127.0.0.1', async () => {
  daemon = await startDaemon({
    clock: new FakeClock(new Date('2026-11-19T08:00:00.000Z')),
    port: 0,
  });

  expect(await acceptsConnection('127.0.0.1', daemon.port)).toBe(true);
});

test.each(otherAddresses)(
  'the daemon refuses connections on %s',
  async (host) => {
    daemon = await startDaemon({
      clock: new FakeClock(new Date('2026-11-19T08:00:00.000Z')),
      port: 0,
    });

    expect(await acceptsConnection(host, daemon.port)).toBe(false);
  },
);

// AC 6: serves the built UI from web/dist/ at `/`.
test('the daemon serves the built UI from its static root at /', async () => {
  webDist = await mkdtemp(join(tmpdir(), 'deskreps-web-dist-'));
  await writeFile(
    join(webDist, 'index.html'),
    '<!doctype html><title>DeskReps built UI</title>',
  );
  daemon = await startDaemon({
    clock: new FakeClock(new Date('2026-11-19T08:00:00.000Z')),
    port: 0,
    staticRoot: webDist,
  });

  const response = await fetch(`http://127.0.0.1:${String(daemon.port)}/`);

  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/^text\/html/);
  expect(await response.text()).toContain('DeskReps built UI');
});
