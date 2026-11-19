import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { TodayPage } from '../../../src/pages/today/TodayPage';
import {
  isoFromLocalTime,
  stateWithSessionStartedAt,
} from '../../helpers/state';

const unreachableMessage = /can['’]t reach the daemon/i;

afterEach(() => {
  cleanup();
});

describe('TodayPage', () => {
  it('shows the DeskReps header', () => {
    render(<TodayPage viewModel={{ status: 'loading' }} />);

    expect(
      screen.getByRole('heading', { level: 1, name: 'DeskReps' }),
    ).toBeTruthy();
  });

  it('shows when the session started, in local 24-hour time', () => {
    const state = stateWithSessionStartedAt(isoFromLocalTime(14, 7));

    render(<TodayPage viewModel={{ status: 'ready', state }} />);

    expect(screen.getByText('Session started at 14:07')).toBeTruthy();
    expect(screen.queryByText(unreachableMessage)).toBeNull();
  });

  it('shows that it cannot reach the daemon instead of the session line', () => {
    render(<TodayPage viewModel={{ status: 'unreachable' }} />);

    expect(screen.getByRole('alert').textContent).toMatch(unreachableMessage);
    expect(screen.queryByText(/session started at/i)).toBeNull();
  });

  it('shows neither the session line nor the error while loading', () => {
    render(<TodayPage viewModel={{ status: 'loading' }} />);

    expect(screen.queryByText(/session started at/i)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
