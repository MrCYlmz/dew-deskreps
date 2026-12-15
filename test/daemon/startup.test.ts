import { execFileSync } from 'node:child_process';
import { watch, type FSWatcher } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { request } from 'node:http';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { join, relative, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  ExercisesResponseSchema,
  StateResponseSchema,
  type StateResponse,
} from '../../src/api/contract.js';
import {
  DEFAULT_CONFIG,
  STOP_WRITE_WAIT_MS,
  STREAM_END_WAIT_MS,
  type Config,
} from '../../src/config.js';
import { runDaemon, type DaemonRun } from '../../src/daemon/startup.js';
import { DataFileSchema, type DataFile } from '../../src/domain/types.js';
import { instant, MINUTE, sessionStart } from '../helpers/app.js';
import {
  dataFile,
  exercise,
  makeTempDir,
  reminder,
  removeTempDir,
  writeDataFile,
} from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';
import { FakeProcess } from '../helpers/fake-process.js';
import {
  answersVersion,
  FakePrograms,
  onlyOne,
} from '../helpers/fake-programs.js';
import {
  clearForeignOwners,
  reportForeignOwner,
} from '../helpers/foreign-owner.js';
import {
  holdDataWrites,
  releaseHeldWrites,
  type HeldWrite,
} from '../helpers/held-writes.js';
import {
  acceptsConnection,
  errorCode,
  rawRequest,
} from '../helpers/raw-http.js';
import { RecordingLogger } from '../helpers/recording-logger.js';
import { settle } from '../helpers/sse.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const { withForeignOwners } = await import('../helpers/foreign-owner.js');
  const { withHeldWrites } = await import('../helpers/held-writes.js');
  return withHeldWrites(
    withForeignOwners(await importOriginal<typeof FsPromises>()),
  );
});

// SPEC §3.5 startup order and one daemon; §2 logs; SR-7, SR-14, SR-19, A30,
// A47, A57; GH-51: no config file and no lock file, the port bind alone stops
// a second daemon. Every run uses temporary folders, a fake clock, a fake
// process handle and port 0.

// The pid of the daemon under test, as its process handle reports it.
const OWN_PID = 424242;
// SPEC §4.1 timing: the scheduler ticks every 15 s.
const SCHEDULER_TICK_MS = 15_000;

// SPEC §3.5 one daemon (SR-7), GH-51 AC 8.
const portInUse = (port: number) =>
  `port ${String(port)} is in use; stop the other program`;

interface Folders {
  root: string;
  dataDir: string;
  stateDir: string;
  // Holds notify-send, pw-play, paplay and xdg-open; the default PATH of a
  // run.
  toolsDir: string;
}

interface Started {
  run: DaemonRun;
  clock: FakeClock;
  logger: RecordingLogger;
  process: FakeProcess;
  programs: FakePrograms;
}

interface StartOptions {
  // 'config' binds the config's port, as the real daemon does.
  port?: number | 'config';
  // The settings of src/config.ts by default (GH-51 AC 2).
  config?: Config;
  staticRoot?: string;
  // The PATH the tools are looked up in; the folders' toolsDir by default.
  toolPath?: string;
  programs?: FakePrograms;
}

const roots: string[] = [];
const running: Started[] = [];
const blockers: Server[] = [];
const watchers: FSWatcher[] = [];

beforeEach(() => {
  process.umask(0o022);
});

afterEach(async () => {
  vi.restoreAllMocks();
  clearForeignOwners();
  releaseHeldWrites();
  for (const watcher of watchers.splice(0)) watcher.close();
  // A daemon a test left running is stopped before its folders go.
  for (const { run, process: daemonProcess } of running.splice(0)) {
    daemonProcess.emit('SIGTERM');
    await run.exited;
  }
  for (const blocker of blockers.splice(0)) {
    await new Promise((resolve) => blocker.close(resolve));
  }
  for (const root of roots.splice(0)) await removeTempDir(root);
});

// The data folder exists and is empty; the state folder is missing, as on a
// first start.
async function folders(): Promise<Folders> {
  const root = await makeTempDir();
  roots.push(root);
  const dataDir = join(root, 'share', 'deskreps');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const toolsDir = join(root, 'bin');
  await mkdir(toolsDir, { mode: 0o700 });
  for (const tool of ['notify-send', 'pw-play', 'paplay', 'xdg-open']) {
    await executable(join(toolsDir, tool));
  }
  return {
    root,
    dataDir,
    stateDir: join(root, 'state', 'deskreps'),
    toolsDir,
  };
}

// A file the lookup finds; never run, since the programs are fakes.
async function executable(path: string): Promise<void> {
  await writeFile(path, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function start(where: Folders, options: StartOptions = {}): Started {
  const clock = new FakeClock(sessionStart);
  const logger = new RecordingLogger();
  const daemonProcess = new FakeProcess(OWN_PID);
  const programs = options.programs ?? new FakePrograms();
  const port = options.port ?? 0;
  const run = runDaemon({
    paths: {
      dataDir: where.dataDir,
      stateDir: where.stateDir,
      ...(options.staticRoot !== undefined && {
        staticRoot: options.staticRoot,
      }),
    },
    config: options.config ?? DEFAULT_CONFIG,
    clock,
    logger,
    process: daemonProcess,
    tools: { path: options.toolPath ?? where.toolsDir, run: programs.run },
    ...(port !== 'config' && { listenPort: port }),
  });
  const started = { run, clock, logger, process: daemonProcess, programs };
  running.push(started);
  return started;
}

async function listening(run: DaemonRun): Promise<number> {
  const port = await run.bound;
  if (port === undefined) throw new Error('the daemon did not bind a port');
  return port;
}

function url(port: number, path: string): string {
  return `http://127.0.0.1:${String(port)}${path}`;
}

// A daemon that answered has finished loading: requests are held until then.
async function startLoaded(
  where: Folders,
  options: StartOptions = {},
): Promise<Started & { port: number }> {
  const started = start(where, options);
  const port = await listening(started.run);
  const response = await fetch(url(port, '/api/state'));
  expect(response.status).toBe(200);
  return { ...started, port };
}

// Every file and folder under `root`, relative to it.
async function tree(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true });
  return entries.map((entry) => relative(root, join(root, entry))).sort();
}

// Name, contents and modification time of every file in the data folder.
async function snapshot(dataDir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of await readdir(dataDir)) {
    const path = join(dataDir, name);
    files[name] =
      `${String((await stat(path)).mtimeMs)} ${await readFile(path, 'utf8')}`;
  }
  return files;
}

// A data folder a start would write to: an open reminder to mark missed
// (FR-27) and yesterday's backup to replace.
async function dataToWrite(where: Folders): Promise<void> {
  await writeDataFile(
    where.dataDir,
    dataFile({ exercises: [exercise()], reminders: [reminder()] }),
  );
  const backup = join(where.dataDir, 'data.json.bak');
  await writeFile(backup, 'yesterday', { mode: 0o600 });
  const yesterday = new Date(sessionStart.getTime() - 24 * 60 * MINUTE);
  await utimes(backup, yesterday, yesterday);
}

// A port another program holds on 127.0.0.1.
async function occupiedPort(): Promise<number> {
  const blocker = createServer();
  blockers.push(blocker);
  await new Promise<void>((resolve) => {
    blocker.listen(0, '127.0.0.1', resolve);
  });
  const address = blocker.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the blocking server has no port');
  }
  return address.port;
}

// data.json as a named pipe: loading blocks on it until the test writes the
// file's contents, so a test can act between the bind and the end of loading.
function blockLoading(where: Folders): string {
  const pipe = join(where.dataDir, 'data.json');
  execFileSync('mkfifo', [pipe]);
  return pipe;
}

function oneLine(text: string): boolean {
  return /^[^\n]+\n$/.test(text);
}

// AC 5: one line on stderr and the same one in the log, no stack trace.
function expectOneLineRefusal(started: Started, line: string): void {
  expect(started.process.stderrText).toBe(`${line}\n`);
  expect(started.logger.messages('error')).toEqual([line]);
}

describe('startup order (AC 3, A47, GH-51 AC 8)', () => {
  test('startup sets the umask to 0077', async () => {
    const started = await startLoaded(await folders());

    expect(started.process.umasks).toContain(0o077);
  });

  test('a start writes only data.json and creates only the data and state folders: no config file, no lock file', async () => {
    const where = await folders();
    const before = await tree(where.root);
    const started = await startLoaded(where);

    started.process.emit('SIGTERM');
    expect(await started.run.exited).toBe(0);

    expect(await tree(where.root)).toEqual(
      [...before, 'share/deskreps/data.json', 'state', 'state/deskreps'].sort(),
    );
  });

  test('a start that fails at the bind (port in use) changes nothing in the data folder', async () => {
    const where = await folders();
    await dataToWrite(where);
    const before = await snapshot(where.dataDir);
    const started = start(where, { port: await occupiedPort() });

    expect(await started.run.exited).not.toBe(0);
    expect(await started.run.bound).toBeUndefined();
    expect(await snapshot(where.dataDir)).toEqual(before);
  });

  test('the directory checks come first: a data folder owned by another user and a port in use refuse with the folder line', async () => {
    const where = await folders();
    reportForeignOwner(where.dataDir);
    const started = start(where, { port: await occupiedPort() });

    await started.run.exited;
    expect(oneLine(started.process.stderrText)).toBe(true);
    expect(started.process.stderrText).toContain('owned by another user');
    expect(started.process.stderrText).toContain(where.dataDir);
  });

  test('the port is bound before loading: a port in use and an invalid data file refuse with the port line', async () => {
    const where = await folders();
    await writeFile(join(where.dataDir, 'data.json'), 'not json', {
      mode: 0o600,
    });
    const port = await occupiedPort();
    const started = start(where, { port });

    await started.run.exited;
    expectOneLineRefusal(started, portInUse(port));
  });
});

describe('requests while loading (AC 4)', () => {
  test('a request with a foreign Host during loading is refused by the security middleware at once', async () => {
    const where = await folders();
    const pipe = blockLoading(where);
    const started = start(where);
    const port = await listening(started.run);

    const response = await rawRequest(port, {
      path: '/api/state',
      host: `evil.example:${String(port)}`,
    });

    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('forbidden_host');
    await writeFile(pipe, JSON.stringify(dataFile()));
    expect((await fetch(url(port, '/api/state'))).status).toBe(200);
  });

  test('a request during loading is held and answered normally once loading is done', async () => {
    const where = await folders();
    const pipe = blockLoading(where);
    const pushUps = exercise({ name: 'Push-ups' });
    const started = start(where);
    const port = await listening(started.run);

    let answered = false;
    const held = fetch(url(port, '/api/exercises')).then((response) => {
      answered = true;
      return response;
    });
    // Answered at once (previous test), so the held request had its turn.
    await rawRequest(port, {
      path: '/api/state',
      host: `evil.example:${String(port)}`,
    });
    expect(answered).toBe(false);

    await writeFile(pipe, JSON.stringify(dataFile({ exercises: [pushUps] })));
    const response = await held;

    expect(response.status).toBe(200);
    const body = ExercisesResponseSchema.parse(await response.json());
    expect(body.exercises.map(({ id }) => id)).toEqual([pushUps.id]);
  });

  // Backend F5: a held request with a body still reaches its route.
  test.each([
    ['with a Content-Length', false],
    ['with a chunked body', true],
  ])(
    'a POST %s during loading is held and answered once loading is done',
    async (_name, chunked) => {
      const where = await folders();
      // Today's backup exists, so the write takes none: a backup would copy
      // data.json, which is still the pipe.
      const backup = join(where.dataDir, 'data.json.bak');
      await writeDataFile(where.dataDir, dataFile());
      await rename(join(where.dataDir, 'data.json'), backup);
      await utimes(backup, sessionStart, sessionStart);
      const pipe = blockLoading(where);
      const pushUps = exercise();
      const started = start(where);
      const port = await listening(started.run);
      const body = new TextEncoder().encode(
        JSON.stringify({ entries: [{ exerciseId: pushUps.id, amount: 12 }] }),
      );

      let answered = false;
      const held = rawRequest(port, {
        path: '/api/entries',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(!chunked && { 'content-length': String(body.length) }),
        },
        chunks: chunked ? [body.slice(0, 10), body.slice(10)] : [body],
      }).then((response) => {
        answered = true;
        return response;
      });
      await rawRequest(port, {
        path: '/api/state',
        host: `evil.example:${String(port)}`,
      });
      expect(answered).toBe(false);

      await writeFile(pipe, JSON.stringify(dataFile({ exercises: [pushUps] })));
      const response = await held;

      expect(response.status).toBe(201);
      const stored = DataFileSchema.parse(
        JSON.parse(await readFile(join(where.dataDir, 'data.json'), 'utf8')),
      );
      expect(stored.entries.map(({ amount }) => amount)).toEqual([12]);
    },
  );

  test('when loading fails, held connections are closed and the daemon exits non-zero', async () => {
    const where = await folders();
    const pipe = blockLoading(where);
    const started = start(where);
    const port = await listening(started.run);

    const held = fetch(url(port, '/api/state'));
    const settled = held.then(
      () => 'answered',
      () => 'closed',
    );
    await rawRequest(port, {
      path: '/api/state',
      host: `evil.example:${String(port)}`,
    });
    await writeFile(pipe, 'not json');

    expect(await started.run.exited).not.toBe(0);
    expect(await settled).toBe('closed');
    expect(oneLine(started.process.stderrText)).toBe(true);
  });
});

describe('startup failures (AC 5)', () => {
  test('a loading refusal from storage prints one line and exits non-zero', async () => {
    const where = await folders();
    await writeFile(join(where.dataDir, 'data.json'), 'not json', {
      mode: 0o600,
    });
    const started = start(where);

    expect(await started.run.exited).not.toBe(0);
    expect(oneLine(started.process.stderrText)).toBe(true);
    expect(started.process.stderrText).toContain('data.json');
    expect(started.logger.messages('error')).toEqual([
      started.process.stderrText.trimEnd(),
    ]);
  });

  test('a data folder owned by another user prints one line and exits non-zero', async () => {
    const where = await folders();
    reportForeignOwner(where.dataDir);
    const started = start(where);

    expect(await started.run.exited).not.toBe(0);
    expect(oneLine(started.process.stderrText)).toBe(true);
    expect(started.process.stderrText).toContain('owned by another user');
    expect(started.logger.messages('error')).toEqual([
      started.process.stderrText.trimEnd(),
    ]);
  });
});

describe('one daemon (SR-7, GH-51 AC 8)', () => {
  test('a second daemon on the same port is stopped by the bind with the port line, changes nothing in the data folder and leaves the first running', async () => {
    const where = await folders();
    await dataToWrite(where);
    const first = await startLoaded(where);
    const before = await snapshot(where.dataDir);

    const second = start(where, { port: first.port });

    expect(await second.run.exited).not.toBe(0);
    expectOneLineRefusal(second, portInUse(first.port));
    expect(await snapshot(where.dataDir)).toEqual(before);
    expect((await fetch(url(first.port, '/api/state'))).status).toBe(200);
  });

  test('a lock file left by an earlier version is ignored and left as it is', async () => {
    const where = await folders();
    await mkdir(where.stateDir, { recursive: true, mode: 0o700 });
    const oldLock = join(where.stateDir, 'deskreps.lock');
    await writeFile(oldLock, '5555\n', { mode: 0o600 });
    const started = await startLoaded(where);

    started.process.emit('SIGTERM');

    expect(await started.run.exited).toBe(0);
    expect(await readFile(oldLock, 'utf8')).toBe('5555\n');
  });
});

describe('port (AC 10)', () => {
  test('the daemon binds the port of its config', async () => {
    const where = await folders();
    const free = await occupiedPort();
    await new Promise((resolve) => blockers.pop()?.close(resolve));
    const started = start(where, {
      port: 'config',
      config: { ...DEFAULT_CONFIG, port: free },
    });

    expect(await listening(started.run)).toBe(free);
    expect((await fetch(url(free, '/api/state'))).status).toBe(200);
  });

  test('a port in use refuses the start with the line naming the configured port', async () => {
    const where = await folders();
    const port = await occupiedPort();
    const started = start(where, {
      port: 'config',
      config: { ...DEFAULT_CONFIG, port },
    });

    expect(await started.run.exited).not.toBe(0);
    expectOneLineRefusal(started, portInUse(port));
  });
});

describe('wiring (AC 11)', () => {
  test('smoke: the started daemon answers GET /api/state per the contract', async () => {
    const started = start(await folders());
    const port = await listening(started.run);

    const response = await fetch(url(port, '/api/state'));

    expect(response.status).toBe(200);
    expect(StateResponseSchema.safeParse(await response.json()).success).toBe(
      true,
    );
  });

  test('the daemon serves the data file of its data folder', async () => {
    const where = await folders();
    const pushUps = exercise({ name: 'Push-ups' });
    await writeDataFile(where.dataDir, dataFile({ exercises: [pushUps] }));
    const { port } = await startLoaded(where);

    const response = await fetch(url(port, '/api/exercises'));
    const body = ExercisesResponseSchema.parse(await response.json());

    expect(body.exercises.map(({ id }) => id)).toEqual([pushUps.id]);
  });

  test('a first start seeds data.json in the data folder', async () => {
    const where = await folders();
    await startLoaded(where);

    const stored: DataFile = DataFileSchema.parse(
      JSON.parse(await readFile(join(where.dataDir, 'data.json'), 'utf8')),
    );
    expect(stored.exercises.map(({ name }) => name).sort()).toEqual(
      ['Dips', 'Plank', 'Pull-ups', 'Push-ups', 'Squats'].sort(),
    );
  });

  test('the daemon serves the built UI from its static root', async () => {
    const where = await folders();
    const staticRoot = join(where.root, 'web-dist');
    await mkdir(staticRoot);
    await writeFile(
      join(staticRoot, 'index.html'),
      '<!doctype html><title>DeskReps built UI</title>',
    );
    const { port } = await startLoaded(where, { staticRoot });

    const response = await fetch(url(port, '/'));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('DeskReps built UI');
  });

  test('the scheduler starts only once loading is done', async () => {
    const where = await folders();
    const pipe = blockLoading(where);
    const started = start(where);
    const port = await listening(started.run);

    expect(started.clock.intervals()).not.toContain(SCHEDULER_TICK_MS);

    await writeFile(pipe, JSON.stringify(dataFile()));
    expect((await fetch(url(port, '/api/state'))).status).toBe(200);
    expect(started.clock.intervals()).toContain(SCHEDULER_TICK_MS);
  });

  test('the scheduler runs on the injected clock: a reminder fires after the default interval', async () => {
    const where = await folders();
    await writeDataFile(where.dataDir, dataFile({ exercises: [exercise()] }));
    const started = await startLoaded(where);

    await started.clock.runFor(60 * MINUTE);

    const response = await fetch(url(started.port, '/api/state'));
    const state = StateResponseSchema.parse(await response.json());
    expect(state.openReminder?.status).toBe('pending');
  });
});

describe('logging (AC 14, 15, SR-19, A30, A57)', () => {
  test('the start logs one info line with the address it listens on', async () => {
    const started = await startLoaded(await folders());

    expect(
      started.logger
        .messages('info')
        .filter((message) =>
          message.includes(`http://127.0.0.1:${String(started.port)}`),
        ),
    ).toHaveLength(1);
  });

  test('the daemon writes nothing to the console while it starts, serves and stops', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const where = await folders();
    await writeDataFile(where.dataDir, dataFile({ exercises: [exercise()] }));
    const started = await startLoaded(where);
    await started.clock.runFor(60 * MINUTE);
    await fetch(url(started.port, '/api/state'));

    started.process.emit('SIGTERM');
    await started.run.exited;

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  // Backend F3, decision fix round 1: a missing built UI (npm run dev before
  // a build) is one warning in the log, not library output on the console.
  test('a missing static root is logged as one warning and nothing reaches the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const where = await folders();
    const staticRoot = join(where.root, 'web', 'dist');
    const started = await startLoaded(where, { staticRoot });
    await fetch(url(started.port, '/'));

    started.process.emit('SIGTERM');
    await started.run.exited;

    const warnings = started.logger.messages('warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(staticRoot);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  test('notes, skip reasons and bad values from requests never reach the log', async () => {
    const note = 'note-7f3a-private';
    const reason = 'reason-91c2-private';
    const badValue = 'value-5d0e-private';
    const pushUps = exercise();
    const where = await folders();
    await writeDataFile(where.dataDir, dataFile({ exercises: [pushUps] }));
    const started = await startLoaded(where);
    const post = (path: string, body: unknown) =>
      fetch(url(started.port, path), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    expect(
      (
        await post('/api/entries', {
          entries: [{ exerciseId: pushUps.id, amount: 10, note }],
        })
      ).status,
    ).toBe(201);
    await started.clock.runFor(60 * MINUTE);
    const state = StateResponseSchema.parse(
      await (await fetch(url(started.port, '/api/state'))).json(),
    );
    const reminderId = state.openReminder?.id ?? 'no-open-reminder';
    expect(
      (await post(`/api/reminders/${reminderId}/skip`, { reason })).status,
    ).toBe(200);
    expect(
      (
        await post('/api/entries', {
          entries: [{ exerciseId: pushUps.id, amount: badValue }],
        })
      ).status,
    ).toBe(400);
    started.process.emit('SIGTERM');
    await started.run.exited;

    const logged = started.logger.lines
      .map(({ message }) => message)
      .join('\n');
    for (const secret of [note, reason, badValue]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe('stop (AC 16)', () => {
  test.each(['SIGTERM', 'SIGINT'])(
    'on %s the daemon stops accepting connections, stops the scheduler, logs stopping and exits 0',
    async (signal) => {
      const where = await folders();
      const started = await startLoaded(where);

      started.process.emit(signal);

      expect(await started.run.exited).toBe(0);
      expect(await acceptsConnection('127.0.0.1', started.port)).toBe(false);
      expect(started.clock.intervals()).not.toContain(SCHEDULER_TICK_MS);
      expect(started.logger.messages('info')).toContain('stopping');
    },
  );

  test('a write queued before the signal is on disk afterwards', async () => {
    const where = await folders();
    const pushUps = exercise();
    await writeDataFile(where.dataDir, dataFile({ exercises: [pushUps] }));
    const started = await startLoaded(where);

    // The signal arrives while the write's temp file is on disk, before the
    // rename that finishes it.
    const watcher = watch(where.dataDir, (_event, name) => {
      if (name?.includes('.tmp-') === true) {
        watcher.close();
        started.process.emit('SIGTERM');
      }
    });
    watchers.push(watcher);
    const posted = fetch(url(started.port, '/api/entries'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        entries: [{ exerciseId: pushUps.id, amount: 17 }],
      }),
    }).catch(() => undefined);

    expect(await started.run.exited).toBe(0);
    await posted;
    const stored = DataFileSchema.parse(
      JSON.parse(await readFile(join(where.dataDir, 'data.json'), 'utf8')),
    );
    expect(stored.entries.map(({ amount }) => amount)).toEqual([17]);
  });
});

// Security review F1 (SR-7): the port bind alone keeps a second daemon away,
// so the port stays bound while a write queued before the signal is pending
// and is freed only once it settles or STOP_WRITE_WAIT_MS has passed.
describe('the port during the stop (SR-7, GH-51 security F1)', () => {
  // The error code of a bind on 127.0.0.1:`port`, as a second daemon would
  // try it; undefined when the bind succeeds.
  async function bindError(port: number): Promise<string | undefined> {
    const second = createServer();
    return new Promise((resolve) => {
      second.once('error', (error: NodeJS.ErrnoException) => {
        resolve(error.code);
      });
      second.listen(port, '127.0.0.1', () => {
        second.close(() => {
          resolve(undefined);
        });
      });
    });
  }

  // A daemon with a POST /api/entries whose write waits at its final rename.
  async function startWithPendingWrite(where: Folders): Promise<{
    started: Started & { port: number };
    held: HeldWrite;
    posted: Promise<unknown>;
  }> {
    const pushUps = exercise();
    await writeDataFile(where.dataDir, dataFile({ exercises: [pushUps] }));
    const started = await startLoaded(where);
    const held = holdDataWrites();
    const posted = fetch(url(started.port, '/api/entries'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        entries: [{ exerciseId: pushUps.id, amount: 17 }],
      }),
    }).catch(() => undefined);
    await held.reached;
    return { started, held, posted };
  }

  test.each(['SIGTERM', 'SIGINT'])(
    'after %s the port stays bound while a write queued before the signal is pending, and is free once it settles',
    async (signal) => {
      const where = await folders();
      const { started, held, posted } = await startWithPendingWrite(where);

      started.process.emit(signal);
      await vi.waitFor(() => {
        expect(started.logger.messages('info')).toContain('stopping');
      });
      await settle();

      expect(await bindError(started.port)).toBe('EADDRINUSE');

      held.release();
      expect(await started.run.exited).toBe(0);
      await posted;
      expect(await bindError(started.port)).toBeUndefined();
    },
  );

  test('a write still pending after STOP_WRITE_WAIT_MS keeps the port bound until the wait ends, then the port is free', async () => {
    const where = await folders();
    const { started, held, posted } = await startWithPendingWrite(where);

    started.process.emit('SIGTERM');
    await vi.waitFor(() => {
      expect(started.logger.messages('info')).toContain('stopping');
    });
    await settle();
    await started.clock.runFor(STOP_WRITE_WAIT_MS - 1);
    await settle();

    expect(await bindError(started.port)).toBe('EADDRINUSE');

    await started.clock.runFor(1);
    expect(await started.run.exited).toBe(0);
    expect(await bindError(started.port)).toBeUndefined();
    held.release();
    await posted;
  });
});

describe('crash (AC 17)', () => {
  test.each([
    ['an uncaught exception', 'uncaughtException'],
    ['an unhandled rejection', 'unhandledRejection'],
  ])(
    'on %s the daemon logs one error line without values and exits 1',
    async (_name, event) => {
      const where = await folders();
      const started = await startLoaded(where);
      const secret = 'secret-3b8e-value';
      const errorsBefore = started.logger.messages('error').length;

      started.process.emit(event, new Error(secret), Promise.resolve());

      expect(await started.run.exited).toBe(1);
      expect(oneLine(started.process.stderrText)).toBe(true);
      expect(started.process.stderrText).not.toContain(secret);
      const errors = started.logger.messages('error').slice(errorsBefore);
      expect(errors).toHaveLength(1);
      expect(errors.join('')).not.toContain(secret);
    },
  );
});

describe('a clean stop with tabs connected (GH-22 AC 12)', () => {
  interface Tab {
    firstChunk: string;
    // Settles once the daemon has ended the stream.
    ended: Promise<void>;
  }

  // A browser tab holding GET /api/events open, with its first frame read.
  function connectTab(port: number): Promise<Tab> {
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/events',
          headers: {
            host: `127.0.0.1:${String(port)}`,
            accept: 'text/event-stream',
          },
          agent: false,
        },
        (incoming) => {
          const ended = new Promise<void>((settle) => {
            incoming.once('close', settle);
          });
          incoming.setEncoding('utf8');
          incoming.once('data', (chunk: string) => {
            resolve({ firstChunk: chunk, ended });
          });
        },
      );
      outgoing.on('error', reject);
      outgoing.end();
    });
  }

  test('the stop exits 0 and ends every open event stream', async () => {
    const where = await folders();
    const started = await startLoaded(where);
    const tabs = [
      await connectTab(started.port),
      await connectTab(started.port),
    ];
    for (const tab of tabs) expect(tab.firstChunk).toContain('event: state');

    started.process.emit('SIGTERM');

    expect(await started.run.exited).toBe(0);
    await Promise.all(tabs.map(({ ended }) => ended));
  });

  // Fix round 1, m2: the streams close first, not after the pending writes.
  test('the streams end while a write queued before the signal is still pending', async () => {
    const where = await folders();
    const pushUps = exercise();
    await writeDataFile(where.dataDir, dataFile({ exercises: [pushUps] }));
    const started = await startLoaded(where);
    const tabs = [
      await connectTab(started.port),
      await connectTab(started.port),
    ];
    let endedCount = 0;
    for (const { ended } of tabs) {
      void ended.then(() => {
        endedCount++;
      });
    }
    const held = holdDataWrites();
    const posted = fetch(url(started.port, '/api/entries'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        entries: [{ exerciseId: pushUps.id, amount: 17 }],
      }),
    }).catch(() => undefined);
    await held.reached;

    started.process.emit('SIGTERM');

    await vi.waitFor(
      () => {
        expect(endedCount).toBe(tabs.length);
      },
      { timeout: 2000 },
    );
    held.release();
    expect(await started.run.exited).toBe(0);
    await posted;
    const stored = DataFileSchema.parse(
      JSON.parse(await readFile(join(where.dataDir, 'data.json'), 'utf8')),
    );
    expect(stored.entries.map(({ amount }) => amount)).toEqual([17]);
  });

  test('after a stop with tabs connected no timer is left on the clock', async () => {
    const where = await folders();
    const started = await startLoaded(where);
    await connectTab(started.port);
    await connectTab(started.port);

    started.process.emit('SIGTERM');
    await started.run.exited;

    expect(started.clock.intervals()).toEqual([]);
  });

  test('after a stop within the first minute no timer is left on the clock', async () => {
    const where = await folders();
    const started = await startLoaded(where);

    started.process.emit('SIGTERM');
    await started.run.exited;

    expect(started.clock.intervals()).toEqual([]);
  });

  test('a stop with tabs connected writes nothing to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const where = await folders();
    const started = await startLoaded(where);
    await connectTab(started.port);
    await connectTab(started.port);

    started.process.emit('SIGTERM');
    await started.run.exited;

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

// GH-21 AC 15 (FR-27, decision Q2): the open reminders of the previous run
// are marked missed at the startup time while loading, before any request is
// answered and before the first tick.
describe('restart (GH-21 AC 15, FR-27)', () => {
  const leftPending = reminder({
    scheduledFor: '2026-11-18T16:00:00.000Z',
    fireTime: '2026-11-18T16:00:00.000Z',
    firedAt: '2026-11-18T16:00:00.000Z',
    status: 'pending',
  });
  const leftSnoozed = reminder({
    scheduledFor: '2026-11-18T17:00:00.000Z',
    fireTime: '2026-11-18T17:00:00.000Z',
    firedAt: '2026-11-18T17:00:00.000Z',
    status: 'snoozed',
    snoozedUntil: '2026-11-18T17:10:00.000Z',
    snoozeCount: 1,
  });
  const leftDone = reminder({
    scheduledFor: '2026-11-18T15:00:00.000Z',
    fireTime: '2026-11-18T15:00:00.000Z',
    firedAt: '2026-11-18T15:00:00.000Z',
    status: 'done',
    resolvedAt: '2026-11-18T15:01:00.000Z',
  });

  function leftByLastRun(): DataFile {
    return dataFile({
      exercises: [exercise()],
      reminders: [leftDone, leftPending, leftSnoozed],
    });
  }

  async function storedData(where: Folders): Promise<DataFile> {
    return DataFileSchema.parse(
      JSON.parse(await readFile(join(where.dataDir, 'data.json'), 'utf8')),
    );
  }

  test('open reminders are missed with missedAt the startup time before the first tick; closed ones stay', async () => {
    const where = await folders();
    await writeDataFile(where.dataDir, leftByLastRun());

    await startLoaded(where);

    const stored = await storedData(where);
    for (const left of [leftPending, leftSnoozed]) {
      const marked = stored.reminders.find(({ id }) => id === left.id);
      expect(marked?.status, left.status).toBe('missed');
      expect(instant(marked?.missedAt), left.status).toBe(
        sessionStart.getTime(),
      );
    }
    expect(stored.reminders.find(({ id }) => id === leftDone.id)).toEqual(
      leftDone,
    );
  });

  test('a request held during loading sees no open reminder and the first reminder due per FR-1', async () => {
    const where = await folders();
    // Today's backup exists, so the startup write takes none: a backup would
    // copy data.json, which is still the pipe.
    const backup = join(where.dataDir, 'data.json.bak');
    await writeDataFile(where.dataDir, dataFile());
    await rename(join(where.dataDir, 'data.json'), backup);
    await utimes(backup, sessionStart, sessionStart);
    const pipe = blockLoading(where);
    const started = start(where);
    const port = await listening(started.run);
    const held = fetch(url(port, '/api/state'));

    await writeFile(pipe, JSON.stringify(leftByLastRun()));
    const response = await held;

    expect(response.status).toBe(200);
    const state = StateResponseSchema.parse(await response.json());
    expect(state.openReminder).toBeNull();
    expect(instant(state.nextDueAt ?? undefined)).toBe(
      sessionStart.getTime() + 60 * MINUTE,
    );
  });

  test('the first reminder of the new session fires intervalMinutes after the start', async () => {
    const where = await folders();
    await writeDataFile(where.dataDir, leftByLastRun());
    const started = await startLoaded(where);

    await started.clock.runFor(60 * MINUTE);

    const response = await fetch(url(started.port, '/api/state'));
    const state = StateResponseSchema.parse(await response.json());
    expect(state.openReminder?.status).toBe('pending');
    expect(instant(state.openReminder?.scheduledFor)).toBe(
      sessionStart.getTime() + 60 * MINUTE,
    );
    const stored = await storedData(where);
    expect(stored.reminders).toHaveLength(4);
  });
});

// GH-4 ACs 3, 5, 7 and 16 (SPEC §5, SR-10, SR-13): the tools looked up at
// startup, the warnings they add, and the notification and sound processes of
// a running daemon. GH-49 ACs 2–5: the body click with no tab connected opens
// the browser with xdg-open, and the no-tab hint is gone (FR-9, A58, A59).
// Every program is a fake; the first reminder is due 60 min after the start,
// on a scheduler tick.

const BUNDLED_REMINDER = resolve(
  import.meta.dirname,
  '../../assets/sounds/reminder.oga',
);
// The grace period after which GH-4 showed the no-tab hint (SPEC §3.3 before
// v0.8).
const FORMER_GRACE_MS = 60_000;
// SPEC §5 (A18): every short-lived child process.
const CHILD_TIMEOUT_MS = 5_000;

describe('desktop notifications and sound (GH-4)', () => {
  async function withExercise(where: Folders): Promise<void> {
    await writeDataFile(where.dataDir, dataFile({ exercises: [exercise()] }));
  }

  // A PATH entry holding only the named tools.
  async function toolsOnly(
    where: Folders,
    ...tools: string[]
  ): Promise<string> {
    const dir = join(where.root, 'only-bin');
    await mkdir(dir, { mode: 0o700 });
    for (const tool of tools) await executable(join(dir, tool));
    return dir;
  }

  async function stateOf(port: number): Promise<StateResponse> {
    const response = await fetch(url(port, '/api/state'));
    expect(response.status).toBe(200);
    return StateResponseSchema.parse(await response.json());
  }

  async function warningCodes(port: number): Promise<string[]> {
    return (await stateOf(port)).warnings.map(({ code }) => code);
  }

  async function untilFirstFire(started: Started): Promise<void> {
    await started.clock.runFor(60 * MINUTE);
    await settle();
  }

  async function untilSounds(started: Started, count: number): Promise<void> {
    const { programs } = started;
    await programs.until(() => programs.sounds().length >= count);
  }

  test('runs notify-send and the sound player by the absolute paths found in PATH, looked up once (AC 3, SR-10)', async () => {
    const where = await folders();
    await withExercise(where);
    const started = await startLoaded(where);

    await untilFirstFire(started);
    await untilSounds(started, 1);

    const { programs } = started;
    const versionChecks = programs
      .named('notify-send')
      .filter(({ args }) => args.includes('--version'));
    expect(onlyOne(versionChecks).file).toBe(
      join(where.toolsDir, 'notify-send'),
    );
    expect(onlyOne(programs.notifications()).file).toBe(
      join(where.toolsDir, 'notify-send'),
    );
    expect(onlyOne(programs.sounds()).file).toBe(
      join(where.toolsDir, 'pw-play'),
    );
  });

  test('with every tool present the state holds no tool warning', async () => {
    const where = await folders();
    const started = await startLoaded(where);

    expect(await warningCodes(started.port)).toEqual([]);
  });

  test('a missing notify-send adds notify_send_missing; the reminder still fires with sound and no notification is attempted (AC 5)', async () => {
    const where = await folders();
    await withExercise(where);
    const toolPath = await toolsOnly(where, 'pw-play');
    const started = await startLoaded(where, { toolPath });
    expect(await warningCodes(started.port)).toEqual(['notify_send_missing']);
    expect(
      started.logger
        .messages('warn')
        .some((line) => line.includes('notify-send')),
    ).toBe(true);

    await untilFirstFire(started);
    await untilSounds(started, 1);

    expect((await stateOf(started.port)).openReminder?.status).toBe('pending');
    expect(started.programs.named('notify-send')).toEqual([]);
    expect(onlyOne(started.programs.sounds()).file).toBe(
      join(toolPath, 'pw-play'),
    );
  });

  test('a notify-send older than 0.8 adds notify_send_too_old and is never used to notify (AC 5)', async () => {
    const where = await folders();
    await withExercise(where);
    const started = await startLoaded(where, {
      programs: new FakePrograms(answersVersion('0.7.3')),
    });
    expect(await warningCodes(started.port)).toEqual(['notify_send_too_old']);

    await untilFirstFire(started);
    await untilSounds(started, 1);

    expect((await stateOf(started.port)).openReminder?.status).toBe('pending');
    expect(
      started.programs.named('notify-send').map(({ args }) => args),
    ).toEqual([['--version']]);
    expect(started.programs.sounds()).toHaveLength(1);
  });

  test('missing both sound players adds sound_player_missing; the reminder fires with its notification and no sound (AC 5)', async () => {
    const where = await folders();
    await withExercise(where);
    const toolPath = await toolsOnly(where, 'notify-send');
    const started = await startLoaded(where, { toolPath });
    expect(await warningCodes(started.port)).toEqual(['sound_player_missing']);

    await untilFirstFire(started);

    expect(started.programs.notifications()).toHaveLength(1);
    expect(started.programs.sounds()).toEqual([]);
  });

  test('an unusable sound.file adds sound_file_unusable and plays the bundled sound; the warning clears when the file plays (AC 7)', async () => {
    const where = await folders();
    await withExercise(where);
    const file = join(where.root, 'mine.oga');
    const started = await startLoaded(where, {
      config: { ...DEFAULT_CONFIG, sound: { ...DEFAULT_CONFIG.sound, file } },
    });

    await untilFirstFire(started);
    await untilSounds(started, 1);

    expect(await warningCodes(started.port)).toContain('sound_file_unusable');
    expect(onlyOne(started.programs.sounds()).args.at(-1)).toBe(
      BUNDLED_REMINDER,
    );

    await writeFile(file, 'OggS', { mode: 0o600 });
    onlyOne(started.programs.notifications()).choose('snooze');
    await settle();
    await started.clock.runFor(10 * MINUTE);
    await untilSounds(started, 2);

    expect(started.programs.sounds().map(({ args }) => args.at(-1))).toEqual([
      BUNDLED_REMINDER,
      file,
    ]);
    expect(await warningCodes(started.port)).not.toContain(
      'sound_file_unusable',
    );
  });

  test('a stop closes the open notification with SIGINT and ends every program before the daemon exits (AC 16)', async () => {
    const where = await folders();
    await withExercise(where);
    const started = await startLoaded(where);
    await untilFirstFire(started);
    await untilSounds(started, 1);
    expect(started.programs.notifications()).toHaveLength(1);

    started.process.emit('SIGTERM');
    const code = await started.run.exited;

    expect(code).toBe(0);
    expect(onlyOne(started.programs.notifications()).signals[0]).toBe('SIGINT');
    expect(
      started.programs.started
        .filter(({ ended }) => !ended)
        .map(({ name, args }) => ({ name, args })),
    ).toEqual([]);
  });

  // A tab holding GET /api/events open, read event by event.
  // `query` as it is appended to the path, `?` included.
  async function openTab(port: number, query = '') {
    const response = await fetch(url(port, `/api/events${query}`), {
      headers: { accept: 'text/event-stream' },
    });
    expect(response.status).toBe(200);
    const body: ReadableStream<Uint8Array> | null = response.body;
    if (body === null) throw new Error('the event stream has no body');
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';

    // Undefined once the daemon ended the stream.
    async function nextEvent(): Promise<
      { name: string; data: unknown } | undefined
    > {
      for (;;) {
        const end = buffered.indexOf('\n\n');
        if (end !== -1) {
          const frame = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          // A comment frame, the heartbeat.
          if (frame.startsWith(':')) continue;
          const field = (name: string) =>
            frame
              .split('\n')
              .find((line) => line.startsWith(`${name}:`))
              ?.slice(name.length + 1)
              .trim();
          const data: unknown = JSON.parse(field('data') ?? 'null');
          return { name: field('event') ?? '', data };
        }
        // The stop may close the socket before the stream's last chunk.
        const chunk = await reader.read().catch(() => undefined);
        if (chunk === undefined || chunk.done) return undefined;
        buffered += decoder.decode(chunk.value, { stream: true });
      }
    }

    // The events up to and including the first one named `last`.
    async function eventsUntil(
      last: string,
    ): Promise<{ name: string; data: unknown }[]> {
      const events = [];
      for (;;) {
        const event = await nextEvent();
        if (event === undefined) throw new Error('the event stream ended');
        events.push(event);
        if (event.name === last) return events;
      }
    }

    // Every event left until the daemon ends the stream.
    async function eventsUntilEnd(): Promise<
      { name: string; data: unknown }[]
    > {
      const events = [];
      for (;;) {
        const event = await nextEvent();
        if (event === undefined) return events;
        events.push(event);
      }
    }

    return { eventsUntil, eventsUntilEnd, close: () => reader.cancel() };
  }

  async function postEmpty(port: number, path: string): Promise<number> {
    const response = await fetch(url(port, path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    return response.status;
  }

  async function clickedWithNoTab(
    where: Folders,
    options: StartOptions = {},
  ): Promise<Started & { port: number; reminderId: string }> {
    await withExercise(where);
    const started = await startLoaded(where, options);
    await untilFirstFire(started);
    const { openReminder } = await stateOf(started.port);
    if (openReminder === null) throw new Error('no reminder fired');
    onlyOne(started.programs.notifications()).choose('default');
    await settle();
    return { ...started, reminderId: openReminder.id };
  }

  test('no notification but the reminder one is shown in the first 10 min with no tab connected (GH-49 AC 5)', async () => {
    const where = await folders();
    const started = await startLoaded(where);

    await started.clock.runFor(FORMER_GRACE_MS + 10 * MINUTE);
    await settle();

    expect(started.programs.otherNotifications()).toEqual([]);
    expect(await warningCodes(started.port)).toEqual([]);
  });

  test('a body click with no tab connected runs xdg-open by its path found in PATH, with the bound port and the short-lived timeout (GH-49 AC 2)', async () => {
    const where = await folders();
    const started = await clickedWithNoTab(where);

    const browserOpen = onlyOne(started.programs.browserOpens());
    expect(browserOpen.file).toBe(join(where.toolsDir, 'xdg-open'));
    expect(browserOpen.args).toEqual([
      `http://127.0.0.1:${String(started.port)}`,
    ]);
    expect(browserOpen.options.timeoutMs).toBe(CHILD_TIMEOUT_MS);
    expect(started.programs.otherNotifications()).toEqual([]);
    expect(await warningCodes(started.port)).toEqual([]);
  });

  test('the tab the browser opens gets the state, then openLogForm for the clicked reminder (GH-49 AC 3)', async () => {
    const where = await folders();
    const started = await clickedWithNoTab(where);
    onlyOne(started.programs.browserOpens()).end({
      kind: 'exited',
      code: 0,
      stdout: '',
    });
    await settle();

    const tab = await openTab(started.port);
    const [first] = await tab.eventsUntil('state');
    await settle();
    // A change after the connect, so the events before it are all there are.
    expect(
      await postEmpty(
        started.port,
        `/api/reminders/${started.reminderId}/snooze`,
      ),
    ).toBe(200);
    const after = await tab.eventsUntil('changed');
    await tab.close();

    expect(first?.name).toBe('state');
    expect(after[0]).toEqual({
      name: 'openLogForm',
      data: { reminderId: started.reminderId },
    });
    expect(after.filter(({ name }) => name === 'openLogForm')).toHaveLength(1);
  });

  test('an xdg-open that exits non-zero is logged, and the tab that connects gets no openLogForm (GH-49 AC 4)', async () => {
    const where = await folders();
    const started = await clickedWithNoTab(where);
    const warnLinesBefore = started.logger.messages('warn').length;
    onlyOne(started.programs.browserOpens()).end({
      kind: 'exited',
      code: 3,
      stdout: '',
    });
    await settle();

    const tab = await openTab(started.port);
    await tab.eventsUntil('state');
    await settle();
    expect(
      await postEmpty(
        started.port,
        `/api/reminders/${started.reminderId}/snooze`,
      ),
    ).toBe(200);
    const after = await tab.eventsUntil('changed');
    await tab.close();

    expect(after.filter(({ name }) => name === 'openLogForm')).toEqual([]);
    expect(started.logger.messages('warn')).toHaveLength(warnLinesBefore + 1);
    expect(started.programs.otherNotifications()).toEqual([]);
    expect(await warningCodes(started.port)).toEqual([]);
  });

  test('a missing xdg-open is logged at startup, adds no warning, and a body click starts nothing (GH-49 AC 2, A59)', async () => {
    const where = await folders();
    await withExercise(where);
    const toolPath = await toolsOnly(where, 'notify-send', 'pw-play');
    const started = await startLoaded(where, { toolPath });
    expect(
      started.logger
        .messages('warn')
        .filter((line) => line.includes('xdg-open')),
    ).toHaveLength(1);
    expect(await warningCodes(started.port)).toEqual([]);

    await untilFirstFire(started);
    onlyOne(started.programs.notifications()).choose('default');
    await settle();

    expect(started.programs.browserOpens()).toEqual([]);
    expect(started.programs.otherNotifications()).toEqual([]);
  });

  test('a stop while xdg-open runs ends it, and no timer is left on the clock (GH-49, SPEC §5 lifecycle)', async () => {
    const where = await folders();
    const started = await clickedWithNoTab(where);
    const browserOpen = onlyOne(started.programs.browserOpens());

    started.process.emit('SIGTERM');
    const code = await started.run.exited;

    expect(code).toBe(0);
    expect(browserOpen.ended).toBe(true);
    expect(started.clock.intervals()).toEqual([]);
  });

  function linesNaming(started: Started, text: string): string[] {
    return [
      ...started.logger.messages('warn'),
      ...started.logger.messages('error'),
    ].filter((line) => line.includes(text));
  }

  test('an xdg-open the stop ends with SIGINT logs no failure (GH-49 AC 4, SPEC §5 lifecycle)', async () => {
    const where = await folders();
    const started = await clickedWithNoTab(where);
    const browserOpen = onlyOne(started.programs.browserOpens());

    started.process.emit('SIGTERM');
    await started.run.exited;

    expect(browserOpen.signals).toEqual(['SIGINT']);
    expect(linesNaming(started, 'xdg-open')).toEqual([]);
  });

  test('an xdg-open the stop has to kill with SIGKILL logs no failure (GH-49 AC 4, SPEC §5 lifecycle)', async () => {
    const where = await folders();
    const started = await clickedWithNoTab(where);
    const browserOpen = onlyOne(started.programs.browserOpens());
    browserOpen.hangs = true;

    started.process.emit('SIGTERM');
    let exitedWith: number | undefined;
    void started.run.exited.then((code) => {
      exitedWith = code;
    });
    // The stop waits on the injected clock before it escalates.
    for (let ms = 0; ms < 10_000 && exitedWith === undefined; ms += 1_000) {
      await settle();
      await started.clock.runFor(1_000);
      await settle();
    }
    expect(await started.run.exited).toBe(0);

    expect(browserOpen.signals).toContain('SIGKILL');
    expect(linesNaming(started, 'xdg-open')).toEqual([]);
  });

  test('a stop with a handoff pending leaves no timer on the clock (GH-49, A58)', async () => {
    const where = await folders();
    const started = await clickedWithNoTab(where);
    onlyOne(started.programs.browserOpens()).end({
      kind: 'exited',
      code: 0,
      stdout: '',
    });
    await settle();

    started.process.emit('SIGTERM');
    await started.run.exited;

    expect(started.clock.intervals()).toEqual([]);
  });

  // GH-55: the wiring of the browser notification (FR-7, SPEC §5, A60).
  const SHOWS_NOTIFICATIONS = '?notifications=on';
  // The desktop texts of FR-7, which the browser notification repeats (A61).
  const TITLE = 'Time to move';
  const PUSH_UPS_BODY = 'Push-ups: 15 reps?\nClick to log something else.';

  async function reminderIdOf(port: number): Promise<string> {
    const { openReminder } = await stateOf(port);
    if (openReminder === null) throw new Error('no reminder fired');
    return openReminder.id;
  }

  // The browser notification events a tab got, read until the stop ended
  // its stream.
  async function notificationEventsUpToStop(
    started: Started,
    tab: Awaited<ReturnType<typeof openTab>>,
  ): Promise<{ name: string; data: unknown }[]> {
    started.process.emit('SIGTERM');
    const events = await tab.eventsUntilEnd();
    expect(await started.run.exited).toBe(0);
    return events.filter(
      ({ name }) => name === 'showNotification' || name === 'closeNotification',
    );
  }

  test('with a tab that can show notifications connected, a fire runs no notify-send, plays the sound and sends the tab showNotification (GH-55 AC 3, AC 7)', async () => {
    const where = await folders();
    await withExercise(where);
    const started = await startLoaded(where);
    const tab = await openTab(started.port, SHOWS_NOTIFICATIONS);
    await tab.eventsUntil('state');

    await untilFirstFire(started);
    await untilSounds(started, 1);
    const reminderId = await reminderIdOf(started.port);
    const events = await notificationEventsUpToStop(started, tab);

    expect(events[0]).toEqual({
      name: 'showNotification',
      data: { reminderId, title: TITLE, body: PUSH_UPS_BODY },
    });
    expect(started.programs.notifications()).toEqual([]);
    expect(started.programs.sounds()).toHaveLength(1);
  });

  test('with notify-send missing, a tab that can show notifications still gets showNotification (GH-55, SPEC §5)', async () => {
    const where = await folders();
    await withExercise(where);
    const toolPath = await toolsOnly(where, 'pw-play');
    const started = await startLoaded(where, { toolPath });
    const tab = await openTab(started.port, SHOWS_NOTIFICATIONS);
    await tab.eventsUntil('state');

    await untilFirstFire(started);
    await untilSounds(started, 1);
    const reminderId = await reminderIdOf(started.port);
    const events = await notificationEventsUpToStop(started, tab);

    expect(events[0]).toEqual({
      name: 'showNotification',
      data: { reminderId, title: TITLE, body: PUSH_UPS_BODY },
    });
  });

  test('a stop sends the tab closeNotification for the open reminder before its stream ends (GH-55 AC 6, SPEC §5)', async () => {
    const where = await folders();
    await withExercise(where);
    const started = await startLoaded(where);
    const tab = await openTab(started.port, SHOWS_NOTIFICATIONS);
    await tab.eventsUntil('state');
    await untilFirstFire(started);
    await untilSounds(started, 1);
    const reminderId = await reminderIdOf(started.port);

    const events = await notificationEventsUpToStop(started, tab);

    expect(events).toEqual([
      {
        name: 'showNotification',
        data: { reminderId, title: TITLE, body: PUSH_UPS_BODY },
      },
      { name: 'closeNotification', data: { reminderId } },
    ]);
  });

  // A tab that can show notifications and has stopped reading: the socket is
  // never read, so once the kernel buffers are full its stream cannot end.
  async function stalledTab(port: number): Promise<Socket> {
    const socket = connect(port, '127.0.0.1');
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(
      `GET /api/events${SHOWS_NOTIFICATIONS} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${String(port)}\r\n` +
        'Accept: text/event-stream\r\n\r\n',
    );
    return socket;
  }

  // More than the kernel's largest send buffer (4 MiB by default) and the
  // reader's receive buffer together.
  const STALL_BYTES = 6 * 1024 * 1024;
  const PAUSES_AT_ONCE = 50;

  // Each pause sends every tab a state event at least as long as the
  // GET /api/state body.
  async function fillStream(port: number): Promise<void> {
    const stateBytes = (await (await fetch(url(port, '/api/state'))).text())
      .length;
    const pauses = Math.ceil(STALL_BYTES / stateBytes);
    for (let sent = 0; sent < pauses; sent += PAUSES_AT_ONCE) {
      await Promise.all(
        Array.from({ length: PAUSES_AT_ONCE }, async (_, index) => {
          const response = await fetch(url(port, '/api/pause'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ minutes: 1 + ((sent + index) % 60) }),
          });
          expect(response.status).toBe(200);
          await response.arrayBuffer();
        }),
      );
    }
  }

  // Review m1: the wait for the streams' last events is bounded, so a tab
  // that reads nothing cannot hold the stop.
  test('a tab that stopped reading holds the stop no longer than STREAM_END_WAIT_MS (GH-55, SPEC §5)', async () => {
    const where = await folders();
    await withExercise(where);
    const started = await startLoaded(where);
    await untilFirstFire(started);
    const stalled = await stalledTab(started.port);
    await fillStream(started.port);

    started.process.emit('SIGTERM');
    await vi.waitFor(() => {
      expect(started.clock.intervals()).toContain(STREAM_END_WAIT_MS);
    });
    await started.clock.runFor(STREAM_END_WAIT_MS);

    expect(await started.run.exited).toBe(0);
    stalled.destroy();
  }, 30_000);
});

// GH-4 review fix round 1: B1 (no log line for a notification never shown or
// ended by the stop), B2 (a hung child is killed with SIGKILL after a bounded
// wait), B3 (no action once the stop has begun), B5 (AC 8 and AC 9 add no
// state warning). The bounded wait is timed by the injected clock.

describe('desktop programs at failure and stop (GH-4 ACs 8, 9, 13, 16)', () => {
  async function firedDaemon(
    options: StartOptions & { soundFile?: string } = {},
  ): Promise<Started & { port: number; where: Folders; reminderId: string }> {
    const where = await folders();
    await writeDataFile(where.dataDir, dataFile({ exercises: [exercise()] }));
    let config = options.config;
    if (options.soundFile !== undefined) {
      await writeFile(options.soundFile, 'OggS', { mode: 0o600 });
      config = {
        ...DEFAULT_CONFIG,
        sound: { ...DEFAULT_CONFIG.sound, file: options.soundFile },
      };
    }
    const started = await startLoaded(where, {
      ...options,
      ...(config !== undefined && { config }),
    });
    await started.clock.runFor(60 * MINUTE);
    await settle();
    const { openReminder } = await stateOf(started.port);
    if (openReminder === null) throw new Error('no reminder fired');
    return { ...started, where, reminderId: openReminder.id };
  }

  async function stateOf(port: number): Promise<StateResponse> {
    const response = await fetch(url(port, '/api/state'));
    expect(response.status).toBe(200);
    return StateResponseSchema.parse(await response.json());
  }

  async function warningCodes(port: number): Promise<string[]> {
    return (await stateOf(port)).warnings.map(({ code }) => code);
  }

  async function storedData(where: Folders): Promise<DataFile> {
    return DataFileSchema.parse(
      JSON.parse(await readFile(join(where.dataDir, 'data.json'), 'utf8')),
    );
  }

  function infoLinesNaming(started: Started, reminderId: string): string[] {
    return started.logger
      .messages('info')
      .filter((line) => line.includes(reminderId));
  }

  function soundFailureLines(started: Started): string[] {
    return [
      ...started.logger.messages('warn'),
      ...started.logger.messages('error'),
    ].filter((line) => line.includes('pw-play') || line.includes('sound'));
  }

  // After SIGTERM: moves the fake clock on in 1 s steps, up to `limitMs`,
  // while the stop waits on it; resolves to the exit code.
  async function stopWithin(
    started: Started,
    limitMs: number,
  ): Promise<number> {
    let exitedWith: number | undefined;
    void started.run.exited.then((code) => {
      exitedWith = code;
    });
    for (let ms = 0; ms < limitMs && exitedWith === undefined; ms += 1_000) {
      await settle();
      await started.clock.runFor(1_000);
      await settle();
    }
    return started.run.exited;
  }

  describe('B1: the dismissal line only for a notification that was on screen (AC 13)', () => {
    test('a dismissed notification is logged at info with the reminder id', async () => {
      const started = await firedDaemon();

      onlyOne(started.programs.notifications()).dismiss();
      await settle();

      expect(infoLinesNaming(started, started.reminderId)).toHaveLength(1);
    });

    test('with notify-send missing nothing is logged about a notification', async () => {
      const where = await folders();
      const toolPath = join(where.root, 'sound-only');
      await mkdir(toolPath, { mode: 0o700 });
      await executable(join(toolPath, 'pw-play'));
      await writeDataFile(where.dataDir, dataFile({ exercises: [exercise()] }));
      const started = await startLoaded(where, { toolPath });

      await started.clock.runFor(60 * MINUTE);
      await settle();

      const { openReminder } = await stateOf(started.port);
      expect(openReminder?.status).toBe('pending');
      expect(infoLinesNaming(started, openReminder?.id ?? '')).toEqual([]);
    });

    test('a notify-send that fails at fire is no dismissal', async () => {
      const programs = new FakePrograms((file, args) =>
        args.includes('--wait')
          ? { kind: 'exited', code: 1, stdout: '' }
          : answersVersion('0.8.3')(file, args),
      );
      const started = await firedDaemon({ programs });

      expect(infoLinesNaming(started, started.reminderId)).toEqual([]);
    });

    test('a notification and a sound ended by the stop log no dismissal and no sound failure', async () => {
      const started = await firedDaemon();
      await started.programs.until(() => started.programs.sounds().length >= 1);

      started.process.emit('SIGTERM');
      await started.run.exited;

      expect(infoLinesNaming(started, started.reminderId)).toEqual([]);
      expect(soundFailureLines(started)).toEqual([]);
    });
  });

  describe('B2: a hung child at the stop (AC 16)', () => {
    test('a notify-send that ignores SIGINT is killed with SIGKILL and the stop completes', async () => {
      const started = await firedDaemon();
      const notification = onlyOne(started.programs.notifications());
      notification.hangs = true;

      started.process.emit('SIGTERM');
      const code = await stopWithin(started, 10_000);

      expect(code).toBe(0);
      expect(notification.signals[0]).toBe('SIGINT');
      expect(notification.signals).toContain('SIGKILL');
      expect(started.programs.started.filter(({ ended }) => !ended)).toEqual(
        [],
      );
    });

    test('a hung sound player is killed with SIGKILL and the stop completes', async () => {
      const started = await firedDaemon();
      await started.programs.until(() => started.programs.sounds().length >= 1);
      const player = onlyOne(started.programs.sounds());
      player.hangs = true;

      started.process.emit('SIGTERM');
      const code = await stopWithin(started, 10_000);

      expect(code).toBe(0);
      expect(player.signals).toContain('SIGKILL');
    });

    test('a child that ends on SIGINT gets no SIGKILL', async () => {
      const started = await firedDaemon();
      const notification = onlyOne(started.programs.notifications());

      started.process.emit('SIGTERM');
      const code = await stopWithin(started, 10_000);

      expect(code).toBe(0);
      expect(notification.signals).toEqual(['SIGINT']);
    });
  });

  describe('B3: an action once the stop has begun (AC 16)', () => {
    test.each(['done', 'snooze', 'skip', 'default'])(
      '%s changes nothing',
      async (action) => {
        const started = await firedDaemon();
        const notification = onlyOne(started.programs.notifications());
        notification.hangs = true;
        const before = await storedData(started.where);

        // In the same turn as the signal: before the stop has closed anything.
        started.process.emit('SIGTERM');
        notification.choose(action);
        await stopWithin(started, 10_000);

        expect(await storedData(started.where)).toEqual(before);
        expect(started.programs.otherNotifications()).toEqual([]);
        expect(started.programs.browserOpens()).toEqual([]);
      },
    );
  });

  describe('B5: failures that add no state warning (AC 8, AC 9)', () => {
    test('a notify-send failing at fire: the reminder stays pending, the sound plays, no warning (AC 9)', async () => {
      const programs = new FakePrograms((file, args) =>
        args.includes('--wait')
          ? { kind: 'exited', code: 1, stdout: '' }
          : answersVersion('0.8.3')(file, args),
      );
      const started = await firedDaemon({ programs });
      await programs.until(() => programs.sounds().length >= 1);
      await settle();

      expect((await stateOf(started.port)).openReminder?.status).toBe(
        'pending',
      );
      expect(programs.sounds()).toHaveLength(1);
      expect(await warningCodes(started.port)).toEqual([]);
    });

    test('a sound player failing on an existing file: no warning and no retry (AC 8)', async () => {
      const programs = new FakePrograms((file, args) =>
        file.endsWith('/pw-play')
          ? { kind: 'exited', code: 1, stdout: '' }
          : answersVersion('0.8.3')(file, args),
      );
      const root = await makeTempDir();
      roots.push(root);
      const soundFile = join(root, 'mine.oga');
      const started = await firedDaemon({ programs, soundFile });
      await programs.until(() => programs.sounds().length >= 1);
      await settle();

      expect(onlyOne(programs.sounds()).args.at(-1)).toBe(soundFile);
      expect(await warningCodes(started.port)).toEqual([]);
    });
  });
});
