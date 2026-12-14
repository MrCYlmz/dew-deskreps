import type { ComponentChildren } from 'preact';
import { Alert } from '../../components/atoms/Alert';
import { Announcer } from '../../components/atoms/Announcer';
import { ActiveExercises } from '../../components/organisms/ActiveExercises';
import { ArchivedExercises } from '../../components/organisms/ArchivedExercises';
import { PageColumns } from '../../components/templates/PageColumns';
import { PageLayout } from '../../components/templates/PageLayout';
import { tabSignalOf } from '../../logic/tabSignal';
import { useTabSignal } from '../useTabSignal';
import type { ExercisesViewModel } from './useExercises';

interface ExercisesPageProps {
  viewModel: ExercisesViewModel;
  nav: ComponentChildren;
}

export function ExercisesPage({ viewModel, nav }: ExercisesPageProps) {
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
        <>
          {viewModel.refetchFailed && (
            <Alert>
              Couldn’t refresh the exercises. Check that DeskReps is running,
              then reload the page.
            </Alert>
          )}
          <PageColumns
            primary={
              <ActiveExercises
                exercises={viewModel.active}
                panel={viewModel.panel}
                formBusy={viewModel.formBusy}
                formFailure={viewModel.formFailure}
                rowStatus={viewModel.rowStatus}
                focus={viewModel.focus}
                onOpen={viewModel.onOpen}
                onClose={viewModel.onClose}
                onAdd={viewModel.onAdd}
                onSave={viewModel.onSave}
                onToggleDisabled={viewModel.onToggleDisabled}
                onRemove={viewModel.onRemove}
              />
            }
            secondary={<ArchivedExercises exercises={viewModel.archived} />}
          />
          <Announcer message={viewModel.announcement} />
        </>
      )}
    </PageLayout>
  );
}
