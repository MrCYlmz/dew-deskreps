import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { createApp } from '../../src/api/app.js';
import { StateResponseSchema } from '../../src/api/contract.js';
import { appPort, daemonRequest, ErrorBodySchema } from '../helpers/http.js';

const startedAt = new Date('2026-11-19T08:15:00.000Z');

describe('GET /api/state', () => {
  test('answers 200 with a body that matches the contract', async () => {
    const app = createApp({ startedAt, port: () => appPort });

    const response = await app.request(daemonRequest('/api/state'));

    expect(response.status).toBe(200);
    expect(StateResponseSchema.safeParse(await response.json()).success).toBe(
      true,
    );
  });

  test('reports the session start time', async () => {
    const app = createApp({ startedAt, port: () => appPort });

    const response = await app.request(daemonRequest('/api/state'));
    const state = StateResponseSchema.parse(await response.json());

    expect(new Date(state.session.startedAt)).toEqual(startedAt);
  });

  test('has no pending reminder, no next due time and no meeting yet', async () => {
    const app = createApp({ startedAt, port: () => appPort });

    const response = await app.request(daemonRequest('/api/state'));
    const state = StateResponseSchema.parse(await response.json());

    expect(state.pendingReminder).toBeNull();
    expect(state.nextDueAt).toBeNull();
    expect(state.meeting).toEqual({ inMeeting: false });
  });
});

describe('unknown API routes', () => {
  test.each(['/api/does-not-exist', '/api/state/extra', '/api/'])(
    '%s answers 404 with the error shape',
    async (path) => {
      const app = createApp({ startedAt, port: () => appPort });

      const response = await app.request(daemonRequest(path));

      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toMatch(
        /^application\/json/,
      );
      expect(ErrorBodySchema.safeParse(await response.json()).success).toBe(
        true,
      );
    },
  );
});

// AC 6: in production the app serves the built UI (web/dist/) at `/`.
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
    const app = createApp({
      startedAt,
      port: () => appPort,
      staticRoot: webDist,
    });

    const response = await app.request(daemonRequest('/'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/html/);
    expect(await response.text()).toContain('DeskReps built UI');
  });

  test('built assets are served as JavaScript', async () => {
    const app = createApp({
      startedAt,
      port: () => appPort,
      staticRoot: webDist,
    });

    const response = await app.request(daemonRequest('/assets/index.js'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(
      /^(text|application)\/javascript/,
    );
    expect(await response.text()).toBe('export {};');
  });

  test('the API still answers next to the built UI', async () => {
    const app = createApp({
      startedAt,
      port: () => appPort,
      staticRoot: webDist,
    });

    const state = await app.request(daemonRequest('/api/state'));
    const unknown = await app.request(daemonRequest('/api/does-not-exist'));

    expect(state.status).toBe(200);
    expect(StateResponseSchema.safeParse(await state.json()).success).toBe(
      true,
    );
    expect(unknown.status).toBe(404);
    expect(ErrorBodySchema.safeParse(await unknown.json()).success).toBe(true);
  });
});
