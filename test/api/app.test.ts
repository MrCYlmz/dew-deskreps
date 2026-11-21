import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { StateResponseSchema } from '../../src/api/contract.js';
import {
  expectError,
  minutesAfter,
  openTestApp,
  sessionStart,
  type TestApp,
} from '../helpers/app.js';
import { StorageError } from '../../src/storage/errors.js';
import { dataFile, exercise } from '../helpers/data-file.js';
import { hasControlCharacter } from '../helpers/text.js';

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(staticRoot?: string): Promise<TestApp> {
  harness = await openTestApp({
    data: dataFile({ exercises: [exercise()] }),
    ...(staticRoot !== undefined && { staticRoot }),
  });
  return harness;
}

describe('unknown API routes (AC 26)', () => {
  test.each(['/api/does-not-exist', '/api/state/extra', '/api/'])(
    'GET %s answers 404 not_found in the contract error shape',
    async (path) => {
      const app = await open();

      const response = await app.send(path);

      expect(response.headers.get('content-type')).toMatch(
        /^application\/json/,
      );
      await expectError(response, 404, 'not_found');
    },
  );

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    '%s to an unknown /api route answers 404 not_found after passing the security checks',
    async (method) => {
      const app = await open();

      await expectError(
        await app.send('/api/does-not-exist', { method, body: {} }),
        404,
        'not_found',
      );
    },
  );

  // A57, SPEC §8: the path arrives decoded, so a message that names it must
  // not carry newline, ESC or CSI to a terminal.
  test.each(['/api/x%0Ay%1B%5B31m', '/api/%07%7F', '/api/x%C2%9B31m'])(
    'GET %s answers 404 not_found with a message free of control characters',
    async (path) => {
      const app = await open();

      const message = await expectError(await app.send(path), 404, 'not_found');

      expect(hasControlCharacter(message)).toBe(false);
    },
  );

  test('a write to an unknown /api route from a foreign origin is refused by the security checks first', async () => {
    const app = await open();

    await expectError(
      await app.send('/api/does-not-exist', {
        method: 'POST',
        body: {},
        headers: { origin: 'http://evil.example' },
      }),
      403,
      'forbidden_origin',
    );
  });

  test.each([
    ['PUT', '/api/state'],
    ['DELETE', '/api/entries'],
    ['POST', '/api/exercises'],
    ['PUT', '/api/config'],
  ])(
    '%s %s, a method the route does not have, answers 404 not_found',
    async (method, path) => {
      const app = await open();

      await expectError(
        await app.send(path, { method, body: {} }),
        404,
        'not_found',
      );
    },
  );
});

// SR-3: a navigation or a prefetch must never act on a reminder.
describe('GET and HEAD never change state (AC 22)', () => {
  const firstDue = minutesAfter(sessionStart, 60);

  test.each(['GET', 'HEAD'])(
    '%s on every GET route leaves the data file and the state as they were',
    async (method) => {
      const app = await open();
      // The first reminder is due but no tick ran, so a request that ticked
      // or wrote would show in the state or the data file.
      app.clock.set(minutesAfter(firstDue, 10));
      const before = await app.storedText();
      const stateBefore = await app.state();
      const getPaths = app.app.routes
        .filter((route) => route.method === 'GET')
        .map((route) => route.path)
        .filter((path) => path.startsWith('/api/') && !path.includes('*'));
      expect(getPaths).toEqual(
        expect.arrayContaining([
          '/api/state',
          '/api/config',
          '/api/exercises',
          '/api/entries',
          '/api/reminders',
        ]),
      );

      for (const path of getPaths) {
        const response = await app.send(path, { method });
        expect(response.status, `${method} ${path}`).toBe(200);
      }

      expect(await app.storedText()).toBe(before);
      expect(await app.state()).toEqual(stateBefore);
      expect(stateBefore.openReminder).toBeNull();
    },
  );

  test.each(['done', 'snooze', 'skip'])(
    'GET and HEAD on the %s route answer 404 and leave the reminder open',
    async (action) => {
      const app = await open();
      app.clock.set(firstDue);
      await app.reminders.tick();
      const fired = (await app.state()).openReminder;
      if (fired === null) throw new Error('no reminder fired');
      const before = await app.storedText();

      for (const method of ['GET', 'HEAD']) {
        const response = await app.send(
          `/api/reminders/${fired.id}/${action}`,
          { method },
        );
        expect(response.status, method).toBe(404);
      }

      expect(await app.storedText()).toBe(before);
      expect((await app.state()).openReminder).toEqual(fired);
    },
  );
});

// AC 6 of GH-1: in production the app serves the built UI (web/dist/) at `/`.
describe('built UI', () => {
  let webDist: string;

  beforeEach(async () => {
    webDist = await mkdtemp(join(tmpdir(), 'deskreps-web-dist-'));
    await writeFile(
      join(webDist, 'index.html'),
      '<!doctype html><title>DeskReps built UI</title>',
    );
    await mkdir(join(webDist, 'assets'));
    await writeFile(join(webDist, 'assets', 'index.js'), 'export {};');
  });

  afterEach(async () => {
    await rm(webDist, { recursive: true, force: true });
  });

  test('/ answers with index.html from the static root', async () => {
    const app = await open(webDist);

    const response = await app.send('/');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/html/);
    expect(await response.text()).toContain('DeskReps built UI');
  });

  test('built assets are served as JavaScript', async () => {
    const app = await open(webDist);

    const response = await app.send('/assets/index.js');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(
      /^(text|application)\/javascript/,
    );
    expect(await response.text()).toBe('export {};');
  });

  test('the API still answers next to the built UI', async () => {
    const app = await open(webDist);

    const state = await app.send('/api/state');
    const unknown = await app.send('/api/does-not-exist');

    expect(state.status).toBe(200);
    expect(StateResponseSchema.safeParse(await state.json()).success).toBe(
      true,
    );
    await expectError(unknown, 404, 'not_found');
  });
});

// Decision fix round 1 (security L3, backend F2): an internal error logs the
// route pattern, never the request path, and the message of the project's own
// errors only, otherwise just the error name (SR-19, A57).
describe('internal errors in the log', () => {
  async function openFailingSkip(error: Error): Promise<TestApp> {
    harness = await openTestApp({
      data: dataFile({ exercises: [exercise()] }),
      reminders: (service) => ({
        ...service,
        skip: () => Promise.reject(error),
      }),
    });
    return harness;
  }

  function skip(app: TestApp, reminderId: string): Promise<Response> {
    return app.send(`/api/reminders/${reminderId}/skip`, {
      method: 'POST',
      body: {},
    });
  }

  test('an internal error logs the route pattern, never the request path', async () => {
    const app = await openFailingSkip(new TypeError('failed'));
    const reminderId = randomUUID();

    await expectError(await skip(app, reminderId), 500, 'internal_error');

    const errors = app.logger.messages('error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('/api/reminders/:id/skip');
    expect(errors[0]).not.toContain(reminderId);
  });

  test('an error of another class is logged by its name, never its message', async () => {
    const app = await openFailingSkip(new TypeError('quoted-input-4c1d'));

    await expectError(await skip(app, randomUUID()), 500, 'internal_error');

    const errors = app.logger.messages('error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('TypeError');
    expect(errors[0]).not.toContain('quoted-input-4c1d');
  });

  test("the project's own storage error is logged with its message", async () => {
    const message = 'writing /tmp/deskreps/data.json failed: disk full';
    const app = await openFailingSkip(
      new StorageError('storage_error', message),
    );

    expect((await skip(app, randomUUID())).status).toBe(500);

    const errors = app.logger.messages('error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(message);
  });
});
