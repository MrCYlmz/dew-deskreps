import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type {
  Exercise,
  StateResponse,
  StatsResponse,
} from '../../../../src/api/contract';
import type { ApiClient } from '../../api/client';
import { localDate } from '../../logic/localDate';
import {
  exerciseStatsOf,
  isNewLocalDate,
  type ExerciseStats,
} from '../../logic/stats';

// Shown in every status (UI draft §3.2).
interface StatsSignals {
  // From /api/state, for the tab signal only; false while it is unknown.
  reminderPending: boolean;
  streamClosed: boolean;
}

export interface StatsReady extends StatsSignals {
  status: 'ready';
  // By name, as shown; empty when nothing was ever logged.
  exercises: readonly ExerciseStats[];
  // The first of the 30 days and today, YYYY-MM-DD.
  from: string;
  to: string;
  refetchFailed: boolean;
}

export type StatsViewModel =
  | ({ status: 'loading' } & StatsSignals)
  | ({ status: 'unreachable' } & StatsSignals)
  | StatsReady;

// The stats and the exercises they are joined with, both from one refetch,
// so a row never shows a name and numbers from different moments.
interface StatsShown {
  stats: StatsResponse;
  exercises: readonly Exercise[];
}

export function useStats(api: ApiClient): StatsViewModel {
  const [shown, setShown] = useState<StatsShown>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [state, setState] = useState<StateResponse>();
  const [streamClosed, setStreamClosed] = useState(false);

  const mounted = useRef(true);
  // Only the newest refetch may land; an older one still running is dropped.
  const latestLoad = useRef(0);
  const latestState = useRef(0);
  const shownTo = useRef<string | null>(null);
  // The browser's local date the latest load was asked on, while it is out
  // or once it was answered; null after it failed. A state on that date asks
  // no more, so a daemon whose `daily.to` is another date (another time
  // zone) gets one refetch per browser date; after a failed load the next
  // state asks again (decisions.md, review round 2).
  const loadedFor = useRef<string | null>(null);

  function load(): void {
    const request = ++latestLoad.current;
    const isLatest = () => mounted.current && request === latestLoad.current;
    loadedFor.current = localDate(new Date());
    Promise.all([api.getStats(), api.getExercises()]).then(
      ([stats, { exercises }]) => {
        if (!isLatest()) return;
        shownTo.current = stats.daily.to;
        setShown({ stats, exercises });
        setLoadFailed(false);
      },
      () => {
        if (!isLatest()) return;
        loadedFor.current = null;
        setLoadFailed(true);
      },
    );
  }

  function followState(next: StateResponse): void {
    setState(next);
    const now = new Date();
    if (
      shownTo.current !== null &&
      isNewLocalDate(now, shownTo.current) &&
      loadedFor.current !== localDate(now)
    ) {
      load();
    }
  }

  // Only for the tab signal and the new-day check: a state that cannot be
  // fetched leaves the tab plain and shows no error (GH-6 decisions, gap 2).
  function loadState(): void {
    const request = ++latestState.current;
    api.getState().then(
      (next) => {
        if (mounted.current && request === latestState.current) {
          followState(next);
        }
      },
      () => undefined,
    );
  }

  // The API client is fixed for the page's lifetime, so the view loads and
  // subscribes once on mount; a layout effect, so the requests go out as the
  // view opens rather than after its first paint.
  useLayoutEffect(() => {
    mounted.current = true;
    const unsubscribe = api.subscribe({
      onState(next) {
        latestState.current += 1;
        followState(next);
      },
      onChanged(kind) {
        // A rename or archive changes a row's name or mark, and an exercise's
        // first entry comes as `changed: exercises` (A53).
        if (kind === 'entries' || kind === 'exercises') load();
      },
      onClosed() {
        setStreamClosed(true);
      },
      // `changed` events sent while the stream was down are lost.
      onReconnected: load,
      // The app opens the log form on Today (GH-23 UI draft Q15).
      onOpenLogForm: () => undefined,
      // The app shows and closes browser notifications on every view.
      onShowNotification: () => undefined,
      onCloseNotification: () => undefined,
    });
    load();
    loadState();
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, []);

  const reminderPending = state?.openReminder?.status === 'pending';

  if (!shown) {
    return loadFailed
      ? { status: 'unreachable', reminderPending, streamClosed }
      : { status: 'loading', reminderPending, streamClosed };
  }

  return {
    status: 'ready',
    exercises: exerciseStatsOf(shown.stats, shown.exercises),
    from: shown.stats.daily.from,
    to: shown.stats.daily.to,
    reminderPending,
    streamClosed,
    refetchFailed: loadFailed,
  };
}
