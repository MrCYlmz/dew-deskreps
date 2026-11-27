import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import {
  ExercisesResponseSchema,
  StateResponseSchema,
} from '../../src/api/contract.js';
import { createEventHub, type EventHub } from '../../src/api/sse.js';
import { startDaemon, type RunningDaemon } from '../../src/daemon/daemon.js';
import {
  createReminderService,
  type ReminderService,
} from '../../src/daemon/reminder-service.js';
import type { Repository } from '../../src/domain/ports.js';
import type { DataFile } from '../../src/domain/types.js';
import { openJsonStore } from '../../src/storage/json-store.js';
import { minutesAfter, sessionStart, testConfig } from '../helpers/app.js';
import {
  dataFile,
  exercise,
  makeTempDir,
  removeTempDir,
  writeDataFile,
} from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';
import { FakeNotifier, FakeSoundPlayer } from '../helpers/fake-desktop.js';
import { securityHeaders } from '../helpers/http.js';
import {
  acceptsConnection,
  errorCode,
  rawRequest,
} from '../helpers/raw-http.js';
import { RecordingLogger } from '../helpers/recording-logger.js';

let daemon: RunningDaemon | undefined;
let webDist: string | undefined;
const dataDirs: string[] = [];

afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  if (webDist !== undefined)
    await rm(webDist, { recursive: true, force: true });
  webDist = undefined;
  for (const dataDir of dataDirs.splice(0)) await removeTempDir(dataDir);
});

interface Wiring {
  clock: FakeClock;
  repository: Repository;
  reminders: ReminderService;
  events: EventHub;
}

// What main.ts hands the daemon (AC 27), on a temporary data folder and a
// fake clock instead of the user's files and the system clock.
async function wire(data: DataFile = dataFile()): Promise<Wiring> {
  const dataDir = await makeTempDir();
  dataDirs.push(dataDir);
  await writeDataFile(dataDir, data);
  const clock = new FakeClock(sessionStart);
  const repository = await openJsonStore({ dataDir, clock });
  const events = createEventHub({
    clock,
    onNoTabAfterGrace: () => undefined,
  });
  const reminders = createReminderService({
    repository,
    clock,
    config: () => testConfig,
    startedAt: clock.now(),
    events,
    notifier: new FakeNotifier(),
    sound: new FakeSoundPlayer(),
    logger: new RecordingLogger(),
  });
  return { clock, repository, reminders, events };
}

async function start(
  options: { wiring?: Wiring; staticRoot?: string } = {},
): Promise<RunningDaemon> {
  const { repository, reminders, events } = options.wiring ?? (await wire());
  daemon = await startDaemon({
    port: 0,
    desktopWarnings: () => [],
    repository,
    reminders,
    events,
    config: () => testConfig,
    logger: new RecordingLogger(),
    ...(options.staticRoot !== undefined && {
      staticRoot: options.staticRoot,
    }),
  });
  return daemon;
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
  const running = await start();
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

// AC 27: the session is the reminder service's, not one the daemon starts.
test('the session starts when the reminder service was created, not when the daemon started or was asked', async () => {
  const wiring = await wire();
  wiring.clock.advance(5 * 60 * 1000);
  const running = await start({ wiring });
  wiring.clock.advance(2 * 60 * 60 * 1000);

  const response = await fetch(
    `http://127.0.0.1:${String(running.port)}/api/state`,
  );
  const state = StateResponseSchema.parse(await response.json());

  expect(new Date(state.session.startedAt)).toEqual(sessionStart);
});

// AC 27: npm start serves reminders.
test('the daemon serves the reminders of the reminder service it was given', async () => {
  const wiring = await wire(dataFile({ exercises: [exercise()] }));
  const running = await start({ wiring });
  wiring.clock.set(minutesAfter(sessionStart, testConfig.intervalMinutes));
  await wiring.reminders.tick();

  const response = await fetch(
    `http://127.0.0.1:${String(running.port)}/api/state`,
  );
  const state = StateResponseSchema.parse(await response.json());

  expect(state.openReminder?.status).toBe('pending');
});

test('the daemon serves the data of the repository it was given', async () => {
  const pushUps = exercise({ name: 'Push-ups' });
  const running = await start({
    wiring: await wire(dataFile({ exercises: [pushUps] })),
  });

  const response = await fetch(
    `http://127.0.0.1:${String(running.port)}/api/exercises`,
  );
  const body = ExercisesResponseSchema.parse(await response.json());

  expect(body.exercises.map(({ id }) => id)).toEqual([pushUps.id]);
});

test('the daemon listens on the free port it was given, not the default', async () => {
  const running = await start();

  expect(running.port).toBeGreaterThan(0);
  expect(running.port).not.toBe(4777);
});

// AC 6: listens on 127.0.0.1 only.
test('the daemon accepts connections on 127.0.0.1', async () => {
  const running = await start();

  expect(await acceptsConnection('127.0.0.1', running.port)).toBe(true);
});

test.each(otherAddresses)(
  'the daemon refuses connections on %s',
  async (host) => {
    const running = await start();

    expect(await acceptsConnection(host, running.port)).toBe(false);
  },
);

// AC 6: serves the built UI from web/dist/ at `/`.
test('the daemon serves the built UI from its static root at /', async () => {
  webDist = await mkdtemp(join(tmpdir(), 'deskreps-web-dist-'));
  await writeFile(
    join(webDist, 'index.html'),
    '<!doctype html><title>DeskReps built UI</title>',
  );
  const running = await start({ staticRoot: webDist });

  const response = await fetch(`http://127.0.0.1:${String(running.port)}/`);

  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/^text\/html/);
  expect(await response.text()).toContain('DeskReps built UI');
});

// AC 18: the Host check uses the port the daemon actually bound.
test.each(['127.0.0.1', 'localhost'])(
  'the daemon answers Host %s with the port it bound',
  async (hostname) => {
    const running = await start();

    const response = await rawRequest(running.port, {
      path: '/api/state',
      host: `${hostname}:${String(running.port)}`,
    });

    expect(response.status).toBe(200);
  },
);

test.each([
  ['the default port instead of the bound one', '127.0.0.1:4777'],
  ['a foreign name on the bound port', 'evil.example:{port}'],
])(
  'the daemon answers a Host with %s with 403 forbidden_host',
  async (_name, hostTemplate) => {
    const running = await start();

    const response = await rawRequest(running.port, {
      path: '/api/state',
      host: hostTemplate.replace('{port}', String(running.port)),
    });

    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('forbidden_host');
  },
);

// AC 17 and 21 over a real connection, the built UI included.
test.each(['/api/state', '/'])(
  'the daemon sends the security headers and no CORS headers on %s',
  async (path) => {
    webDist = await mkdtemp(join(tmpdir(), 'deskreps-web-dist-'));
    await writeFile(
      join(webDist, 'index.html'),
      '<!doctype html><title>DeskReps built UI</title>',
    );
    const running = await start({ staticRoot: webDist });

    const response = await rawRequest(running.port, {
      path,
      headers: { origin: 'http://evil.example' },
    });

    expect(response.status).toBe(200);
    for (const [name, value] of Object.entries(securityHeaders)) {
      expect(response.headers[name], name).toBe(value);
    }
    expect(
      Object.keys(response.headers).filter((name) =>
        name.startsWith('access-control-'),
      ),
    ).toEqual([]);
  },
);

// AC 19: node:http keeps an absolute-form request line as the path, and the
// server must still take the own origin from the Host header.
test('the daemon answers a write in absolute form from the Origin its URL names with 403 forbidden_origin', async () => {
  const running = await start();

  const response = await rawRequest(running.port, {
    path: 'http://evil.example/api/x',
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://evil.example',
    },
  });

  expect(response.status).toBe(403);
  expect(errorCode(response)).toBe('forbidden_origin');
});

// AC 20: a chunked body announces no length, so only counting catches it.
test('the daemon answers a chunked body over 64 KiB with 413 payload_too_large', async () => {
  const running = await start();

  const response = await rawRequest(running.port, {
    path: '/api/state',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    chunks: [new Uint8Array(64 * 1024), new Uint8Array(1)],
  });

  expect(response.status).toBe(413);
  expect(errorCode(response)).toBe('payload_too_large');
});

// GH-22 ACs 2 and 6 over a real socket: a tab that goes away frees its
// stream, however the server learns of it.
test('the daemon streams GET /api/events and frees the stream when the client disconnects', async () => {
  const wiring = await wire();
  const running = await start({ wiring });

  const { status, contentType, firstChunk, disconnect } = await new Promise<{
    status: number;
    contentType: string | undefined;
    firstChunk: string;
    disconnect: () => void;
  }>((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port: running.port,
        path: '/api/events',
        headers: {
          host: `127.0.0.1:${String(running.port)}`,
          accept: 'text/event-stream',
        },
        agent: false,
      },
      (incoming) => {
        incoming.setEncoding('utf8');
        incoming.once('data', (chunk: string) => {
          resolve({
            status: incoming.statusCode ?? 0,
            contentType: incoming.headers['content-type'],
            firstChunk: chunk,
            disconnect: () => outgoing.destroy(),
          });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });

  expect(status).toBe(200);
  expect(contentType).toBe('text/event-stream');
  expect(firstChunk).toContain('event: state');
  expect(wiring.events.hasClients()).toBe(true);

  disconnect();

  await vi.waitFor(() => {
    expect(wiring.events.hasClients()).toBe(false);
  });
});

// Fix round 1, B1, over a real socket: the server never aborts a finished
// HEAD response, so a HEAD that opened a stream would hold its slot for good.
test('HEAD requests to /api/events open no stream on the running daemon', async () => {
  const wiring = await wire();
  const running = await start({ wiring });

  for (let index = 0; index < 8; index++) {
    await rawRequest(running.port, { path: '/api/events', method: 'HEAD' });
  }

  expect(wiring.events.hasClients()).toBe(false);
});
