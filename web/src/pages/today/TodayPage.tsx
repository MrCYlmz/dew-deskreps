import { useEffect } from 'preact/hooks';
import { Alert } from '../../components/atoms/Alert';
import { Announcer } from '../../components/atoms/Announcer';
import { WarningList } from '../../components/molecules/WarningList';
import { MeetingStatus } from '../../components/organisms/MeetingStatus';
import { MissedReminders } from '../../components/organisms/MissedReminders';
import { NextReminder } from '../../components/organisms/NextReminder';
import { PauseControl } from '../../components/organisms/PauseControl';
import { ReminderCard } from '../../components/organisms/ReminderCard';
import { SessionSummary } from '../../components/organisms/SessionSummary';
import { PageLayout } from '../../components/templates/PageLayout';
import { TodayLayout } from '../../components/templates/TodayLayout';
import { formatClockTime } from '../../logic/formatClockTime';
import { formatDueTime } from '../../logic/formatDueTime';
import { deferredWaitOf, meetingStatusDetail } from '../../logic/meetingStatus';
import { usableSuggestionText } from '../../logic/suggestion';
import type { RefetchKind, TodayReady, TodayViewModel } from './useToday';

interface TodayPageProps {
  viewModel: TodayViewModel;
}

const PLAIN_ICON = '/favicon.svg';
const PENDING_ICON = '/favicon-pending.svg';

const refetchSubjects: Record<RefetchKind, string> = {
  reminders: 'today’s missed reminders',
  exercises: 'the exercises',
  config: 'the settings',
};

// A29, A38: the tab shows a pending reminder by its title and icon; the icon
// only switches between the two static files (SR-23).
function useTabSignal(pending: boolean): void {
  useEffect(() => {
    document.title = pending ? '(!) DeskReps' : 'DeskReps';
    const icon =
      document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = pending ? PENDING_ICON : PLAIN_ICON;
  }, [pending]);
}

export function TodayPage({ viewModel }: TodayPageProps) {
  useTabSignal(
    viewModel.status === 'ready' &&
      viewModel.state.openReminder?.status === 'pending',
  );
  return (
    <PageLayout
      title="DeskReps"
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
  const { state, exercises, config, missed } = viewModel;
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
      meeting={
        state.meeting.inMeeting && (
          <MeetingStatus detail={meetingStatusDetail(state.meeting, now)} />
        )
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
            deferredWait={deferredWaitOf(open.deferredBecause, state)}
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
          />
        ) : (
          !state.pause && (
            <NextReminder
              dueAt={state.nextDueAt && formatDueTime(state.nextDueAt, now)}
            />
          )
        )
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
          }))}
          skipReasons={config.skipReasons}
        />
      }
      announcer={<Announcer message={viewModel.announcement} />}
    />
  );
}
