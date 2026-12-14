import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatsResponse } from '../../../../src/api/contract';
import {
  pullUps,
  renderExercises,
  resetRoute,
  squats,
  wallSit,
} from '../../helpers/exercises';
import { deferred, fakeDaemon } from '../../helpers/fakeApiClient';
import { findLogForm, logFields } from '../../helpers/logForm';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  OPEN_REMINDER_ID,
  localMoment,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from '../../helpers/state';
import { fourExercisesStats } from '../../helpers/stats';
import { renderStats } from '../../helpers/statsView';

// The Stats view in the navigation, at #/stats (GH-11 AC 5; UI draft §3.1,
// §5).

const loggedFour = [pushUps, plank, pullUps, wallSit, squats];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(10, 5));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  resetRoute();
  vi.useRealTimers();
});

function link(name: string): HTMLElement {
  return within(screen.getByRole('navigation', { name: 'Views' })).getByRole(
    'link',
    { name },
  );
}

function totalsHeadingShown(): HTMLElement | null {
  return screen.queryByRole('heading', { level: 2, name: 'Totals' });
}

function fourDaemon() {
  return fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats });
}

describe('Stats in the navigation (AC 5, UI draft §3.1)', () => {
  it('shows the Stats view with Stats current for #/stats', async () => {
    await renderStats(fourDaemon());

    expect(link('Stats')).toHaveAttribute('aria-current', 'page');
    expect(link('Today')).not.toHaveAttribute('aria-current');
    expect(link('Exercises')).not.toHaveAttribute('aria-current');
    expect(
      screen.getByRole('heading', { level: 1, name: 'DeskReps' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Session started at /)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Exercises' }),
    ).not.toBeInTheDocument();
  });

  it('switches to Stats from its link on Today and keeps focus on the link', async () => {
    const user = userEvent.setup();
    await renderToday(fourDaemon());

    await user.click(link('Stats'));

    expect(
      await screen.findByRole('table', { name: 'Totals' }),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe('#/stats');
    expect(link('Stats')).toHaveFocus();
    expect(link('Stats')).toHaveAttribute('aria-current', 'page');
  });

  it('switches to Stats from its link on Exercises and keeps focus on the link', async () => {
    const user = userEvent.setup();
    await renderExercises(fourDaemon());

    await user.click(link('Stats'));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Totals' }),
    ).toBeInTheDocument();
    expect(link('Stats')).toHaveFocus();
  });

  it('switches back to Today from Stats and keeps focus on the link', async () => {
    const user = userEvent.setup();
    await renderStats(fourDaemon());

    await user.click(link('Today'));

    expect(await screen.findByText(/^Session started at /)).toBeInTheDocument();
    expect(totalsHeadingShown()).not.toBeInTheDocument();
    expect(link('Today')).toHaveFocus();
  });

  it('follows the hash to and from #/stats, as back and forward do', async () => {
    await renderToday(fourDaemon());

    window.location.hash = '#/stats';
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Totals' }),
    ).toBeInTheDocument();

    window.location.hash = '#/exercises';
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Exercises' }),
    ).toBeInTheDocument();
    expect(totalsHeadingShown()).not.toBeInTheDocument();
  });

  it('fetches the stats again and shows Loading… each time the view opens', async () => {
    const user = userEvent.setup();
    const daemon = fourDaemon();
    await renderStats(daemon);
    await user.click(link('Today'));
    await screen.findByText(/^Session started at /);
    const calls = daemon.api.getStats.mock.calls.length;
    const reopened = deferred<StatsResponse>();
    daemon.api.getStats.mockReturnValueOnce(reopened.promise);

    await user.click(link('Stats'));

    expect(await screen.findByText('Loading…')).toBeInTheDocument();
    expect(daemon.api.getStats).toHaveBeenCalledTimes(calls + 1);
    reopened.resolve(fourExercisesStats);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Totals' }),
    ).toBeInTheDocument();
  });

  it('keeps one event subscription across Stats and the other views', async () => {
    const user = userEvent.setup();
    const daemon = fourDaemon();
    await renderStats(daemon);

    await user.click(link('Exercises'));
    await screen.findByRole('heading', { level: 2, name: 'Exercises' });
    await user.click(link('Stats'));
    await screen.findByRole('heading', { level: 2, name: 'Totals' });

    expect(daemon.api.subscribe).toHaveBeenCalledOnce();
  });

  it('puts the three links first in the tab order on Stats', async () => {
    const user = userEvent.setup();
    await renderStats(fourDaemon());

    await user.tab();
    expect(link('Today')).toHaveFocus();
    await user.tab();
    expect(link('Exercises')).toHaveFocus();
    await user.tab();
    expect(link('Stats')).toHaveFocus();
  });
});

describe('openLogForm on the Stats view (UI draft §3.1, GH-23 Q15)', () => {
  it('switches the tab to Today and opens the form there, with focus on Exercise', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
      exercises: loggedFour,
      stats: fourExercisesStats,
    });
    await renderStats(daemon);

    await daemon.sendOpenLogForm(OPEN_REMINDER_ID);

    const form = await findLogForm('Log for the 10:00 reminder');
    expect(window.location.hash).toBe('#/');
    expect(totalsHeadingShown()).not.toBeInTheDocument();
    await waitFor(() => {
      expect(logFields(form).exercise()).toHaveFocus();
    });
  });
});
