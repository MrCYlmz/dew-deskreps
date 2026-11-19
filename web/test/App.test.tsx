import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../src/api/client';
import { App } from '../src/App';
import { apiClientFailing, apiClientReturning } from './helpers/fakeApiClient';
import { isoFromLocalTime, stateWithSessionStartedAt } from './helpers/state';

afterEach(() => {
  cleanup();
});

describe('App', () => {
  it('shows the loading line until GET /api/state answers', () => {
    const neverAnswers: ApiClient = {
      getState: () => new Promise(() => undefined),
    };

    render(<App api={neverAnswers} />);

    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByText(/session started at/i)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the session start from GET /api/state on the Today page', async () => {
    const state = stateWithSessionStartedAt(isoFromLocalTime(9, 41));

    render(<App api={apiClientReturning(state)} />);

    expect(
      screen.getByRole('heading', { level: 1, name: 'DeskReps' }),
    ).toBeTruthy();
    expect(await screen.findByText('Session started at 09:41')).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
  });

  it('shows the unreachable-daemon message when GET /api/state fails', async () => {
    render(<App api={apiClientFailing()} />);

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /can['’]t reach the daemon/i,
    );
    expect(screen.queryByText(/session started at/i)).toBeNull();
    expect(screen.queryByText('Loading…')).toBeNull();
  });
});
