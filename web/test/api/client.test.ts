import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../../src/api/client';
import { stateWithSessionStartedAt } from '../helpers/state';

const state = stateWithSessionStartedAt('2026-11-19T07:05:00.000Z');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createApiClient().getState', () => {
  it('requests GET /api/state and resolves with the state body', async () => {
    const fetchState = vi.fn(() => Promise.resolve(Response.json(state)));
    vi.stubGlobal('fetch', fetchState);

    await expect(createApiClient().getState()).resolves.toEqual(state);
    expect(fetchState).toHaveBeenCalledOnce();
    const [url, init] = fetchState.mock.calls[0] as unknown as [
      string,
      RequestInit | undefined,
    ];
    expect(url).toBe('/api/state');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('rejects when the daemon answers with an error status', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        Response.json(
          { error: { code: 'internal', message: 'boom' } },
          { status: 500 },
        ),
      ),
    );

    await expect(createApiClient().getState()).rejects.toThrow();
  });

  it('rejects when the daemon is unreachable', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.reject(new TypeError('Failed to fetch')),
    );

    await expect(createApiClient().getState()).rejects.toThrow();
  });
});
