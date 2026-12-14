import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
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
  // The API client is fixed for the app's lifetime, and so is its stream.
  const [shared] = useState(() => shareEvents(api));
  const [view, setView] = useState(() => viewOf(window.location.hash));
  const [logFormRequest, setLogFormRequest] = useState<LogFormRequest | null>(
    null,
  );

  useEffect(() => {
    const follow = () => {
      setView(viewOf(window.location.hash));
    };
    window.addEventListener('hashchange', follow);
    let requests = 0;
    // The log form lives on Today, so an openLogForm on another view switches
    // the tab to Today, which opens it there (GH-23 UI draft Q15).
    const unsubscribe = shared.api.subscribe({
      onState: () => undefined,
      onChanged: () => undefined,
      onClosed: () => undefined,
      onReconnected: () => undefined,
      onOpenLogForm(reminderId) {
        requests += 1;
        setLogFormRequest({ id: requests, reminderId });
        if (viewOf(window.location.hash) !== 'today') {
          window.location.hash = '#/';
          setView('today');
        }
      },
    });
    return () => {
      window.removeEventListener('hashchange', follow);
      unsubscribe();
      shared.close();
    };
  }, []);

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
  logFormRequest: LogFormRequest | null;
  onLogFormRequestTaken: (requestId: number) => void;
}

function TodayView({
  api,
  nav,
  logFormRequest,
  onLogFormRequestTaken,
}: TodayViewProps) {
  return (
    <TodayPage
      viewModel={useToday(api, logFormRequest, onLogFormRequestTaken)}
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
