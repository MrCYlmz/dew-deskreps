import { describe, expect, test } from 'vitest';
import { z } from 'zod';

import { createApp } from '../../src/api/app.js';
import { StateResponseSchema } from '../../src/api/contract.js';

const startedAt = new Date('2026-11-19T08:15:00.000Z');

// Playbook API conventions: errors are `{ error: { code, message } }`.
const ErrorBodySchema = z.strictObject({
  error: z.strictObject({
    code: z.string().min(1),
    message: z.string().min(1),
  }),
});

describe('GET /api/state', () => {
  test('answers 200 with a body that matches the contract', async () => {
    const app = createApp({ startedAt });

    const response = await app.request('/api/state');

    expect(response.status).toBe(200);
    expect(StateResponseSchema.safeParse(await response.json()).success).toBe(
      true,
    );
  });

  test('reports the session start time', async () => {
    const app = createApp({ startedAt });

    const response = await app.request('/api/state');
    const state = StateResponseSchema.parse(await response.json());

    expect(new Date(state.session.startedAt)).toEqual(startedAt);
  });

  test('has no pending reminder, no next due time and no meeting yet', async () => {
    const app = createApp({ startedAt });

    const response = await app.request('/api/state');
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
      const app = createApp({ startedAt });

      const response = await app.request(path);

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
