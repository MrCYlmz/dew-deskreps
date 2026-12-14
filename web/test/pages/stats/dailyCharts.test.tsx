import { cleanup, screen, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pullUps, resetRoute, squats, wallSit } from '../../helpers/exercises';
import { fakeDaemon } from '../../helpers/fakeApiClient';
import { byWholeText } from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import { PUSH_UPS_ID, localMoment, plank, pushUps } from '../../helpers/state';
import {
  amountsAt,
  fourExercisesStats,
  pushUpsTotals,
  statsWith,
} from '../../helpers/stats';
import {
  barsOf,
  chartHeadingTexts,
  chartOf,
  dayTable,
  dayTableRows,
  daysDisclosure,
  daysSummary,
  exerciseDays,
  lastThirtyDaysHeading,
  lastThirtyDaysSection,
  nothingInThirtyDays,
  renderStats,
} from '../../helpers/statsView';

// The Last 30 days section: one chart and day table per exercise (GH-11 AC 4,
// 5; UI draft §3.4, §3.5). The fixture's days run from Wed 21 Oct to Thu
// 19 Nov 2026.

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

async function renderFour(): Promise<void> {
  await renderStats(
    fakeDaemon({ exercises: loggedFour, stats: fourExercisesStats }),
  );
}

// Push-ups alone, with the given 30 amounts.
async function renderPushUpsDays(amounts: number[]): Promise<void> {
  await renderStats(
    fakeDaemon({
      exercises: [pushUps],
      stats: statsWith({
        totals: [pushUpsTotals],
        amounts: { [PUSH_UPS_ID]: amounts },
      }),
    }),
  );
}

describe('Last 30 days section (AC 4, 5, UI draft §3.4)', () => {
  it('names the 30 days in its intro, from the first day to today', async () => {
    await renderFour();

    expect(lastThirtyDaysSection()).toHaveTextContent(
      '21 Oct to 19 Nov. Each bar is one day; today is the last.',
    );
  });

  it('makes its heading a focus target outside the tab order', async () => {
    await renderFour();

    expect(lastThirtyDaysHeading()).toHaveAttribute('tabindex', '-1');
  });

  it('shows one part per logged exercise, in the order of the totals table, archived ones marked', async () => {
    await renderFour();

    expect(chartHeadingTexts()).toEqual([
      'Plank',
      'Pull-ups',
      'Push-ups',
      'Wall sit Archived',
    ]);
  });

  it('names an exercise missing from the loaded exercises Unknown exercise', async () => {
    await renderStats(
      fakeDaemon({
        exercises: [plank],
        stats: statsWith({
          totals: [pushUpsTotals],
          amounts: { [PUSH_UPS_ID]: amountsAt({ 29: 20 }) },
        }),
      }),
    );

    expect(chartHeadingTexts()).toEqual(['Unknown exercise']);
  });

  it.each([
    { name: 'Push-ups', line: 'Highest day: 60 reps, Tue 10 Nov' },
    { name: 'Plank', line: 'Highest day: 90 seconds, Wed 18 Nov' },
    { name: 'Pull-ups', line: 'Highest day: 1 rep, Tue 17 Nov' },
  ])(
    'names the highest day of $name, the latest of equal ones',
    async ({ name, line }) => {
      await renderFour();

      expect(
        within(exerciseDays(name)).getByText(byWholeText(line)),
      ).toBeInTheDocument();
    },
  );

  it('shows the line instead of a chart and a table for an exercise with nothing in the last 30 days', async () => {
    await renderFour();

    const wallSitDays = exerciseDays('Wall sit');
    expect(
      within(wallSitDays).getByText(byWholeText(nothingInThirtyDays)),
    ).toBeInTheDocument();
    expect(wallSitDays.querySelector('svg')).toBeNull();
    expect(wallSitDays.querySelector('details')).toBeNull();
    expect(within(wallSitDays).queryByRole('table')).not.toBeInTheDocument();
    expect(wallSitDays).not.toHaveTextContent('Highest day');
  });
});

describe('The 30-bar chart (AC 4, 5, UI draft §3.4)', () => {
  it('is a plain SVG hidden from assistive tech, 30 slots of 10 units wide', async () => {
    await renderFour();

    const chart = chartOf('Push-ups');
    expect(chart).toHaveAttribute('aria-hidden', 'true');
    expect(chart).toHaveAttribute('focusable', 'false');
    expect(chart).toHaveAttribute('viewBox', '0 0 300 100');
    expect(chart).toHaveAttribute('preserveAspectRatio', 'none');
  });

  it('draws one bar per day above 0, oldest first, today last, the highest day full height, standing on the bottom edge', async () => {
    await renderPushUpsDays(amountsAt({ 0: 15, 12: 60, 20: 30, 29: 45 }));

    const bars = barsOf('Push-ups');
    expect(bars.map((bar) => bar.x)).toEqual([1.5, 121.5, 201.5, 291.5]);
    expect(bars.map((bar) => bar.width)).toEqual([7, 7, 7, 7]);
    expect(bars.map((bar) => bar.height)).toEqual([25, 100, 50, 75]);
    expect(bars.map((bar) => bar.y + bar.height)).toEqual([100, 100, 100, 100]);
  });

  it('draws no bar for a day of 0', async () => {
    await renderFour();

    // Push-ups has 5 days above 0 of the 30.
    expect(barsOf('Push-ups')).toHaveLength(5);
  });

  it('draws a day above 0 at least 3 units high', async () => {
    await renderPushUpsDays(amountsAt({ 10: 1, 29: 1000 }));

    const [small, highest] = barsOf('Push-ups');
    expect(small?.x).toBe(101.5);
    expect(small?.height).toBe(3);
    expect(small?.y).toBe(97);
    expect(highest?.height).toBe(100);
  });

  it('puts no text in the chart', async () => {
    await renderFour();

    expect(chartOf('Push-ups').querySelector('text, title, desc')).toBeNull();
  });

  it('labels the first day and today under the chart, hidden from assistive tech', async () => {
    await renderFour();

    const pushUpsDays = exerciseDays('Push-ups');
    const firstDay = within(pushUpsDays).getByText('21 Oct', { exact: true });
    const today = within(pushUpsDays).getByText('Today', { exact: true });
    expect(firstDay.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(today.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(
      firstDay.compareDocumentPosition(today) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      chartOf('Push-ups').compareDocumentPosition(firstDay) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('Days as a table, the chart’s accessible form (AC 5, UI draft §3.5)', () => {
  it('sits under each chart, closed, its summary naming the exercise', async () => {
    await renderFour();

    for (const name of ['Plank', 'Pull-ups', 'Push-ups']) {
      expect(daysDisclosure(name).open).toBe(false);
      expect(daysSummary(name).textContent).toBe(`Days as a table, ${name}`);
      expect(
        daysSummary(name).querySelector('.visually-hidden')?.textContent,
      ).toBe(`, ${name}`);
      expect(
        chartOf(name).compareDocumentPosition(daysSummary(name)) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('opens and closes its table from the summary', async () => {
    const user = userEvent.setup();
    await renderFour();

    await user.click(daysSummary('Push-ups'));
    expect(daysDisclosure('Push-ups').open).toBe(true);
    expect(daysDisclosure('Plank').open).toBe(false);

    await user.click(daysSummary('Push-ups'));
    expect(daysDisclosure('Push-ups').open).toBe(false);
  });

  it('opens with Enter on the focused summary', async () => {
    const user = userEvent.setup();
    await renderFour();

    daysSummary('Plank').focus();
    await user.keyboard('{Enter}');

    expect(daysDisclosure('Plank').open).toBe(true);
    expect(daysSummary('Plank')).toHaveFocus();
  });

  it('holds a table captioned with the exercise, with a Day column and the unit', async () => {
    await renderFour();

    expect(dayTableRows('Push-ups')[0]).toEqual(['Day', 'Reps']);
    expect(dayTableRows('Plank')[0]).toEqual(['Day', 'Seconds']);
    expect(dayTable('Push-ups').querySelector('caption')).toHaveTextContent(
      'Push-ups, last 30 days',
    );
  });

  it('lists the 30 days oldest first with every amount, today last and marked', async () => {
    await renderFour();

    const days = dayTableRows('Push-ups').slice(1);
    expect(days).toHaveLength(30);
    expect(days[0]).toEqual(['Wed 21 Oct', '0']);
    expect(days[5]).toEqual(['Mon 26 Oct', '1']);
    expect(days[10]).toEqual(['Sat 31 Oct', '0']);
    expect(days[11]).toEqual(['Sun 1 Nov', '0']);
    expect(days[12]).toEqual(['Mon 2 Nov', '60']);
    expect(days[20]).toEqual(['Tue 10 Nov', '60']);
    expect(days[27]).toEqual(['Tue 17 Nov', '25']);
    expect(days[28]).toEqual(['Wed 18 Nov', '0']);
    expect(days[29]).toEqual(['Thu 19 Nov (today)', '20']);
  });

  it('makes each day a row header', async () => {
    await renderFour();

    const rowHeaders = within(dayTable('Plank')).getAllByRole('rowheader');
    expect(rowHeaders).toHaveLength(30);
    expect(rowHeaders[29]).toHaveTextContent('Thu 19 Nov (today)');
  });

  it('puts the summaries in the tab order after the navigation, in chart order', async () => {
    const user = userEvent.setup();
    await renderFour();
    screen.getByRole('link', { name: 'Stats' }).focus();

    await user.tab();
    expect(daysSummary('Plank')).toHaveFocus();
    await user.tab();
    expect(daysSummary('Pull-ups')).toHaveFocus();
    await user.tab();
    expect(daysSummary('Push-ups')).toHaveFocus();
  });
});
