import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExercisesResponse } from '../../src/api/contract';
import { App } from '../src/App';
import {
  answerUnreadable,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from './helpers/fakeApiClient';
import { renderExercises, resetRoute, startAt } from './helpers/exercises';
import { findAlertWithText } from './helpers/queries';
import {
  faviconHref,
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from './helpers/renderToday';
import { localMoment, pushUps, reminderWith, stateWith } from './helpers/state';

// The navigation between the Today and Exercises views, by hash route
// (GH-6 AC 8; decisions.md; UI draft §2, open questions 1–3).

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

function views(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Views' });
}

function link(name: string): HTMLElement {
  return within(views()).getByRole('link', { name });
}

function exercisesHeading() {
  return screen.queryByRole('heading', { level: 2, name: 'Exercises' });
}

describe('Views navigation (AC 8)', () => {
  // GH-11 AC 5, UI draft §3.1: Stats is the third link.
  it('links Today to #/, Exercises to #/exercises and Stats to #/stats, in that order', async () => {
    await renderToday(fakeDaemon());

    const links = within(views()).getAllByRole('link');
    expect(links.map((each) => each.textContent.trim())).toEqual([
      'Today',
      'Exercises',
      'Stats',
    ]);
    expect(link('Today')).toHaveAttribute('href', '#/');
    expect(link('Exercises')).toHaveAttribute('href', '#/exercises');
    expect(link('Stats')).toHaveAttribute('href', '#/stats');
  });

  it.each([
    { route: 'no hash', hash: '' },
    { route: '#/', hash: '#/' },
    { route: 'an unknown hash', hash: '#/history' },
  ])('shows Today with Today current for $route', async ({ hash }) => {
    startAt(hash);
    render(<App api={fakeDaemon().api} />);

    expect(await screen.findByText(/^Session started at /)).toBeInTheDocument();
    expect(link('Today')).toHaveAttribute('aria-current', 'page');
    expect(link('Exercises')).not.toHaveAttribute('aria-current');
    expect(exercisesHeading()).not.toBeInTheDocument();
  });

  it('shows the Exercises view with Exercises current for #/exercises', async () => {
    await renderExercises(fakeDaemon());

    expect(link('Exercises')).toHaveAttribute('aria-current', 'page');
    expect(link('Today')).not.toHaveAttribute('aria-current');
    expect(
      screen.queryByRole('heading', { name: 'Next reminder at 10:45' }),
    ).not.toBeInTheDocument();
  });

  it('switches to Exercises from its link and keeps focus on the link', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());

    await user.click(link('Exercises'));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Exercises' }),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe('#/exercises');
    expect(link('Exercises')).toHaveFocus();
    expect(link('Exercises')).toHaveAttribute('aria-current', 'page');
  });

  it('switches back to Today from its link and keeps focus on the link', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon());

    await user.click(link('Today'));

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Next reminder at 10:45',
      }),
    ).toBeInTheDocument();
    expect(exercisesHeading()).not.toBeInTheDocument();
    expect(link('Today')).toHaveFocus();
  });

  it('follows the hash when it changes, as back and forward do', async () => {
    await renderToday(fakeDaemon());

    window.location.hash = '#/exercises';
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Exercises' }),
    ).toBeInTheDocument();

    window.location.hash = '#/';
    await waitFor(() => {
      expect(exercisesHeading()).not.toBeInTheDocument();
    });
    expect(await screen.findByText(/^Session started at /)).toBeInTheDocument();
  });

  it('fetches the exercises again and shows Loading… each time the view opens', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);
    await user.click(link('Today'));
    await screen.findByText(/^Session started at /);
    const calls = daemon.api.getExercises.mock.calls.length;
    const reopened = deferred<ExercisesResponse>();
    daemon.api.getExercises.mockReturnValueOnce(reopened.promise);

    await user.click(link('Exercises'));

    expect(await screen.findByText('Loading…')).toBeInTheDocument();
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(calls + 1);
    reopened.resolve({ exercises: [pushUps] });
    expect(
      await screen.findByRole('button', { name: 'Edit, Push-ups' }),
    ).toBeInTheDocument();
  });

  it('puts the three links first in the tab order on Today', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());

    await user.tab();
    expect(link('Today')).toHaveFocus();
    await user.tab();
    expect(link('Exercises')).toHaveFocus();
    await user.tab();
    expect(link('Stats')).toHaveFocus();
  });
});

describe('One event stream for the whole app (UI draft §2)', () => {
  it('keeps one subscription across view changes', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);

    await user.click(link('Exercises'));
    await screen.findByRole('heading', { level: 2, name: 'Exercises' });
    await user.click(link('Today'));
    await screen.findByText(/^Session started at /);

    expect(daemon.api.subscribe).toHaveBeenCalledOnce();
  });

  it('keeps showing live updates stopped after switching views', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    await daemon.closeStream();

    await user.click(link('Exercises'));
    await screen.findByRole('heading', { level: 2, name: 'Exercises' });

    expect(
      await findAlertWithText(
        'Live updates stopped. Close other DeskReps tabs, then reload this page.',
      ),
    ).toBeInTheDocument();
  });
});

describe('Tab title and favicon on the Exercises view (UI draft open question 2)', () => {
  const pending = stateWith({
    openReminder: reminderWith({}),
    nextDueAt: null,
  });

  it('shows the pending title and icon while a reminder is pending', async () => {
    await renderExercises(fakeDaemon({ state: pending }));

    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });

  it('follows a state event that opens a reminder while the view is open', async () => {
    const daemon = fakeDaemon();
    await renderExercises(daemon);
    expect(document.title).toBe('DeskReps');

    await daemon.sendState(pending);

    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });

  // decisions.md, gap 2.
  it.each([
    { failure: 'cannot be reached', error: daemonUnreachable() },
    {
      failure: 'answers with a body that breaks the contract',
      error: answerUnreadable(),
    },
  ])(
    'shows the list, the plain title and icon and no error when the state $failure',
    async ({ error }) => {
      const daemon = fakeDaemon({ state: pending, exercises: [pushUps] });
      daemon.api.getState.mockRejectedValue(error);

      await renderExercises(daemon);

      expect(
        await screen.findByRole('button', { name: 'Edit, Push-ups' }),
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(daemon.api.getState).toHaveBeenCalled();
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(document.title).toBe('DeskReps');
      expect(faviconHref()).toBe('/favicon.svg');
    },
  );

  it('goes back to the plain title and icon when the reminder closes', async () => {
    const daemon = fakeDaemon({ state: pending });
    await renderExercises(daemon);
    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });

    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(document.title).toBe('DeskReps');
    });
    expect(faviconHref()).toBe('/favicon.svg');
  });
});
