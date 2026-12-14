import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExercisesResponse } from '../../../../src/api/contract';
import { App } from '../../../src/App';
import {
  pullUps,
  resetRoute,
  squats,
  startAt,
  wallSit,
} from '../../helpers/exercises';
import {
  answerUnreadable,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  alertTexts,
  findAlertWithText,
  byWholeText,
} from '../../helpers/queries';
import {
  faviconHref,
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import {
  PUSH_UPS_ID,
  exerciseWith,
  localMoment,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from '../../helpers/state';
import {
  fourExercisesStats,
  plankTotals,
  pushUpsTotals,
  statsWith,
  totalsWith,
} from '../../helpers/stats';
import {
  liveUpdatesStopped,
  nothingLoggedYet,
  queryLastThirtyDaysHeading,
  queryTotalsTable,
  renderStats,
  statsUnreachableOnLoad,
  totalsHeading,
  totalsRows,
  totalsSection,
  totalsTable,
} from '../../helpers/statsView';

// The Stats view's states and its totals table (GH-11 AC 2, 3, 5; UI draft
// §3.1–§3.3, §6).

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

function statsLink(): HTMLElement {
  return within(screen.getByRole('navigation', { name: 'Views' })).getByRole(
    'link',
    { name: 'Stats' },
  );
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('Stats view loading (AC 5, UI draft §3.2)', () => {
  it.each([
    { waitingOn: 'the stats', read: 'getStats' },
    { waitingOn: 'the exercises', read: 'getExercises' },
  ] as const)(
    'shows the header with Stats current and Loading… while $waitingOn are still out',
    async ({ read }) => {
      const daemon = fakeDaemon({
        exercises: loggedFour,
        stats: fourExercisesStats,
      });
      // Never answers; `never` fits the return type of either read.
      daemon.api[read].mockReturnValue(new Promise<never>(() => undefined));

      startAt('#/stats');
      render(<App api={daemon.api} />);
      await waitFor(() => {
        expect(daemon.api[read]).toHaveBeenCalled();
      });
      await settle();

      expect(screen.getByText('Loading…')).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { level: 1, name: 'DeskReps' }),
      ).toBeInTheDocument();
      expect(statsLink()).toHaveAttribute('aria-current', 'page');
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Totals' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('asks for the stats and the exercises once each on load', async () => {
    const daemon = fakeDaemon({
      exercises: loggedFour,
      stats: fourExercisesStats,
    });

    await renderStats(daemon);

    expect(daemon.api.getStats).toHaveBeenCalledOnce();
    expect(daemon.api.getExercises).toHaveBeenCalledOnce();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it.each([
    {
      read: 'getStats',
      failure: 'cannot be reached',
      error: daemonUnreachable(),
    },
    {
      read: 'getStats',
      failure: 'answers with a body that breaks the contract',
      error: answerUnreadable(),
    },
    {
      read: 'getExercises',
      failure: 'cannot be reached',
      error: daemonUnreachable(),
    },
    {
      read: 'getExercises',
      failure: 'answers with a body that breaks the contract',
      error: answerUnreadable(),
    },
  ] as const)(
    'shows the unreachable message under the header with Stats current when $read $failure on load',
    async ({ read, error }) => {
      const daemon = fakeDaemon({
        exercises: loggedFour,
        stats: fourExercisesStats,
      });
      daemon.api[read].mockRejectedValue(error);

      startAt('#/stats');
      render(<App api={daemon.api} />);

      expect(
        await findAlertWithText(statsUnreachableOnLoad),
      ).toBeInTheDocument();
      expect(statsLink()).toHaveAttribute('aria-current', 'page');
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Totals' }),
      ).not.toBeInTheDocument();
    },
  );

  it.each([
    { failure: 'cannot be reached', error: daemonUnreachable() },
    {
      failure: 'answers with a body that breaks the contract',
      error: answerUnreadable(),
    },
  ])(
    'shows the stats, the plain title and icon and no error when the state $failure',
    async ({ error }) => {
      const daemon = fakeDaemon({
        state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
        exercises: loggedFour,
        stats: fourExercisesStats,
      });
      daemon.api.getState.mockRejectedValue(error);

      await renderStats(daemon);
      await waitFor(() => {
        expect(daemon.api.getState).toHaveBeenCalled();
      });
      await settle();

      expect(totalsTable()).toBeInTheDocument();
      expect(alertTexts()).toEqual([]);
      expect(document.title).toBe('DeskReps');
      expect(faviconHref()).toBe('/favicon.svg');
    },
  );

  it('shows the stats while the state is still out', async () => {
    const daemon = fakeDaemon({
      exercises: loggedFour,
      stats: fourExercisesStats,
    });
    daemon.api.getState.mockReturnValue(new Promise(() => undefined));

    await renderStats(daemon);

    expect(totalsTable()).toBeInTheDocument();
  });

  it('shows the live updates stopped alert while the view is still loading', async () => {
    const daemon = fakeDaemon();
    daemon.api.getStats.mockReturnValue(new Promise(() => undefined));
    startAt('#/stats');
    render(<App api={daemon.api} />);
    await waitFor(() => {
      expect(daemon.api.subscribe).toHaveBeenCalled();
    });

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('shows the live updates stopped alert next to the unreachable message', async () => {
    const daemon = fakeDaemon();
    daemon.api.getStats.mockRejectedValue(daemonUnreachable());
    startAt('#/stats');
    render(<App api={daemon.api} />);
    await findAlertWithText(statsUnreachableOnLoad);

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(alertTexts()).toContain(statsUnreachableOnLoad);
  });
});

describe('Stats view with nothing logged (AC 5, UI draft §3.2)', () => {
  it('shows the Totals heading and the empty line, with no table and no Last 30 days', async () => {
    const daemon = fakeDaemon({
      exercises: loggedFour,
      stats: statsWith({ totals: [] }),
    });

    await renderStats(daemon);

    expect(totalsHeading()).toBeInTheDocument();
    expect(screen.getByText(byWholeText(nothingLoggedYet))).toBeInTheDocument();
    expect(totalsSection()).toHaveTextContent(nothingLoggedYet);
    expect(queryTotalsTable()).not.toBeInTheDocument();
    expect(queryLastThirtyDaysHeading()).not.toBeInTheDocument();
    expect(alertTexts()).toEqual([]);
  });
});

describe('Totals table (AC 2, 3, 5, UI draft §3.3)', () => {
  it('shows the intro line about weeks', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    expect(totalsSection()).toHaveTextContent('Weeks start on Monday.');
  });

  it('has the five column headers in order', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    const headers = screen
      .getAllByRole('columnheader')
      .filter((header) => totalsTable().contains(header))
      .map((header) => header.textContent.trim());
    expect(headers).toEqual([
      'Exercise',
      'Today',
      'This week',
      'This month',
      'All time',
    ]);
  });

  it('shows one row per logged exercise by name, archived and disabled ones included, with the unit under the name and today, week, month and all time', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    expect(totalsRows()).toEqual([
      ['Plank seconds', '45', '135', '195', '600'],
      ['Pull-ups reps', '0', '1', '1', '1'],
      ['Push-ups reps', '20', '45', '165', '1250'],
      ['Wall sit Archived seconds', '0', '0', '0', '300'],
    ]);
  });

  it('gives each row an exercise row header', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    const rowHeaders = screen
      .getAllByRole('rowheader')
      .filter((header) => totalsTable().contains(header));
    expect(rowHeaders).toHaveLength(4);
  });

  it('leaves out an exercise that was never logged', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    expect(totalsTable()).not.toHaveTextContent('Squats');
  });

  it('marks a disabled exercise with nothing', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    expect(totalsTable()).not.toHaveTextContent('Disabled');
  });

  it('sorts by name case-insensitively, whatever order the daemon sends', async () => {
    const abWheelId = '1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5';
    await renderStats(
      fakeDaemon({
        exercises: [
          pushUps,
          plank,
          exerciseWith({ id: abWheelId, name: 'ab wheel' }),
        ],
        stats: statsWith({
          totals: [
            pushUpsTotals,
            plankTotals,
            totalsWith(abWheelId, 3, 3, 3, 3),
          ],
        }),
      }),
    );

    expect(totalsRows().map(([name]) => name)).toEqual([
      'ab wheel reps',
      'Plank seconds',
      'Push-ups reps',
    ]);
  });

  it('shows an exercise missing from the loaded exercises as Unknown exercise, with no unit and no tag', async () => {
    await renderStats(
      fakeDaemon({
        exercises: [plank],
        stats: statsWith({ totals: [pushUpsTotals, plankTotals] }),
      }),
    );

    expect(totalsRows()).toEqual([
      ['Plank seconds', '45', '135', '195', '600'],
      ['Unknown exercise', '20', '45', '165', '1250'],
    ]);
  });

  it('shows the plain digits of large amounts, with no grouping', async () => {
    await renderStats(
      fakeDaemon({
        exercises: [pushUps],
        stats: statsWith({
          totals: [totalsWith(PUSH_UPS_ID, 1250, 12500, 125000, 1250000)],
        }),
      }),
    );

    expect(totalsRows()).toEqual([
      ['Push-ups reps', '1250', '12500', '125000', '1250000'],
    ]);
  });

  it('shows the totals table and Last 30 days below one another, Totals first', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    const lastThirtyDays = screen.getByRole('heading', {
      level: 2,
      name: 'Last 30 days',
    });
    expect(
      totalsHeading().compareDocumentPosition(lastThirtyDays) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('is no live region and holds no focusable element', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
    );

    expect(totalsSection().closest('[aria-live]')).toBeNull();
    expect(totalsSection().querySelector('[aria-live]')).toBeNull();
    expect(
      totalsTable().querySelector('a, button, input, select, [tabindex]'),
    ).toBeNull();
  });
});

describe('Data shows as text only on Stats (UI draft §6)', () => {
  const markup = '<img src="x" onerror="window.pwned = true">';

  it('renders an exercise name with markup as text in the table, the chart heading and the day table', async () => {
    await renderStats(
      fakeDaemon({
        exercises: [exerciseWith({ name: markup })],
        stats: statsWith({
          totals: [pushUpsTotals],
          amounts: { [PUSH_UPS_ID]: Array.from({ length: 30 }, () => 1) },
        }),
      }),
    );

    expect(totalsRows()[0]?.[0]).toBe(`${markup} reps`);
    expect(
      screen.getByRole('heading', { level: 3, name: markup }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('table', { name: `${markup}, last 30 days` }),
    ).toBeInTheDocument();
    expect(document.querySelector('main img')).toBeNull();
  });
});

describe('Tab title and favicon on the Stats view (UI draft §3.1)', () => {
  const pending = stateWith({
    openReminder: reminderWith({}),
    nextDueAt: null,
  });

  it('shows the pending title and icon while a reminder is pending', async () => {
    await renderStats(
      fakeDaemon({
        state: pending,
        exercises: loggedFour,
        stats: fourExercisesStats,
      }),
    );

    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });

  it('follows state events that open and close a reminder', async () => {
    const daemon = fakeDaemon({
      exercises: loggedFour,
      stats: fourExercisesStats,
    });
    await renderStats(daemon);
    expect(document.title).toBe('DeskReps');

    await daemon.sendState(pending);
    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');

    await daemon.sendState(stateWith({}));
    await waitFor(() => {
      expect(document.title).toBe('DeskReps');
    });
    expect(faviconHref()).toBe('/favicon.svg');
  });

  it('shows no reminder card on Stats while a reminder is pending', async () => {
    await renderStats(
      fakeDaemon({
        state: pending,
        exercises: loggedFour,
        stats: fourExercisesStats,
      }),
    );

    expect(
      screen.queryByRole('heading', { name: 'Time to move' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Done' }),
    ).not.toBeInTheDocument();
  });
});

describe('Stats view load answers that arrive late (UI draft §3.2)', () => {
  it('shows the view only once both the stats and the exercises are in', async () => {
    const daemon = fakeDaemon({
      exercises: [pushUps, plank],
      stats: statsWith({ totals: [pushUpsTotals, plankTotals] }),
    });
    const exercises = deferred<ExercisesResponse>();
    daemon.api.getExercises.mockReturnValueOnce(exercises.promise);
    startAt('#/stats');
    render(<App api={daemon.api} />);
    await waitFor(() => {
      expect(daemon.api.getStats).toHaveBeenCalled();
    });
    await settle();

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(queryTotalsTable()).not.toBeInTheDocument();

    await act(() => {
      exercises.resolve({ exercises: [pushUps, plank] });
    });

    await waitFor(() => {
      expect(totalsRows()).toEqual([
        ['Plank seconds', '45', '135', '195', '600'],
        ['Push-ups reps', '20', '45', '165', '1250'],
      ]);
    });
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });
});
