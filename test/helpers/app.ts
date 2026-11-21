import { chmod, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Hono } from 'hono';
import { expect } from 'vitest';

import { createApp } from '../../src/api/app.js';
import {
  ErrorBodySchema,
  StateResponseSchema,
  type ErrorCode,
  type StateResponse,
} from '../../src/api/contract.js';
import { DEFAULT_CONFIG, type Config } from '../../src/config.js';
import { createEventHub, type EventHub } from '../../src/daemon/event-hub.js';
import {
  createReminderService,
  type ReminderService,
} from '../../src/daemon/reminder-service.js';
import { DataFileSchema, type DataFile } from '../../src/domain/types.js';
import { openJsonStore } from '../../src/storage/json-store.js';
import {
  dataFile,
  makeTempDir,
  removeTempDir,
  writeDataFile,
} from './data-file.js';
import { FakeClock } from './fake-clock.js';
import { appPort, daemonRequest, ownHost } from './http.js';
import { RecordingLogger } from './recording-logger.js';

// The session every app test starts, unless it asks for another.
export const sessionStart = new Date('2026-11-19T08:00:00.000Z');

export const MINUTE = 60 * 1000;

// SPEC §3.2 defaults for the values the reminder tests rely on, set here so a
// changed default cannot move them.
export const testConfig: Config = {
  ...DEFAULT_CONFIG,
  intervalMinutes: 60,
  snoozeMinutes: 10,
};

export const ownOrigin = `http://${ownHost}`;

export interface TestAppOptions {
  data?: DataFile;
  config?: Config;
  start?: Date;
  staticRoot?: string;
  // Replaces service calls, e.g. with one that fails the way no test data can.
  reminders?: (service: ReminderService) => ReminderService;
}

export interface SendOptions {
  method?: string;
  // Sent as JSON; a string is sent as it is.
  body?: unknown;
  headers?: Record<string, string>;
}

export interface TestApp {
  app: Hono;
  clock: FakeClock;
  reminders: ReminderService;
  logger: RecordingLogger;
  events: EventHub;
  dataDir: string;
  setConfig: (config: Config) => void;
  // A write from the UI's own origin, the way the browser sends it.
  send: (path: string, options?: SendOptions) => Promise<Response>;
  state: () => Promise<StateResponse>;
  stored: () => Promise<DataFile>;
  storedText: () => Promise<string>;
  makeReadOnly: () => Promise<void>;
  makeWritable: () => Promise<void>;
  close: () => Promise<void>;
}

// A daemon's app and reminder service on a temporary data folder and a fake
// clock: no real time and no real home directory (AC 25).
export async function openTestApp(
  options: TestAppOptions = {},
): Promise<TestApp> {
  const dataDir = await makeTempDir();
  await writeDataFile(dataDir, options.data ?? dataFile());
  const clock = new FakeClock(options.start ?? sessionStart);
  const repository = await openJsonStore({ dataDir, clock });
  let config = options.config ?? testConfig;
  // Created when the daemon starts, which the no-tab grace period counts
  // from (FR-9).
  const events = createEventHub({ clock });
  const reminders = createReminderService({
    repository,
    clock,
    config: () => config,
    startedAt: clock.now(),
    events,
  });
  const logger = new RecordingLogger();
  const app = createApp({
    port: () => appPort,
    repository,
    reminders: options.reminders?.(reminders) ?? reminders,
    events,
    config: () => config,
    logger,
    ...(options.staticRoot !== undefined && {
      staticRoot: options.staticRoot,
    }),
  });

  async function send(
    path: string,
    { method = 'GET', body, headers = {} }: SendOptions = {},
  ): Promise<Response> {
    const writes = method !== 'GET' && method !== 'HEAD';
    const encoded =
      body === undefined
        ? undefined
        : new TextEncoder().encode(
            typeof body === 'string' ? body : JSON.stringify(body),
          );
    return app.request(
      daemonRequest(path, {
        method,
        headers: {
          ...(writes && {
            'content-type': 'application/json',
            origin: ownOrigin,
            'sec-fetch-site': 'same-origin',
          }),
          ...headers,
        },
        ...(encoded !== undefined && { body: encoded }),
      }),
    );
  }

  async function storedText(): Promise<string> {
    return readFile(join(dataDir, 'data.json'), 'utf8');
  }

  return {
    app,
    clock,
    reminders,
    logger,
    events,
    dataDir,
    setConfig(next) {
      config = next;
    },
    send,
    async state() {
      const response = await send('/api/state');
      expect(response.status).toBe(200);
      return StateResponseSchema.parse(await response.json());
    },
    async stored() {
      return DataFileSchema.parse(JSON.parse(await storedText()));
    },
    storedText,
    async makeReadOnly() {
      await chmod(dataDir, 0o500);
    },
    async makeWritable() {
      await chmod(dataDir, 0o700);
    },
    close: () => removeTempDir(dataDir),
  };
}

export async function expectError(
  response: Response,
  status: number,
  code: ErrorCode,
): Promise<string> {
  expect(response.status).toBe(status);
  const body = ErrorBodySchema.parse(await response.json());
  expect(body.error.code).toBe(code);
  return body.error.message;
}

export function minutesAfter(time: Date | string, minutes: number): Date {
  return new Date(new Date(time).getTime() + minutes * MINUTE);
}

// Timestamps compared as instants: the spec fixes UTC ending in Z, not the
// number of fraction digits.
export function instant(timestamp: string | undefined): number | undefined {
  return timestamp === undefined ? undefined : Date.parse(timestamp);
}

// The UTC timestamp of a local wall-clock time, so local-date tests hold in
// any time zone the tests run in.
export function localTime(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
): string {
  return new Date(year, month - 1, day, hours, minutes).toISOString();
}
