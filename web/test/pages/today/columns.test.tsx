import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/App';
import { entriesRefreshFailed, entriesSection } from '../../helpers/entries';
import {
  daemonUnreachable,
  fakeDaemon,
  type FakeDaemon,
} from '../../helpers/fakeApiClient';
import { manualLogButton } from '../../helpers/logForm';
import {
  inDomOrder,
  isBefore,
  mainLandmark,
  pageColumns,
} from '../../helpers/pageColumns';
import {
  alertWithText,
  announcer,
  cardRegion,
  findAlertWithText,
  missedSection,
  pauseSection,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

// Which part of the Today view goes in which column (GH-56 AC 1, 3, 4, 6; UI
// draft §3.3, §9.3): the card place, Log and Pause reminders in the primary
// column, Missed today and Today’s entries in the secondary, the page alerts
// and warnings above both, the announcer after them.

const liveUpdatesStopped =
  'Live updates stopped. Close other DeskReps tabs, then reload this page.';
const unreachableOnLoad =
  'Can’t reach the daemon. Check that DeskReps is running, then reload the page.';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(11, 0));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  vi.useRealTimers();
});

function pendingWithMissed(): FakeDaemon {
  return fakeDaemon({
    state: stateWith({
      openReminder: reminderWith({}),
      nextDueAt: null,
      warnings: [
        {
          code: 'storage_write_failed',
          message: 'The data file could not be written',
        },
      ],
    }),
    missed: [missedReminderWith({})],
  });
}

function warningsSection(): HTMLElement {
  const heading = screen.getByRole('heading', { level: 2, name: 'Warnings' });
  const section = heading.closest('section');
  if (!section) throw new Error('“Warnings” is in no <section>');
  return section;
}

function todayColumns(cardPlace: HTMLElement) {
  return pageColumns(cardPlace, missedSection());
}

describe('Today in two columns (GH-56 UI draft §3.3)', () => {
  it('puts the card place, Log and Pause reminders in the primary column, in that order', async () => {
    await renderToday(pendingWithMissed());

    const card = cardRegion('Time to move');
    const { primary } = todayColumns(card);
    const log = manualLogButton();
    const pause = pauseSection();
    expect(primary).toContainElement(log);
    expect(primary).toContainElement(pause);
    expect(inDomOrder([card, log, pause])).toBe(true);
  });

  it('puts Missed today and then Today’s entries in the secondary column', async () => {
    await renderToday(pendingWithMissed());

    const { secondary } = todayColumns(cardRegion('Time to move'));
    const missed = missedSection();
    const entries = entriesSection();
    expect(secondary).toContainElement(entries);
    expect(inDomOrder([missed, entries])).toBe(true);
  });

  it('shows the pending reminder first in the primary column (AC 3)', async () => {
    await renderToday(pendingWithMissed());

    const card = cardRegion('Time to move');
    const { primary } = todayColumns(card);
    expect(primary.firstElementChild).toContainElement(card);
  });

  it('starts the primary column with the next reminder while none is open', async () => {
    await renderToday(fakeDaemon());

    const next = cardRegion('Next reminder at 10:45');
    const { primary } = todayColumns(next);
    expect(primary.firstElementChild).toContainElement(next);
  });

  it('keeps Log and Pause reminders in the primary column while paused', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          nextDueAt: null,
          pause: { until: isoFromLocalTime(12, 30) },
        }),
      }),
    );

    const log = manualLogButton();
    const { primary } = todayColumns(log);
    expect(primary).toContainElement(pauseSection());
    expect(screen.getByText('Paused until 12:30')).toBeInTheDocument();
  });

  it('shows the page alerts and the warnings above both columns', async () => {
    const daemon = pendingWithMissed();
    await renderToday(daemon);
    daemon.api.getEntries.mockRejectedValueOnce(daemonUnreachable());
    await daemon.closeStream();
    await daemon.sendChanged('entries');
    await findAlertWithText(entriesRefreshFailed);

    const { grid } = todayColumns(cardRegion('Time to move'));
    const aboveColumns = [
      alertWithText(liveUpdatesStopped),
      alertWithText(entriesRefreshFailed),
      warningsSection(),
    ];
    for (const element of aboveColumns) {
      expect(mainLandmark()).toContainElement(element);
      expect(isBefore(element, grid)).toBe(true);
    }
  });

  it('keeps the announcer after both columns', async () => {
    await renderToday(pendingWithMissed());

    const { grid } = todayColumns(cardRegion('Time to move'));
    expect(isBefore(grid, announcer())).toBe(true);
  });

  it('adds no landmark next to the header, the views and main', async () => {
    await renderToday(pendingWithMissed());

    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });
});

describe('Today before it is ready, without columns (GH-56 UI draft §3.3)', () => {
  it('shows Loading… directly in main', () => {
    const daemon = fakeDaemon();
    daemon.api.getState.mockReturnValue(new Promise(() => undefined));
    render(<App api={daemon.api} />);

    expect(screen.getByText('Loading…').parentElement).toBe(mainLandmark());
  });

  it('shows the unreachable alert directly in main, with no session line', async () => {
    const daemon = fakeDaemon();
    daemon.api.getState.mockRejectedValue(daemonUnreachable());
    render(<App api={daemon.api} />);

    const alert = await findAlertWithText(unreachableOnLoad);
    expect(alert.parentElement).toBe(mainLandmark());
    expect(screen.queryByText(/^Session started at /)).not.toBeInTheDocument();
  });
});
