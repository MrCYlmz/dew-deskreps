import { Alert } from '../../components/atoms/Alert';
import { SessionSummary } from '../../components/organisms/SessionSummary';
import { PageLayout } from '../../components/templates/PageLayout';
import type { TodayViewModel } from './useToday';

interface TodayPageProps {
  viewModel: TodayViewModel;
}

export function TodayPage({ viewModel }: TodayPageProps) {
  return (
    <PageLayout title="DeskReps">
      {viewModel.status === 'loading' && <p>Loading…</p>}
      {viewModel.status === 'ready' && (
        <SessionSummary startedAt={viewModel.state.session.startedAt} />
      )}
      {viewModel.status === 'unreachable' && (
        <Alert>
          Can’t reach the daemon. Check that DeskReps is running, then reload
          the page.
        </Alert>
      )}
    </PageLayout>
  );
}
