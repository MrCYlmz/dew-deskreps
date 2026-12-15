import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/App';
import {
  pullUps,
  resetRoute,
  squats,
  startAt,
  wallSit,
} from '../../helpers/exercises';
import { daemonUnreachable, fakeDaemon } from '../../helpers/fakeApiClient';
import { isBefore, mainLandmark, pageColumns } from '../../helpers/pageColumns';
import { alertWithText, findAlertWithText } from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import { localMoment, plank, pushUps } from '../../helpers/state';
import { fourExercisesStats, statsWith } from '../../helpers/stats';
import {
  lastThirtyDaysSection,
  liveUpdatesStopped,
  nothingLoggedYet,
  renderStats,
  statsRefreshFailed,
  statsUnreachableOnLoad,
  totalsSection,
} from '../../helpers/statsView';

// Which part of the Stats view goes in which column (GH-11 UI draft round 2,
// §3.1, §3.2, §4; Q14, Q15): Totals in the primary column, Last 30 days in the
// secondary, the page alerts above both; loading and unreachable without
// columns; the empty state in the primary column.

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

function fourDaemon() {
  return fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats });
}

describe('Stats in two columns (UI draft §3.1, Q14)', () => {
  it('puts Totals in the primary column and Last 30 days in the secondary', async () => {
    await renderStats(fourDaemon());

    const { primary, secondary } = pageColumns(
      totalsSection(),
      lastThirtyDaysSection(),
    );
    expect(Array.from(primary.children)).toEqual([totalsSection()]);
    expect(Array.from(secondary.children)).toEqual([lastThirtyDaysSection()]);
  });

  it('shows Live updates stopped and the refresh alert above both columns', async () => {
    const daemon = fourDaemon();
    await renderStats(daemon);
    daemon.api.getStats.mockRejectedValueOnce(daemonUnreachable());
    await daemon.closeStream();
    await daemon.sendChanged('entries');
    await findAlertWithText(statsRefreshFailed);

    const { grid } = pageColumns(totalsSection(), lastThirtyDaysSection());
    for (const alert of [
      alertWithText(liveUpdatesStopped),
      alertWithText(statsRefreshFailed),
    ]) {
      expect(mainLandmark()).toContainElement(alert);
      expect(isBefore(alert, grid)).toBe(true);
    }
  });

  it('adds no landmark next to the header, the views and main', async () => {
    await renderStats(fourDaemon());

    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });
});

describe('Stats with nothing logged, in the primary column (UI draft §3.2, Q15)', () => {
  it('puts Totals with the empty line in the primary column and leaves the secondary empty', async () => {
    await renderStats(
      fakeDaemon({ exercises: loggedFour, stats: statsWith({ totals: [] }) }),
    );

    const primary = totalsSection().parentElement;
    const grid = primary?.parentElement;
    if (!primary || !grid) throw new Error('Totals sits in no columns');
    const columns = Array.from(grid.children);
    expect(columns).toHaveLength(2);
    expect(columns[0]).toBe(primary);
    expect(Array.from(primary.children)).toEqual([totalsSection()]);
    expect(totalsSection()).toHaveTextContent(nothingLoggedYet);
    expect(columns[1]?.childElementCount).toBe(0);
    expect(columns[1]?.textContent).toBe('');
    expect(mainLandmark()).toContainElement(grid);
  });

  it('shows Live updates stopped above the columns in the empty state', async () => {
    const daemon = fakeDaemon({
      exercises: loggedFour,
      stats: statsWith({ totals: [] }),
    });
    await renderStats(daemon);
    await daemon.closeStream();

    const alert = await findAlertWithText(liveUpdatesStopped);
    const grid = totalsSection().parentElement?.parentElement;
    if (!grid) throw new Error('Totals sits in no columns');
    expect(isBefore(alert, grid)).toBe(true);
  });
});

describe('Stats before it is ready, without columns (UI draft §3.2)', () => {
  it('shows Loading… directly in main', () => {
    const daemon = fourDaemon();
    daemon.api.getStats.mockReturnValue(new Promise<never>(() => undefined));
    startAt('#/stats');
    render(<App api={daemon.api} />);

    expect(screen.getByText('Loading…').parentElement).toBe(mainLandmark());
  });

  it('shows the unreachable alert directly in main', async () => {
    const daemon = fourDaemon();
    daemon.api.getStats.mockRejectedValue(daemonUnreachable());
    startAt('#/stats');
    render(<App api={daemon.api} />);

    const alert = await findAlertWithText(statsUnreachableOnLoad);
    expect(alert.parentElement).toBe(mainLandmark());
  });
});
