import { act, cleanup, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ExercisesResponse,
  StatsResponse,
} from '../../../../src/api/contract';
import { pullUps, resetRoute, squats, wallSit } from '../../helpers/exercises';
import {
  answerUnreadable,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  alertTexts,
  alertWithText,
  findAlertWithText,
  byWholeText,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import {
  PLANK_ID,
  PULL_UPS_ID,
  PUSH_UPS_ID,
  exerciseWith,
  localMoment,
  plank,
  pushUps,
  stateWith,
} from '../../helpers/state';
import {
  amountsAt,
  fourExercisesStats,
  plankDays,
  plankTotals,
  pullUpsDays,
  pullUpsTotals,
  pushUpsDays,
  pushUpsTotals,
  statsWith,
  totalsWith,
  wallSitTotals,
} from '../../helpers/stats';
import {
  chartHeadingTexts,
  dayTableRows,
  daysDisclosure,
  daysSummary,
  lastThirtyDaysHeading,
  lastThirtyDaysSection,
  liveUpdatesStopped,
  nothingLoggedYet,
  renderStats,
  statsRefreshFailed,
  totalsHeading,
  totalsRows,
} from '../../helpers/statsView';

// The Stats view follows changes made elsewhere (GH-11 AC 6; UI draft §3.2,
// §3.6, §5).

const loggedFour = [pushUps, plank, pullUps, wallSit, squats];

const pushUpsRow = ['Push-ups reps', '20', '45', '165', '1250'];
const pushUpsRowAfterLog = ['Push-ups reps', '35', '60', '180', '1265'];

// The daemon after 15 more push-ups logged today.
const afterLog = statsWith({
  totals: [
    wallSitTotals,
    totalsWith(PUSH_UPS_ID, 35, 60, 180, 1265),
    plankTotals,
    pullUpsTotals,
  ],
  amounts: {
    [PUSH_UPS_ID]: amountsAt({ 5: 1, 12: 60, 20: 60, 27: 25, 29: 35 }),
    [PLANK_ID]: plankDays,
    [PULL_UPS_ID]: pullUpsDays,
  },
});

function pushUpsTotalsRow(): string[] | undefined {
  return totalsRows().find(([name]) => name?.startsWith('Push-ups'));
}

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

function fourDaemon() {
  return fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats });
}

describe('Stats refetch on changes (AC 6, UI draft §3.2)', () => {
  it('fetches the stats and the exercises again on changed: entries and shows the new numbers', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    daemon.stats = afterLog;
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(pushUpsTotalsRow()).toEqual(pushUpsRowAfterLog);
    });
    expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    expect(dayTableRows('Push-ups')[30]).toEqual(['Thu 19 Nov (today)', '35']);
  });

  it('fetches both again on changed: exercises and shows a rename in the row, the chart heading and the day table', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    daemon.exercises = [
      exerciseWith({ name: 'Knee push-ups' }),
      plank,
      pullUps,
      wallSit,
      squats,
    ];
    await daemon.sendChanged('exercises');

    await waitFor(() => {
      expect(totalsRows().map(([name]) => name)).toEqual([
        'Knee push-ups reps',
        'Plank seconds',
        'Pull-ups reps',
        'Wall sit Archived seconds',
      ]);
    });
    expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    expect(chartHeadingTexts()).toEqual([
      'Knee push-ups',
      'Plank',
      'Pull-ups',
      'Wall sit Archived',
    ]);
    expect(daysSummary('Knee push-ups').textContent).toBe(
      'Days as a table, Knee push-ups',
    );
    expect(
      screen.getByRole('table', { name: 'Knee push-ups, last 30 days' }),
    ).toBeInTheDocument();
  });

  it('marks an exercise archived elsewhere on changed: exercises', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    daemon.exercises = [
      pushUps,
      exerciseWith({
        id: PLANK_ID,
        name: 'Plank',
        unit: 'seconds',
        active: false,
      }),
      pullUps,
      wallSit,
      squats,
    ];
    await daemon.sendChanged('exercises');

    await waitFor(() => {
      expect(totalsRows()[0]).toEqual([
        'Plank Archived seconds',
        '45',
        '135',
        '195',
        '600',
      ]);
    });
    expect(chartHeadingTexts()[0]).toBe('Plank Archived');
  });

  it('fetches both again after the stream reconnects', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    daemon.stats = afterLog;
    await daemon.reconnectStream();

    await waitFor(() => {
      expect(pushUpsTotalsRow()).toEqual(pushUpsRowAfterLog);
    });
    expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    expect(alertTexts()).toEqual([]);
  });

  it('keeps the view on screen with no loading line while a refetch is out', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    daemon.api.getStats.mockReturnValueOnce(new Promise(() => undefined));

    await daemon.sendChanged('entries');
    await waitFor(() => {
      expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    });

    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    expect(pushUpsTotalsRow()).toEqual(pushUpsRow);
  });

  it('shows the empty state once the last entry is gone', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    daemon.stats = statsWith({ totals: [] });
    await daemon.sendChanged('entries');

    expect(
      await screen.findByText(byWholeText(nothingLoggedYet)),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('table', { name: 'Totals' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Last 30 days' }),
    ).not.toBeInTheDocument();
  });

  it('shows the first exercise logged after an empty start', async () => {
    const daemon = fakeDaemon({
      exercises: loggedFour,
      stats: statsWith({ totals: [] }),
    });
    await renderStats(daemon);

    daemon.stats = statsWith({
      totals: [totalsWith(PUSH_UPS_ID, 15, 15, 15, 15)],
      amounts: { [PUSH_UPS_ID]: amountsAt({ 29: 15 }) },
    });
    await daemon.sendChanged('exercises');

    await waitFor(() => {
      expect(totalsRows()).toEqual([['Push-ups reps', '15', '15', '15', '15']]);
    });
    expect(screen.queryByText(nothingLoggedYet)).not.toBeInTheDocument();
  });
});

describe('Stats refetch answers (AC 6, UI draft §3.2)', () => {
  it('shows the refetch that started later, dropping an older one still running', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    const older = deferred<StatsResponse>();
    const newer = deferred<StatsResponse>();
    daemon.api.getStats
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    await daemon.sendChanged('entries');
    await daemon.sendChanged('entries');
    await act(() => {
      newer.resolve(afterLog);
    });
    await waitFor(() => {
      expect(pushUpsTotalsRow()).toEqual(pushUpsRowAfterLog);
    });
    await act(() => {
      older.resolve(fourExercisesStats);
    });

    expect(pushUpsTotalsRow()).toEqual(pushUpsRowAfterLog);
  });

  it('replaces what it shows only once both answers of a refetch are in', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    const exercises = deferred<ExercisesResponse>();
    daemon.api.getExercises.mockReturnValueOnce(exercises.promise);
    daemon.stats = afterLog;

    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(pushUpsTotalsRow()).toEqual(pushUpsRow);

    await act(() => {
      exercises.resolve({
        exercises: [
          exerciseWith({ name: 'Knee push-ups' }),
          plank,
          pullUps,
          wallSit,
        ],
      });
    });

    await waitFor(() => {
      expect(totalsRows()[0]).toEqual([
        'Knee push-ups reps',
        '35',
        '60',
        '180',
        '1265',
      ]);
    });
  });

  it.each([
    {
      read: 'getStats',
      case: 'cannot reach the daemon',
      error: daemonUnreachable(),
    },
    {
      read: 'getStats',
      case: 'gets an answer that breaks the contract',
      error: answerUnreadable(),
    },
    {
      read: 'getExercises',
      case: 'cannot reach the daemon',
      error: daemonUnreachable(),
    },
    {
      read: 'getExercises',
      case: 'gets an answer that breaks the contract',
      error: answerUnreadable(),
    },
  ] as const)(
    'keeps the last stats with one alert when $read $case on a refetch, until one succeeds',
    async ({ read, error }) => {
      const daemon = fourDaemon();
      await renderStats(daemon);
      daemon.stats = afterLog;
      daemon.api[read].mockRejectedValueOnce(error);
      daemon.api[read].mockRejectedValueOnce(daemonUnreachable());

      await daemon.sendChanged('entries');
      expect(await findAlertWithText(statsRefreshFailed)).toBeInTheDocument();
      await daemon.sendChanged('entries');
      await waitFor(() => {
        expect(daemon.api[read]).toHaveBeenCalledTimes(3);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(alertWithText(statsRefreshFailed)).toBeInTheDocument();
      expect(pushUpsTotalsRow()).toEqual(pushUpsRow);
      expect(chartHeadingTexts()).toEqual([
        'Plank',
        'Pull-ups',
        'Push-ups',
        'Wall sit Archived',
      ]);

      await daemon.sendChanged('entries');
      await waitFor(() => {
        expect(alertTexts()).not.toContain(statsRefreshFailed);
      });
      expect(pushUpsTotalsRow()).toEqual(pushUpsRowAfterLog);
    },
  );

  it('places the refetch alert at the top of main, before Totals', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    daemon.api.getStats.mockRejectedValueOnce(daemonUnreachable());

    await daemon.sendChanged('entries');

    const alert = await findAlertWithText(statsRefreshFailed);
    expect(alert.closest('main')).not.toBeNull();
    expect(
      alert.compareDocumentPosition(totalsHeading()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('Stats after local midnight (AC 6, UI draft §3.2, §3.6)', () => {
  // The daemon's 30 days on Fri 20 Nov: everything moved one day back.
  const nextDay = statsWith({
    to: '2026-11-20',
    totals: [wallSitTotals, pushUpsTotals, plankTotals, pullUpsTotals],
    amounts: {
      [PUSH_UPS_ID]: [...pushUpsDays.slice(1), 0],
      [PLANK_ID]: [...plankDays.slice(1), 0],
      [PULL_UPS_ID]: [...pullUpsDays.slice(1), 0],
    },
  });

  it('fetches both again on the first state after local midnight and shows the new 30 days', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fourDaemon();
    await renderStats(daemon);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    daemon.stats = nextDay;
    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(lastThirtyDaysSection()).toHaveTextContent(
        '22 Oct to 20 Nov. Each bar is one day; today is the last.',
      );
    });
    expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    const days = dayTableRows('Push-ups').slice(1);
    expect(days[0]).toEqual(['Thu 22 Oct', '0']);
    expect(days[28]).toEqual(['Thu 19 Nov', '20']);
    expect(days[29]).toEqual(['Fri 20 Nov (today)', '0']);
  });

  it('fetches again for a state after a sleep across midnight', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    vi.setSystemTime(new Date(2026, 10, 22, 9, 0));
    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    });
  });

  it('does not fetch again for a state on the same local date', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    vi.setSystemTime(localMoment(10, 6));
    await daemon.sendState(stateWith({}));
    await act(async () => {
      await Promise.resolve();
    });

    expect(daemon.api.getStats).toHaveBeenCalledOnce();
    expect(daemon.api.getExercises).toHaveBeenCalledOnce();
  });

  it('fetches for a new date only once, not on every later state of that date', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fourDaemon();
    await renderStats(daemon);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    daemon.stats = nextDay;
    await daemon.sendState(stateWith({}));
    await waitFor(() => {
      expect(lastThirtyDaysSection()).toHaveTextContent('22 Oct to 20 Nov.');
    });
    vi.setSystemTime(new Date(2026, 10, 20, 0, 2));
    await daemon.sendState(stateWith({}));
    await act(async () => {
      await Promise.resolve();
    });

    expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
  });

  // Review round 1, minor 2: the shown `daily.to` still differs, so the next
  // state asks again (UI draft §3.2).
  it('asks again on the next state of the new date when the new-day refetch failed', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fourDaemon();
    await renderStats(daemon);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    daemon.stats = nextDay;
    daemon.api.getStats.mockRejectedValueOnce(daemonUnreachable());
    await daemon.sendState(stateWith({}));
    expect(await findAlertWithText(statsRefreshFailed)).toBeInTheDocument();
    expect(lastThirtyDaysSection()).toHaveTextContent('21 Oct to 19 Nov.');

    vi.setSystemTime(new Date(2026, 10, 20, 0, 2));
    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(lastThirtyDaysSection()).toHaveTextContent('22 Oct to 20 Nov.');
    });
    expect(daemon.api.getStats).toHaveBeenCalledTimes(3);
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(3);
    expect(alertTexts()).not.toContain(statsRefreshFailed);
  });

  // Review round 2 minor (decisions.md): a daemon in another time zone may
  // still answer the old date; one answered refetch per browser date.
  it('asks once per browser date when the daemon answers an older date', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fourDaemon();
    await renderStats(daemon);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(stateWith({}));
    await waitFor(() => {
      expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    for (const minutes of [2, 3, 4]) {
      vi.setSystemTime(new Date(2026, 10, 20, 0, minutes));
      await daemon.sendState(stateWith({}));
    }
    await act(async () => {
      await Promise.resolve();
    });

    expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    expect(lastThirtyDaysSection()).toHaveTextContent('21 Oct to 19 Nov.');

    vi.setSystemTime(new Date(2026, 10, 21, 0, 1));
    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(daemon.api.getStats).toHaveBeenCalledTimes(3);
    });
  });

  // decisions.md: the first load counts as the answered request for its
  // browser date.
  it('asks no more on that browser date when the first load already answers an older date', async () => {
    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    const daemon = fourDaemon();
    await renderStats(daemon);
    await waitFor(() => {
      expect(daemon.api.getState).toHaveBeenCalled();
    });

    for (const minutes of [2, 3]) {
      vi.setSystemTime(new Date(2026, 10, 20, 0, minutes));
      await daemon.sendState(stateWith({}));
    }
    await act(async () => {
      await Promise.resolve();
    });

    expect(daemon.api.getStats).toHaveBeenCalledOnce();
    expect(daemon.api.getExercises).toHaveBeenCalledOnce();
    expect(lastThirtyDaysSection()).toHaveTextContent('21 Oct to 19 Nov.');

    vi.setSystemTime(new Date(2026, 10, 21, 0, 1));
    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    });
  });

  it('asks no more while the new-day refetch is still out', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fourDaemon();
    await renderStats(daemon);
    const newDay = deferred<StatsResponse>();
    daemon.api.getStats.mockReturnValueOnce(newDay.promise);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(stateWith({}));
    vi.setSystemTime(new Date(2026, 10, 20, 0, 2));
    await daemon.sendState(stateWith({}));
    await act(async () => {
      await Promise.resolve();
    });

    expect(daemon.api.getStats).toHaveBeenCalledTimes(2);
    await act(() => {
      newDay.resolve(nextDay);
    });
    await waitFor(() => {
      expect(lastThirtyDaysSection()).toHaveTextContent('22 Oct to 20 Nov.');
    });
  });

  it('keeps an open day table open across the new day', async () => {
    const user = userEvent.setup();
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fourDaemon();
    await renderStats(daemon);
    await user.click(daysSummary('Push-ups'));

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    daemon.stats = nextDay;
    await daemon.sendState(stateWith({}));
    await waitFor(() => {
      expect(dayTableRows('Push-ups')[30]).toEqual(['Fri 20 Nov (today)', '0']);
    });

    expect(daysDisclosure('Push-ups').open).toBe(true);
  });
});

describe('Stats when the event stream stops (UI draft §3.2)', () => {
  it('shows the live updates stopped alert and keeps the stats', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(pushUpsTotalsRow()).toEqual(pushUpsRow);
  });

  it('shows the live updates stopped alert in the empty state', async () => {
    const daemon = fakeDaemon({ stats: statsWith({ totals: [] }) });
    await renderStats(daemon);

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(screen.getByText(byWholeText(nothingLoggedYet))).toBeInTheDocument();
  });
});

describe('Open day tables and focus across a refetch (UI draft §3.5, §3.6, §5)', () => {
  it('keeps an open day table open, and its summary focused, after a refetch', async () => {
    const user = userEvent.setup();
    const daemon = fourDaemon();
    await renderStats(daemon);
    await user.click(daysSummary('Push-ups'));
    expect(daysSummary('Push-ups')).toHaveFocus();

    daemon.stats = afterLog;
    await daemon.sendChanged('entries');
    await waitFor(() => {
      expect(pushUpsTotalsRow()).toEqual(pushUpsRowAfterLog);
    });

    expect(daysDisclosure('Push-ups').open).toBe(true);
    expect(daysDisclosure('Plank').open).toBe(false);
    expect(daysSummary('Push-ups')).toHaveFocus();
  });

  it('moves focus to the next exercise’s summary when the focused one leaves', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    await act(() => {
      daysSummary('Plank').focus();
    });

    daemon.stats = statsWith({
      totals: [pushUpsTotals, pullUpsTotals],
      amounts: { [PUSH_UPS_ID]: pushUpsDays, [PULL_UPS_ID]: pullUpsDays },
    });
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(chartHeadingTexts()).toEqual(['Pull-ups', 'Push-ups']);
    });
    await waitFor(() => {
      expect(daysSummary('Pull-ups')).toHaveFocus();
    });
  });

  it('moves focus to the previous exercise’s summary when the last one leaves', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    await act(() => {
      daysSummary('Push-ups').focus();
    });

    daemon.stats = statsWith({
      totals: [plankTotals, pullUpsTotals],
      amounts: { [PLANK_ID]: plankDays, [PULL_UPS_ID]: pullUpsDays },
    });
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(chartHeadingTexts()).toEqual(['Plank', 'Pull-ups']);
    });
    await waitFor(() => {
      expect(daysSummary('Pull-ups')).toHaveFocus();
    });
  });

  it('moves focus to the Last 30 days heading when no summary is left', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    await act(() => {
      daysSummary('Pull-ups').focus();
    });

    daemon.stats = statsWith({ totals: [wallSitTotals] });
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(chartHeadingTexts()).toEqual(['Wall sit Archived']);
    });
    await waitFor(() => {
      expect(lastThirtyDaysHeading()).toHaveFocus();
    });
  });

  it('moves focus to the Totals heading when the view turns empty', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    await act(() => {
      daysSummary('Push-ups').focus();
    });

    daemon.stats = statsWith({ totals: [] });
    await daemon.sendChanged('entries');

    await screen.findByText(byWholeText(nothingLoggedYet));
    await waitFor(() => {
      expect(totalsHeading()).toHaveFocus();
    });
    expect(totalsHeading()).toHaveAttribute('tabindex', '-1');
  });

  it('leaves focus alone when an exercise it is not in leaves', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    await act(() => {
      daysSummary('Push-ups').focus();
    });

    daemon.stats = statsWith({
      totals: [pushUpsTotals, pullUpsTotals],
      amounts: { [PUSH_UPS_ID]: pushUpsDays, [PULL_UPS_ID]: pullUpsDays },
    });
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(chartHeadingTexts()).toEqual(['Pull-ups', 'Push-ups']);
    });
    expect(daysSummary('Push-ups')).toHaveFocus();
  });
});
