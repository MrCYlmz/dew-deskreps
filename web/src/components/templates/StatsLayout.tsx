import type { ComponentChildren } from 'preact';
import { useFocusOnChange } from '../useFocusOnChange';
import { PageColumns } from './PageColumns';

interface StatsLayoutProps {
  alerts: ComponentChildren;
  totals: ComponentChildren;
  // Nothing while nothing was ever logged.
  dailyCharts: ComponentChildren;
  // True while nothing was ever logged.
  empty: boolean;
}

const FOCUS_TARGET = '[tabindex="-1"]';

export function StatsLayout({
  alerts,
  totals,
  dailyCharts,
  empty,
}: StatsLayoutProps) {
  // When the view turns empty with focus in the charts, focus moves to the
  // Totals heading, the first target left (GH-11 UI draft §3.6). The
  // alerts sit above both columns (§3.2).
  const contentRef = useFocusOnChange<HTMLDivElement>(
    empty ? 'empty' : 'charts',
    (content) =>
      empty ? content.querySelector<HTMLElement>(FOCUS_TARGET) : null,
  );
  return (
    <>
      {alerts}
      <div ref={contentRef}>
        <PageColumns primary={totals} secondary={dailyCharts} />
      </div>
    </>
  );
}
