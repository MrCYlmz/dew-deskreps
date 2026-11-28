import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { ApiClient } from './api/client';
import { shareEvents } from './api/sharedEvents';
import { ViewNav, type View } from './components/organisms/ViewNav';
import { useFocusOnChange } from './components/useFocusOnChange';
import { ExercisesPage } from './pages/exercises/ExercisesPage';
import { useExercises } from './pages/exercises/useExercises';
import { TodayPage } from './pages/today/TodayPage';
import { useToday } from './pages/today/useToday';

interface AppProps {
  api: ApiClient;
}

// `#/exercises` shows Exercises; no hash, `#/` and any unknown hash show
// Today (UI draft §2).
function viewOf(hash: string): View {
  return hash === '#/exercises' ? 'exercises' : 'today';
}

export function App({ api }: AppProps) {
  // The API client is fixed for the app's lifetime, and so is its stream.
  const [shared] = useState(() => shareEvents(api));
  const [view, setView] = useState(() => viewOf(window.location.hash));

  useEffect(() => {
    const follow = () => {
      setView(viewOf(window.location.hash));
    };
    window.addEventListener('hashchange', follow);
    return () => {
      window.removeEventListener('hashchange', follow);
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
      ) : (
        <TodayView api={shared.api} nav={nav} />
      )}
    </div>
  );
}

interface ViewProps {
  api: ApiClient;
  nav: ComponentChildren;
}

function TodayView({ api, nav }: ViewProps) {
  return <TodayPage viewModel={useToday(api)} nav={nav} />;
}

function ExercisesView({ api, nav }: ViewProps) {
  return <ExercisesPage viewModel={useExercises(api)} nav={nav} />;
}
