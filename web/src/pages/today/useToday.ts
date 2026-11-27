import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  ChangedEvent,
  Config,
  Exercise,
  PauseRequest,
  Reminder,
  SkipRequest,
  StateResponse,
} from '../../../../src/api/contract';
import { ApiError, type ApiClient } from '../../api/client';
import { actionErrorText, type ActionName } from '../../logic/actionError';
import { formatClockTime } from '../../logic/formatClockTime';
import { formatDueTime } from '../../logic/formatDueTime';
import { localDate } from '../../logic/localDate';
import { isSameState } from '../../logic/sameState';
import { usableSuggestionText } from '../../logic/suggestion';

export type RefetchKind = Exclude<ChangedEvent['kind'], 'entries'>;

export interface ActionStatus {
  busy: boolean;
  error: string | null;
  // True after the action succeeded while the state refetched for it is
  // under way, so a later change can be told apart from the action's own.
  confirming: boolean;
}

export interface Announcement {
  id: number;
  text: string;
}

export interface TodayReady {
  status: 'ready';
  state: StateResponse;
  exercises: readonly Exercise[];
  config: Config;
  missed: readonly Reminder[];
  streamClosed: boolean;
  refetchFailed: readonly RefetchKind[];
  announcement: Announcement | null;
  cardAction: ActionStatus;
  pauseAction: ActionStatus;
  missedAction: (reminderId: string) => ActionStatus;
  onDone: (reminder: Reminder) => void;
  onSnooze: (reminder: Reminder) => void;
  onSkip: (reminder: Reminder, request: SkipRequest) => void;
  onDoneMissed: (reminder: Reminder) => void;
  onSkipMissed: (reminder: Reminder, request: SkipRequest) => void;
  onPause: (request: PauseRequest) => void;
  onResume: () => void;
}

export type TodayViewModel =
  { status: 'loading' } | { status: 'unreachable' } | TodayReady;

type Resource = 'state' | RefetchKind;

const idle: ActionStatus = { busy: false, error: null, confirming: false };
const CARD = 'card';
const PAUSE = 'pause';
const missedKey = (reminderId: string) => `missed:${reminderId}`;

// Keeps the actions still in flight and drops the finished ones with their
// errors, for the keys `matches` picks.
function clearErrors(
  actions: Record<string, ActionStatus>,
  matches: (key: string) => boolean,
): Record<string, ActionStatus> {
  return Object.fromEntries(
    Object.entries(actions).filter(
      ([key, status]) => status.busy || !matches(key),
    ),
  );
}

export function useToday(api: ApiClient): TodayViewModel {
  const [state, setState] = useState<StateResponse>();
  const [exercises, setExercises] = useState<readonly Exercise[]>();
  const [config, setConfig] = useState<Config>();
  const [missed, setMissed] = useState<readonly Reminder[]>();
  const [failed, setFailed] = useState<Record<Resource, boolean>>({
    state: false,
    exercises: false,
    config: false,
    reminders: false,
  });
  const [streamClosed, setStreamClosed] = useState(false);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [actions, setActions] = useState<Record<string, ActionStatus>>({});

  const mounted = useRef(true);
  // Only the newest request of each kind may land, so a slow old answer never
  // overwrites a newer one.
  const latestRequest = useRef<Record<Resource, number>>({
    state: 0,
    exercises: 0,
    config: 0,
    reminders: 0,
  });
  const shownDate = useRef(localDate(new Date()));
  const inFlight = useRef(new Set<string>());
  const announcements = useRef(0);
  const shownState = useRef<StateResponse | null>(null);

  function load<Value>(
    resource: Resource,
    fetchValue: () => Promise<Value>,
    show: (value: Value) => void,
  ): Promise<void> {
    const request = ++latestRequest.current[resource];
    const isLatest = () =>
      mounted.current && request === latestRequest.current[resource];
    return fetchValue().then(
      (value) => {
        if (!isLatest()) return;
        show(value);
        setFailed((current) => ({ ...current, [resource]: false }));
      },
      () => {
        if (isLatest())
          setFailed((current) => ({ ...current, [resource]: true }));
      },
    );
  }

  function loadMissed(): void {
    void load(
      'reminders',
      () => api.getMissedReminders(shownDate.current),
      (response) => {
        setMissed(response.reminders);
        setActions((current) =>
          clearErrors(current, (key) => key.startsWith('missed:')),
        );
      },
    );
  }

  function refetch(kind: ChangedEvent['kind']): void {
    switch (kind) {
      case 'reminders':
        loadMissed();
        break;
      case 'exercises':
        void load(
          'exercises',
          () => api.getExercises(),
          (response) => {
            setExercises(response.exercises);
          },
        );
        break;
      case 'config':
        void load('config', () => api.getConfig(), setConfig);
        break;
      case 'entries':
        // The Today view shows no entries yet (#23).
        break;
    }
  }

  function loadState(): Promise<void> {
    return load('state', () => api.getState(), showState);
  }

  function showState(next: StateResponse): void {
    const shown = shownState.current;
    shownState.current = next;
    setState(next);
    if (!shown || !isSameState(shown, next)) {
      setActions((current) =>
        clearErrors(current, (key) => key === CARD || key === PAUSE),
      );
    }
    // A54: the missed list is today's; a new local date needs a new list.
    const today = localDate(new Date());
    if (today !== shownDate.current) {
      shownDate.current = today;
      loadMissed();
    }
  }

  // The API client is fixed for the page's lifetime, so the view loads and
  // subscribes once on mount, not again whenever the caller passes a new
  // client object.
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = api.subscribe({
      onState(next) {
        // A state event is newer than any state request still under way.
        latestRequest.current.state += 1;
        showState(next);
      },
      onChanged: refetch,
      onClosed() {
        setStreamClosed(true);
      },
      // `changed` events sent while the stream was down are lost (AC 3); the
      // daemon sends a fresh state on connect.
      onReconnected() {
        loadMissed();
        refetch('exercises');
        refetch('config');
      },
    });
    void loadState();
    refetch('exercises');
    refetch('config');
    loadMissed();
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, []);

  function announce(text: string): void {
    announcements.current += 1;
    setAnnouncement({ id: announcements.current, text });
  }

  function run<Result>(
    key: string,
    action: ActionName,
    call: () => Promise<Result>,
    announcementFor: (result: Result) => string,
  ): void {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setActions((current) => ({
      ...current,
      [key]: { busy: true, error: null, confirming: false },
    }));
    const settle = (status: ActionStatus | null) => {
      inFlight.current.delete(key);
      if (!mounted.current) return;
      setActions((current) => {
        const others = Object.fromEntries(
          Object.entries(current).filter(([other]) => other !== key),
        );
        return status ? { ...others, [key]: status } : others;
      });
    };
    call().then(
      (result) => {
        const confirming = { busy: false, error: null, confirming: true };
        settle(confirming);
        if (!mounted.current) return;
        announce(announcementFor(result));
        // Without the event stream the view would not see the change.
        void loadState().then(() => {
          if (!mounted.current) return;
          setActions((current) =>
            current[key] === confirming
              ? clearErrors(current, (other) => other === key)
              : current,
          );
        });
        if (key.startsWith('missed:')) loadMissed();
      },
      (error: unknown) => {
        if (!(error instanceof ApiError)) {
          settle(null);
          throw error;
        }
        settle({
          busy: false,
          error: actionErrorText(action, error.failure),
          confirming: false,
        });
      },
    );
  }

  const failedOnLoad =
    (failed.state && !state) ||
    (failed.exercises && !exercises) ||
    (failed.config && !config) ||
    (failed.reminders && !missed);
  if (failedOnLoad) return { status: 'unreachable' };
  if (!state || !exercises || !config || !missed) return { status: 'loading' };

  const suggestionOf = (reminder: Reminder) =>
    usableSuggestionText(reminder.suggestion, exercises) ?? '';

  return {
    status: 'ready',
    state,
    exercises,
    config,
    missed,
    streamClosed,
    refetchFailed: (['reminders', 'exercises', 'config'] as const).filter(
      (kind) => failed[kind],
    ),
    announcement,
    cardAction: actions[CARD] ?? idle,
    pauseAction: actions[PAUSE] ?? idle,
    missedAction: (reminderId) => actions[missedKey(reminderId)] ?? idle,
    onDone(reminder) {
      const logged = suggestionOf(reminder);
      run(
        CARD,
        'done',
        () => api.done(reminder.id),
        () => `Logged ${logged}.`,
      );
    },
    onSnooze(reminder) {
      run(
        CARD,
        'snooze',
        () => api.snooze(reminder.id),
        (response) =>
          response.reminder.snoozedUntil
            ? `Snoozed until ${formatDueTime(response.reminder.snoozedUntil, new Date())}.`
            : 'Snoozed.',
      );
    },
    onSkip(reminder, request) {
      run(
        CARD,
        'skip',
        () => api.skip(reminder.id, request),
        () => 'Skipped.',
      );
    },
    onDoneMissed(reminder) {
      const logged = suggestionOf(reminder);
      const time = formatClockTime(reminder.scheduledFor);
      run(
        missedKey(reminder.id),
        'done',
        () => api.done(reminder.id),
        () => `Logged ${logged} for the ${time} reminder.`,
      );
    },
    onSkipMissed(reminder, request) {
      const time = formatClockTime(reminder.scheduledFor);
      run(
        missedKey(reminder.id),
        'skip',
        () => api.skip(reminder.id, request),
        () => `Skipped the ${time} reminder.`,
      );
    },
    onPause(request) {
      run(
        PAUSE,
        'pause',
        () => api.pause(request),
        (response) =>
          `Paused until ${formatDueTime(response.pause.until, new Date())}.`,
      );
    },
    onResume() {
      run(
        PAUSE,
        'resume',
        () => api.resume(),
        () => 'Resumed.',
      );
    },
  };
}
