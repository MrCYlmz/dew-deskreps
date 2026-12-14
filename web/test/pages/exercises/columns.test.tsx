import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/App';
import {
  activeSection,
  archivedSection,
  renderExercises,
  resetRoute,
  startAt,
  wallSit,
} from '../../helpers/exercises';
import { daemonUnreachable, fakeDaemon } from '../../helpers/fakeApiClient';
import { isBefore, mainLandmark, pageColumns } from '../../helpers/pageColumns';
import {
  alertWithText,
  announcer,
  findAlertWithText,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import { localMoment, pushUps } from '../../helpers/state';

// Which part of the Exercises view goes in which column (GH-56 AC 1, 4, 6; UI
// draft §3.4): Exercises in the primary column, Archived in the secondary, the
// alerts above both, the announcer after them.

const liveUpdatesStopped =
  'Live updates stopped. Close other DeskReps tabs, then reload this page.';
const refetchFailed =
  'Couldn’t refresh the exercises. Check that DeskReps is running, then reload the page.';
const unreachableOnLoad =
  'Can’t reach the daemon. Check that DeskReps is running, then reload the page.';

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

function exercisesDaemon() {
  return fakeDaemon({ exercises: [pushUps, wallSit] });
}

describe('Exercises in two columns (GH-56 UI draft §3.4)', () => {
  it('puts Exercises in the primary column and Archived in the secondary', async () => {
    await renderExercises(exercisesDaemon());

    const { primary, secondary } = pageColumns(
      activeSection(),
      archivedSection(),
    );
    expect(Array.from(primary.children)).toEqual([activeSection()]);
    expect(Array.from(secondary.children)).toEqual([archivedSection()]);
  });

  it('shows Live updates stopped and the refresh alert above both columns', async () => {
    const daemon = exercisesDaemon();
    await renderExercises(daemon);
    daemon.api.getExercises.mockRejectedValueOnce(daemonUnreachable());
    await daemon.closeStream();
    await daemon.sendChanged('exercises');
    await findAlertWithText(refetchFailed);

    const { grid } = pageColumns(activeSection(), archivedSection());
    for (const alert of [
      alertWithText(liveUpdatesStopped),
      alertWithText(refetchFailed),
    ]) {
      expect(mainLandmark()).toContainElement(alert);
      expect(isBefore(alert, grid)).toBe(true);
    }
  });

  it('keeps the announcer after both columns', async () => {
    await renderExercises(exercisesDaemon());

    const { grid } = pageColumns(activeSection(), archivedSection());
    expect(isBefore(grid, announcer())).toBe(true);
  });

  it('adds no landmark next to the header, the views and main', async () => {
    await renderExercises(exercisesDaemon());

    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });
});

describe('Exercises before it is ready, without columns (GH-56 UI draft §3.4)', () => {
  it('shows Loading… directly in main', () => {
    const daemon = exercisesDaemon();
    daemon.api.getExercises.mockReturnValue(new Promise(() => undefined));
    startAt('#/exercises');
    render(<App api={daemon.api} />);

    expect(screen.getByText('Loading…').parentElement).toBe(mainLandmark());
  });

  it('shows the unreachable alert directly in main', async () => {
    const daemon = exercisesDaemon();
    daemon.api.getExercises.mockRejectedValue(daemonUnreachable());
    startAt('#/exercises');
    render(<App api={daemon.api} />);

    const alert = await findAlertWithText(unreachableOnLoad);
    expect(alert.parentElement).toBe(mainLandmark());
  });
});
