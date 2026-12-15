import type { ComponentChildren } from 'preact';
import { Alert } from '../../components/atoms/Alert';
import { DailyCharts } from '../../components/organisms/DailyCharts';
import { StatsTotals } from '../../components/organisms/StatsTotals';
import { PageLayout } from '../../components/templates/PageLayout';
import { StatsLayout } from '../../components/templates/StatsLayout';
import { tabSignalOf } from '../../logic/tabSignal';
import { useTabSignal } from '../useTabSignal';
import type { StatsViewModel } from './useStats';

interface StatsPageProps {
  viewModel: StatsViewModel;
  nav: ComponentChildren;
}

export function StatsPage({ viewModel, nav }: StatsPageProps) {
  useTabSignal(
    tabSignalOf({
      reminderPending: viewModel.reminderPending,
      logFormMarker: false,
    }),
  );
  return (
    <PageLayout title="DeskReps" nav={nav}>
      {viewModel.streamClosed && (
        <Alert>
          Live updates stopped. Close other DeskReps tabs, then reload this
          page.
        </Alert>
      )}
      {viewModel.status === 'loading' && <p>Loading…</p>}
      {viewModel.status === 'unreachable' && (
        <Alert>
          Can’t reach the daemon. Check that DeskReps is running, then reload
          the page.
        </Alert>
      )}
      {viewModel.status === 'ready' && (
        <StatsLayout
          alerts={
            viewModel.refetchFailed && (
              <Alert>
                Couldn’t refresh the stats. Check that DeskReps is running, then
                reload the page.
              </Alert>
            )
          }
          totals={<StatsTotals exercises={viewModel.exercises} />}
          dailyCharts={
            viewModel.exercises.length > 0 && (
              <DailyCharts
                exercises={viewModel.exercises}
                from={viewModel.from}
                to={viewModel.to}
              />
            )
          }
          empty={viewModel.exercises.length === 0}
        />
      )}
    </PageLayout>
  );
}
