import { render, screen, within } from '@testing-library/preact';
import { App } from '../../src/App';
import { shownText } from './entries';
import { startAt } from './exercises';
import type { FakeDaemon } from './fakeApiClient';
import { sectionOf } from './queries';

export const statsUnreachableOnLoad =
  'Can’t reach the daemon. Check that DeskReps is running, then reload the page.';
export const statsRefreshFailed =
  'Couldn’t refresh the stats. Check that DeskReps is running, then reload the page.';
export const liveUpdatesStopped =
  'Live updates stopped. Close other DeskReps tabs, then reload this page.';
export const nothingLoggedYet =
  'Nothing logged yet. Log an exercise on Today, and its totals and last 30 days show here.';
export const nothingInThirtyDays = 'Nothing logged in the last 30 days.';

// Renders the app on #/stats and waits until the view is ready, which its
// Totals heading shows (UI draft §3.2, §3.3).
export async function renderStats(daemon: FakeDaemon): Promise<void> {
  startAt('#/stats');
  render(<App api={daemon.api} />);
  await screen.findByRole('heading', { level: 2, name: 'Totals' });
}

export function totalsHeading(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Totals' });
}

export function totalsSection(): HTMLElement {
  return sectionOf(totalsHeading());
}

// The totals table, labelled by its h2 (UI draft §3.3).
export function totalsTable(): HTMLElement {
  return screen.getByRole('table', { name: 'Totals' });
}

export function queryTotalsTable(): HTMLElement | null {
  return screen.queryByRole('table', { name: 'Totals' });
}

// Each body row as its cells' shown texts, the row header first.
export function totalsRows(): string[][] {
  return within(totalsTable())
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      Array.from(row.querySelectorAll('th, td')).map((cell) => shownText(cell)),
    );
}

export function lastThirtyDaysHeading(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Last 30 days' });
}

export function lastThirtyDaysSection(): HTMLElement {
  return sectionOf(lastThirtyDaysHeading());
}

export function queryLastThirtyDaysHeading(): HTMLElement | null {
  return screen.queryByRole('heading', { level: 2, name: 'Last 30 days' });
}

function chartHeadings(): HTMLElement[] {
  return within(lastThirtyDaysSection()).queryAllByRole('heading', {
    level: 3,
  });
}

// Each exercise's h3 as shown, top to bottom: "Wall sit Archived".
export function chartHeadingTexts(): string[] {
  return chartHeadings().map((heading) => shownText(heading));
}

// The exercise's own section under `Last 30 days`, found by its h3's text
// without the tag (UI draft §3.4).
export function exerciseDays(name: string): HTMLElement {
  const headings = chartHeadings().filter(
    (heading) => shownText(heading).replace(/ Archived$/, '') === name,
  );
  const [heading] = headings;
  if (headings.length !== 1 || !heading) {
    throw new Error(
      `expected one chart heading for "${name}", found ${String(headings.length)}`,
    );
  }
  return sectionOf(heading);
}

export function chartOf(name: string): SVGSVGElement {
  const chart = exerciseDays(name).querySelector('svg');
  if (!chart) throw new Error(`no chart for "${name}"`);
  return chart;
}

export interface Bar {
  x: number;
  y: number;
  width: number;
  height: number;
}

// The chart's bars, left to right, in viewBox units.
export function barsOf(name: string): Bar[] {
  return Array.from(chartOf(name).querySelectorAll('rect'))
    .map((rect) => ({
      x: Number(rect.getAttribute('x')),
      y: Number(rect.getAttribute('y')),
      width: Number(rect.getAttribute('width')),
      height: Number(rect.getAttribute('height')),
    }))
    .sort((a, b) => a.x - b.x);
}

// The `Days as a table` summary of the exercise's disclosure (UI draft §3.5).
export function daysSummary(name: string): HTMLElement {
  const summary = exerciseDays(name).querySelector('details > summary');
  if (!(summary instanceof HTMLElement)) {
    throw new Error(`no "Days as a table" summary for "${name}"`);
  }
  return summary;
}

export function daysDisclosure(name: string): HTMLDetailsElement {
  const details = daysSummary(name).parentElement;
  if (!(details instanceof HTMLDetailsElement)) {
    throw new Error(`the summary of "${name}" is in no <details>`);
  }
  return details;
}

// The day table, named by its caption.
export function dayTable(name: string): HTMLElement {
  return within(exerciseDays(name)).getByRole('table', {
    name: `${name}, last 30 days`,
  });
}

export function dayTableRows(name: string): string[][] {
  return within(dayTable(name))
    .getAllByRole('row')
    .map((row) =>
      Array.from(row.querySelectorAll('th, td')).map((cell) => shownText(cell)),
    );
}
