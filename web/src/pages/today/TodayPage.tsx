import type { ComponentChildren } from 'preact';
import { Alert } from '../../components/atoms/Alert';
import { Announcer } from '../../components/atoms/Announcer';
import { WarningList } from '../../components/molecules/WarningList';
import { MissedReminders } from '../../components/organisms/MissedReminders';
import { NextReminder } from '../../components/organisms/NextReminder';
import { NotificationOffer } from '../../components/organisms/NotificationOffer';
import { PauseControl } from '../../components/organisms/PauseControl';
import { LogForm } from '../../components/organisms/LogForm';
import { LogPlace } from '../../components/organisms/LogPlace';
import { ReminderCard } from '../../components/organisms/ReminderCard';
import { SessionSummary } from '../../components/organisms/SessionSummary';
import { TodaysEntries } from '../../components/organisms/TodaysEntries';
import { PageLayout } from '../../components/templates/PageLayout';
import { TodayLayout } from '../../components/templates/TodayLayout';
import { formatClockTime } from '../../logic/formatClockTime';
import { formatDueTime } from '../../logic/formatDueTime';
import { logFormHeading } from '../../logic/logForm';
import { usableSuggestionText } from '../../logic/suggestion';
import { tabSignalOf } from '../../logic/tabSignal';
import { useTabSignal } from '../useTabSignal';
import type { RefetchKind, TodayReady, TodayViewModel } from './useToday';

interface TodayPageProps {
  viewModel: TodayViewModel;
  nav: ComponentChildren;
}

const refetchSubjects: Record<RefetchKind, string> = {
  reminders: 'today’s missed reminders',
  entries: 'today’s entries',
  exercises: 'the exercises',
  config: 'the settings',
};

export function TodayPage({ viewModel, nav }: TodayPageProps) {
  useTabSignal(
    tabSignalOf({
      reminderPending:
        viewModel.status === 'ready' &&
        viewModel.state.openReminder?.status === 'pending',
      logFormMarker: viewModel.status === 'ready' && viewModel.logFormMarker,
    }),
  );
  return (
    <PageLayout
      title="DeskReps"
      nav={nav}
      summary={
        viewModel.status === 'ready' && (
          <SessionSummary startedAt={viewModel.state.session.startedAt} />
        )
      }
    >
      {viewModel.status === 'loading' && <p>Loading…</p>}
      {viewModel.status === 'unreachable' && (
        <Alert>
          Can’t reach the daemon. Check that DeskReps is running, then reload
          the page.
        </Alert>
      )}
      {viewModel.status === 'ready' && <TodayContent viewModel={viewModel} />}
    </PageLayout>
  );
}

function TodayContent({ viewModel }: { viewModel: TodayReady }) {
  const { state, exercises, config, missed, logForm } = viewModel;
  const now = new Date();
  const open = state.openReminder;
  const cardStatus =
    open?.status === 'pending' ||
    open?.status === 'snoozed' ||
    open?.status === 'deferred'
      ? open.status
      : null;

  return (
    <TodayLayout
      alerts={
        <>
          {viewModel.streamClosed && (
            <Alert>
              Live updates stopped. Close other DeskReps tabs, then reload this
              page.
            </Alert>
          )}
          {viewModel.refetchFailed.map((kind) => (
            <Alert key={kind}>
              {`Couldn’t refresh ${refetchSubjects[kind]}. Check that DeskReps is running, then reload the page.`}
            </Alert>
          ))}
        </>
      }
      warnings={
        state.warnings.length > 0 && <WarningList warnings={state.warnings} />
      }
      cardPlaceKey={
        open
          ? `card ${open.id} ${open.status} ${open.snoozedUntil ?? ''}`
          : state.pause
            ? 'paused'
            : `next ${state.nextDueAt ?? ''}`
      }
      cardPlace={
        open && cardStatus ? (
          <ReminderCard
            key={open.id}
            status={cardStatus}
            snoozedUntil={
              open.snoozedUntil && formatDueTime(open.snoozedUntil, now)
            }
            suggestion={usableSuggestionText(open.suggestion, exercises)}
            snoozeMinutes={config.snoozeMinutes}
            skipReasons={config.skipReasons}
            busy={viewModel.cardAction.busy}
            error={viewModel.cardAction.error}
            onDone={() => {
              viewModel.onDone(open);
            }}
            onSnooze={() => {
              viewModel.onSnooze(open);
            }}
            onSkip={(request) => {
              viewModel.onSkip(open, request);
            }}
            onLogOther={() => {
              viewModel.onOpenLog(open);
            }}
          />
        ) : (
          !state.pause && (
            <NextReminder
              dueAt={state.nextDueAt && formatDueTime(state.nextDueAt, now)}
            />
          )
        )
      }
      log={
        <LogPlace
          openKey={logForm?.focusRequest ?? null}
          openedByButton={logForm?.openedBy === 'button'}
          status={viewModel.logStatus}
          focus={viewModel.logFocus}
          onLog={() => {
            viewModel.onOpenLog(null);
          }}
        >
          {logForm && (
            <LogForm
              key={logForm.id}
              heading={logFormHeading(logForm.reminder)}
              submitLabel={
                logForm.withoutReminder ? 'Log without the reminder' : 'Log'
              }
              exercises={exercises}
              initialValues={logForm.initialValues}
              rule={logForm.rule}
              busy={logForm.busy}
              failure={logForm.failure}
              focusRequest={logForm.focusRequest}
              onSubmit={viewModel.onLogSubmit}
              onCancel={viewModel.onLogCancel}
            />
          )}
        </LogPlace>
      }
      pause={
        <PauseControl
          pausedUntil={state.pause && formatDueTime(state.pause.until, now)}
          busy={viewModel.pauseAction.busy}
          confirming={viewModel.pauseAction.confirming}
          error={viewModel.pauseAction.error}
          onPause={viewModel.onPause}
          onResume={viewModel.onResume}
        />
      }
      notifications={
        viewModel.notificationOffer && (
          <NotificationOffer
            desktopNotifications={
              viewModel.notificationOffer.desktopNotifications
            }
            busy={viewModel.notificationOffer.asking}
            onTurnOn={viewModel.onTurnOnNotifications}
          />
        )
      }
      missed={
        <MissedReminders
          reminders={missed.map((reminder) => ({
            id: reminder.id,
            time: formatClockTime(reminder.scheduledFor),
            suggestion: usableSuggestionText(reminder.suggestion, exercises),
            ...viewModel.missedAction(reminder.id),
            onDone: () => {
              viewModel.onDoneMissed(reminder);
            },
            onSkip: (request) => {
              viewModel.onSkipMissed(reminder, request);
            },
            onLogOther: () => {
              viewModel.onOpenLog(reminder);
            },
          }))}
          skipReasons={config.skipReasons}
        />
      }
      entries={
        <TodaysEntries
          date={viewModel.entriesDate}
          entries={viewModel.entries}
          exercises={exercises}
          panel={viewModel.entryPanel}
          busy={viewModel.entryBusy}
          editFailure={viewModel.entryFailure}
          deleteError={viewModel.deleteError}
          focus={viewModel.entryFocus}
          onOpen={viewModel.onOpenEntryPanel}
          onClose={viewModel.onCloseEntryPanel}
          onSave={viewModel.onSaveEntry}
          onDelete={viewModel.onDeleteEntry}
        />
      }
      announcer={<Announcer message={viewModel.announcement} />}
    />
  );
}
