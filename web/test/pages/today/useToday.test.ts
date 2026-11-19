import { cleanup, renderHook, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../../../src/api/client';
import { useToday } from '../../../src/pages/today/useToday';
import {
  apiClientFailing,
  apiClientReturning,
} from '../../helpers/fakeApiClient';
import { stateWithSessionStartedAt } from '../../helpers/state';

afterEach(() => {
  cleanup();
});

describe('useToday', () => {
  it('is loading until GET /api/state answers', () => {
    const neverAnswers: ApiClient = {
      getState: () => new Promise(() => undefined),
    };

    const { result } = renderHook(() => useToday(neverAnswers));

    expect(result.current).toEqual({ status: 'loading' });
  });

  it('holds the state from GET /api/state once it arrives', async () => {
    const state = stateWithSessionStartedAt('2026-11-19T07:05:00.000Z');

    const { result } = renderHook(() => useToday(apiClientReturning(state)));

    await waitFor(() => {
      expect(result.current).toEqual({ status: 'ready', state });
    });
  });

  it('reports the daemon as unreachable when GET /api/state fails', async () => {
    const { result } = renderHook(() => useToday(apiClientFailing()));

    await waitFor(() => {
      expect(result.current).toEqual({ status: 'unreachable' });
    });
  });
});
