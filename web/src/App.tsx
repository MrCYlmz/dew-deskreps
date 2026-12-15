import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ApiClient } from './api/client';
import { shareEvents } from './api/sharedEvents';
import { ViewNav, type View } from './components/organisms/ViewNav';
import { useFocusOnChange } from './components/useFocusOnChange';
import { ExercisesPage } from './pages/exercises/ExercisesPage';
import { useExercises } from './pages/exercises/useExercises';
import { StatsPage } from './pages/stats/StatsPage';
import { useStats } from './pages/stats/useStats';
import { TodayPage } from './pages/today/TodayPage';
import { useToday, type LogFormRequest } from './pages/today/useToday';
import { useBrowserNotifications } from './pages/useBrowserNotifications';
import {
  useNotificationPermission,
  type NotificationPermissionControl,
} from './pages/useNotificationPermission';

interface AppProps {
  api: ApiClient;
}

// `#/exercises` shows Exercises and `#/stats` Stats; no hash, `#/` and any
// unknown hash show Today (UI draft §2, GH-11 UI draft §3.1).
function viewOf(hash: string): View {
  if (hash === '#/exercises') return 'exercises';
  if (hash === '#/stats') return 'stats';
  return 'today';
}

export function App({ api }: AppProps) {
  const notifications = useNotificationPermission();
  // The API client is fixed for the app's lifetime, and so is its stream.
  const [shared] = useState(() =>
    shareEvents(api, notifications.permission === 'granted'),
  );
  const [view, setView] = useState(() => viewOf(window.location.hash));
  const [logFormRequest, setLogFormRequest] = useState<LogFormRequest | null>(
    null,
  );
  const logFormRequests = useRef(0);

  // The log form lives on Today, so a request on another view switches the
  // tab to Today, which opens it there (GH-23 UI draft Q15).
  function requestLogForm(reminderId: string): void {
    logFormRequests.current += 1;
    setLogFormRequest({ id: logFormRequests.current, reminderId });
    if (viewOf(window.location.hash) !== 'today') {
      window.location.hash = '#/';
      setView('today');
    }
  }

  useEffect(() => {
    const follow = () => {
      setView(viewOf(window.location.hash));
    };
    window.addEventListener('hashchange', follow);
    const unsubscribe = shared.api.subscribe({
      onState: () => undefined,
      onChanged: () => undefined,
      onClosed: () => undefined,
      onReconnected: () => undefined,
      onOpenLogForm: requestLogForm,
      onShowNotification: () => undefined,
      onCloseNotification: () => undefined,
    });
    return () => {
      window.removeEventListener('hashchange', follow);
      unsubscribe();
      shared.close();
    };
  }, []);

  useEffect(() => {
    shared.claimNotifications(notifications.permission === 'granted');
  }, [notifications.permission]);

  useBrowserNotifications(shared.api, requestLogForm);

  // Each view renders its own header, so the link that was activated is gone
  // with the old view; focus goes to the new view's current link.
  const appRef = useFocusOnChange<HTMLDivElement>(view, (app) =>
    app.querySelector<HTMLElement>('nav [aria-current="page"]'),
  );

  const nav = <ViewNav current={view} />;
  return (
    <div ref={appRef}>
      {view === 'exercises' ? (
        <ExercisesView api={shared.api} nav={nav} />
      ) : view === 'stats' ? (
        <StatsView api={shared.api} nav={nav} />
      ) : (
        <TodayView
          api={shared.api}
          nav={nav}
          notifications={notifications}
          logFormRequest={logFormRequest}
          onLogFormRequestTaken={(requestId) => {
            setLogFormRequest((current) =>
              current?.id === requestId ? null : current,
            );
          }}
        />
      )}
    </div>
  );
}

interface ViewProps {
  api: ApiClient;
  nav: ComponentChildren;
}

interface TodayViewProps extends ViewProps {
  notifications: NotificationPermissionControl;
  logFormRequest: LogFormRequest | null;
  onLogFormRequestTaken: (requestId: number) => void;
}

function TodayView({
  api,
  nav,
  notifications,
  logFormRequest,
  onLogFormRequestTaken,
}: TodayViewProps) {
  return (
    <TodayPage
      viewModel={useToday(
        api,
        notifications,
        logFormRequest,
        onLogFormRequestTaken,
      )}
      nav={nav}
    />
  );
}

function ExercisesView({ api, nav }: ViewProps) {
  return <ExercisesPage viewModel={useExercises(api)} nav={nav} />;
}

function StatsView({ api, nav }: ViewProps) {
  return <StatsPage viewModel={useStats(api)} nav={nav} />;
}
