import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  ChangedEvent,
  Config,
  Exercise,
  LogEntry,
  NewEntry,
  PauseRequest,
  Reminder,
  SkipRequest,
  StateResponse,
} from '../../../../src/api/contract';
import { ApiError, type ApiClient, type ApiFailure } from '../../api/client';
import type { ShownLogFailure } from '../../components/organisms/LogForm';
import type { LogPlaceFocusRequest } from '../../components/organisms/LogPlace';
import type {
  EntryFocusRequest,
  EntryFocusTarget,
  EntryPanel,
} from '../../components/organisms/TodaysEntries';
import { actionErrorText, type ActionName } from '../../logic/actionError';
import { showsDesktopNotifications } from '../../logic/browserNotification';
import { entryChanges } from '../../logic/entryEdit';
import { formatClockTime } from '../../logic/formatClockTime';
import { formatDueTime } from '../../logic/formatDueTime';
import { localDate } from '../../logic/localDate';
import {
  RESOLVED_BEFORE_OPENING_NOTICE,
  clockValue,
  closedElsewhereNotice,
  fireTimeToday,
  logConfirmation,
  logFormPrefill,
  notOpenOfferText,
  placeEditFailure,
  placeLogFailure,
  type LogFormValues,
  type LogTimeRule,
} from '../../logic/logForm';
import { isSameState } from '../../logic/sameState';
import { usableSuggestionText } from '../../logic/suggestion';
import {
  entryAmountText,
  entryLabel,
  withEntry,
  withoutEntry,
} from '../../logic/todaysEntries';
import type { NotificationPermissionControl } from '../useNotificationPermission';

export type RefetchKind = ChangedEvent['kind'];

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

// An openLogForm event, for the view to open the form once it is ready.
export interface LogFormRequest {
  // A new id for each event, even for the same reminder.
  id: number;
  reminderId: string;
}

// The one log form open in the view (GH-23 UI draft §3).
export interface LogFormStatus {
  // A new id for each form opened for a new target.
  id: number;
  // The reminder the form logs for; null for a manual form, and once the
  // form offers to log without it (AC 6).
  reminder: Reminder | null;
  withoutReminder: boolean;
  openedBy: 'button' | 'event';
  initialValues: LogFormValues;
  rule: LogTimeRule;
  // A new value moves focus to the form again.
  focusRequest: number;
  busy: boolean;
  failure: ShownLogFailure | null;
}

// The offer to turn on notifications, shown while the permission is
// undecided (GH-55 AC 1, UI draft §3).
export interface NotificationOfferStatus {
  // True while the browser's prompt is open.
  asking: boolean;
  // False while no desktop notification shows instead (§5).
  desktopNotifications: boolean;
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
  logForm: LogFormStatus | null;
  // The confirmation or notice line under the Log button.
  logStatus: string | null;
  logFocus: LogPlaceFocusRequest | null;
  // Set while a form the openLogForm event opened waits in a hidden tab.
  logFormMarker: boolean;
  // Null opens a manual form.
  onOpenLog: (reminder: Reminder | null) => void;
  onLogSubmit: (entry: NewEntry, exercise: Exercise) => void;
  onLogCancel: () => void;
  // Today's entries (GH-7): the local date they are for, newest first.
  entriesDate: string;
  entries: readonly LogEntry[];
  entryPanel: EntryPanel | null;
  entryBusy: boolean;
  entryFailure: ShownLogFailure | null;
  deleteError: string | null;
  entryFocus: EntryFocusRequest | null;
  onOpenEntryPanel: (panel: EntryPanel) => void;
  onCloseEntryPanel: () => void;
  onSaveEntry: (entry: LogEntry, values: LogFormValues) => void;
  onDeleteEntry: (entry: LogEntry) => void;
  notificationOffer: NotificationOfferStatus | null;
  onTurnOnNotifications: () => void;
}

// The entries of one local date, as one complete set of pages.
interface EntriesDay {
  date: string;
  entries: readonly LogEntry[];
}

export type TodayViewModel =
  { status: 'loading' } | { status: 'unreachable' } | TodayReady;

type Resource = 'state' | RefetchKind;

const idle: ActionStatus = { busy: false, error: null, confirming: false };
const CARD = 'card';
const PAUSE = 'pause';
const missedKey = (reminderId: string) => `missed:${reminderId}`;
// The most GET /api/entries returns at once (decisions 2026-11-28).
const ENTRIES_PAGE_LIMIT = 500;
// Spoken when the browser's prompt is answered (GH-55 UI draft §3.2).
const permissionAnswers: Record<
  Exclude<NotificationPermission, 'default'>,
  string
> = {
  granted:
    'Notifications are on. Reminders show as browser notifications while this tab is open.',
  denied:
    'Notifications are blocked. Reminders show as desktop notifications. To allow them later, use the site settings in the address bar.',
};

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

export function useToday(
  api: ApiClient,
  notifications: NotificationPermissionControl,
  logFormRequest: LogFormRequest | null,
  onLogFormRequestTaken: (requestId: number) => void,
): TodayViewModel {
  const [state, setState] = useState<StateResponse>();
  const [exercises, setExercises] = useState<readonly Exercise[]>();
  const [config, setConfig] = useState<Config>();
  const [missed, setMissed] = useState<readonly Reminder[]>();
  const [failed, setFailed] = useState<Record<Resource, boolean>>({
    state: false,
    exercises: false,
    config: false,
    reminders: false,
    entries: false,
  });
  const [streamClosed, setStreamClosed] = useState(false);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [actions, setActions] = useState<Record<string, ActionStatus>>({});
  const [logForm, setLogForm] = useState<LogFormStatus | null>(null);
  const [logStatus, setLogStatus] = useState<string | null>(null);
  const [logFocus, setLogFocus] = useState<LogPlaceFocusRequest | null>(null);
  const [logFormMarker, setLogFormMarker] = useState(false);
  const [entriesDay, setEntriesDay] = useState<EntriesDay>();
  const [entryPanel, setEntryPanel] = useState<EntryPanel | null>(null);
  const [entryBusy, setEntryBusy] = useState(false);
  const [entryFailure, setEntryFailure] = useState<ShownLogFailure | null>(
    null,
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [entryFocus, setEntryFocus] = useState<EntryFocusRequest | null>(null);
  const [askingPermission, setAskingPermission] = useState(false);

  const mounted = useRef(true);
  // Only the newest request of each kind may land, so a slow old answer never
  // overwrites a newer one.
  const latestRequest = useRef<Record<Resource, number>>({
    state: 0,
    exercises: 0,
    config: 0,
    reminders: 0,
    entries: 0,
  });
  const shownDate = useRef(localDate(new Date()));
  const inFlight = useRef(new Set<string>());
  const announcements = useRef(0);
  const shownState = useRef<StateResponse | null>(null);
  const shownExercises = useRef<readonly Exercise[]>([]);
  const shownMissed = useRef<readonly Reminder[]>([]);
  // Missed-list requests under way: the close-from-elsewhere check waits for
  // them, since a reminder that turned missed shows only there (gap 1).
  const missedInFlight = useRef(0);
  const openLog = useRef<LogFormStatus | null>(null);
  const logIds = useRef(0);
  const nextLogId = () => ++logIds.current;
  const shownDay = useRef<EntriesDay | null>(null);
  const openEntry = useRef<EntryPanel | null>(null);
  const entryInFlight = useRef(false);
  const entryIds = useRef(0);
  const nextEntryId = () => ++entryIds.current;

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
    missedInFlight.current += 1;
    void load(
      'reminders',
      () => api.getMissedReminders(shownDate.current),
      (response) => {
        shownMissed.current = response.reminders;
        setMissed(response.reminders);
        setActions((current) =>
          clearErrors(current, (key) => key.startsWith('missed:')),
        );
      },
    ).finally(() => {
      missedInFlight.current -= 1;
      closeIfResolvedElsewhere();
    });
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
            shownExercises.current = response.exercises;
            setExercises(response.exercises);
          },
        );
        break;
      case 'config':
        void load('config', () => api.getConfig(), setConfig);
        break;
      case 'entries':
        loadEntries();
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
      loadEntries();
      // The entry is no longer today's, and the view shows only today
      // (GH-7 UI draft Q16).
      if (openEntry.current) {
        showEntryPanel(null);
        moveEntryFocus({ kind: 'heading' });
        announce('Edit closed: a new day started.');
      }
    }
    closeIfResolvedElsewhere();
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
        loadEntries();
      },
      // The app hands the event over as `logFormRequest`, also when it
      // arrives on another view (UI draft Q15).
      onOpenLogForm: () => undefined,
      // The app shows and closes browser notifications on every view.
      onShowNotification: () => undefined,
      onCloseNotification: () => undefined,
    });
    void loadState();
    refetch('exercises');
    refetch('config');
    loadMissed();
    loadEntries();
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const clearMarker = () => {
      if (document.visibilityState === 'visible') setLogFormMarker(false);
    };
    document.addEventListener('visibilitychange', clearMarker);
    return () => {
      document.removeEventListener('visibilitychange', clearMarker);
    };
  }, []);

  const loaded = !!state && !!exercises && !!config && !!missed && !!entriesDay;
  useEffect(() => {
    if (!logFormRequest || !loaded) return;
    onLogFormRequestTaken(logFormRequest.id);
    const reminder = [
      shownState.current?.openReminder,
      ...shownMissed.current,
    ].find((shown) => shown?.id === logFormRequest.reminderId);
    if (reminder) {
      openLogForm(reminder, 'event');
    } else {
      setLogStatus(RESOLVED_BEFORE_OPENING_NOTICE);
      announce(RESOLVED_BEFORE_OPENING_NOTICE);
    }
  }, [logFormRequest, loaded]);

  function showLogForm(next: LogFormStatus | null): void {
    openLog.current = next;
    setLogForm(next);
  }

  // Changes the form only while it is still the one `formId` names.
  function updateLogForm(
    formId: number,
    change: (form: LogFormStatus) => LogFormStatus,
  ): void {
    const form = openLog.current;
    if (form?.id === formId) showLogForm(change(form));
  }

  function closeLogForm(
    status: string | null,
    focusTarget: LogPlaceFocusRequest['target'],
  ): void {
    showLogForm(null);
    setLogFormMarker(false);
    setLogStatus(status);
    if (status) announce(status);
    setLogFocus({ id: nextLogId(), target: focusTarget });
  }

  // At most one form per tab: the same reminder keeps the form and its
  // input, any other target replaces it (AC 1, UI draft Q3). `openedBy` is
  // the latest open's, so Cancel returns focus to the button last pressed.
  function openLogForm(
    reminder: Reminder | null,
    openedBy: LogFormStatus['openedBy'],
  ): void {
    const form = openLog.current;
    // A form being sent is not replaced; the request is dropped, not queued
    // (decisions 2026-12-02).
    if (form?.busy) return;
    if (openedBy === 'event' && document.visibilityState === 'hidden') {
      setLogFormMarker(true);
    }
    if (form && reminder && form.reminder?.id === reminder.id) {
      showLogForm({ ...form, openedBy, focusRequest: nextLogId() });
      return;
    }
    const now = new Date();
    showLogForm({
      id: nextLogId(),
      reminder,
      withoutReminder: false,
      openedBy,
      initialValues: logFormPrefill(
        reminder ? reminder.suggestion : shownState.current?.suggestion,
        shownExercises.current,
        now,
      ),
      rule: {
        openedTime: clockValue(now),
        fireTime: reminder && fireTimeToday(reminder, now),
      },
      focusRequest: nextLogId(),
      busy: false,
      failure: null,
    });
    setLogStatus(null);
  }

  // A form for a reminder closes once the reminder is neither open nor among
  // today's missed ones; it waits while its own log or a missed-list refetch
  // is under way, so their answers decide first (AC 7, UI draft Q4).
  function closeIfResolvedElsewhere(): void {
    const form = openLog.current;
    if (!mounted.current || !form?.reminder || form.busy) return;
    if (missedInFlight.current > 0) return;
    const { id } = form.reminder;
    const stillOpen =
      shownState.current?.openReminder?.id === id ||
      shownMissed.current.some((reminder) => reminder.id === id);
    if (!stillOpen) {
      closeLogForm(closedElsewhereNotice(form.reminder), 'log-button');
    }
  }

  function submitLog(entry: NewEntry, exercise: Exercise): void {
    const form = openLog.current;
    if (!form || form.busy) return;
    const { id: formId, reminder } = form;
    showLogForm({ ...form, busy: true, failure: null });
    api
      .logEntries({
        entries: [entry],
        ...(reminder ? { reminderId: reminder.id } : {}),
      })
      .then(
        (response) => {
          if (!mounted.current) return;
          const confirmation = logConfirmation({
            exercise,
            entry,
            formReminder: reminder,
            resolved: response.reminder,
          });
          if (openLog.current?.id === formId) {
            closeLogForm(confirmation, 'log-button');
          } else {
            announce(confirmation);
          }
          void loadState();
          loadMissed();
          loadEntries();
        },
        (error: unknown) => {
          if (!(error instanceof ApiError)) {
            updateLogForm(formId, (current) => ({ ...current, busy: false }));
            throw error;
          }
          if (!mounted.current) return;
          const { failure } = error;
          if (
            reminder &&
            failure.kind === 'daemon' &&
            failure.code === 'reminder_not_open'
          ) {
            updateLogForm(formId, (current) => ({
              ...current,
              reminder: null,
              withoutReminder: true,
              rule: { ...current.rule, fireTime: null },
              busy: false,
              failure: {
                id: nextLogId(),
                field: null,
                text: notOpenOfferText(reminder, failure.message),
              },
            }));
            return;
          }
          updateLogForm(formId, (current) => ({
            ...current,
            busy: false,
            failure: { id: nextLogId(), ...placeLogFailure(failure) },
          }));
          closeIfResolvedElsewhere();
        },
      );
  }

  // The prompt's answer is announced; a dismissed prompt leaves the offer as
  // it was (UI draft §3.2).
  function turnOnNotifications(): void {
    setAskingPermission(true);
    notifications.request().then(
      (answer) => {
        if (!mounted.current) return;
        setAskingPermission(false);
        if (answer !== 'default') announce(permissionAnswers[answer]);
      },
      () => {
        if (mounted.current) setAskingPermission(false);
      },
    );
  }

  function announce(text: string): void {
    announcements.current += 1;
    setAnnouncement({ id: announcements.current, text });
  }

  // Every page of the date's entries; only a complete set is shown, so the
  // totals never show half a day (GH-7 UI draft §3.2).
  async function fetchDay(date: string): Promise<LogEntry[]> {
    const entries: LogEntry[] = [];
    for (;;) {
      const page = await api.getEntries({
        from: date,
        to: date,
        limit: ENTRIES_PAGE_LIMIT,
        offset: entries.length,
      });
      entries.push(...page.entries);
      // An empty page ends it too: entries deleted between two pages leave
      // the total short of what is left.
      if (entries.length >= page.total || page.entries.length === 0) {
        return entries;
      }
    }
  }

  function loadEntries(): void {
    const date = shownDate.current;
    void load(
      'entries',
      () => fetchDay(date),
      (entries) => {
        showDay({ date, entries });
      },
    );
  }

  // An open form or confirmation whose entry left the list elsewhere closes;
  // one whose edit or delete is under way waits for its answer (§3.7).
  function showDay(next: EntriesDay): void {
    const shown = shownDay.current;
    const panel = openEntry.current;
    if (panel && !entryInFlight.current && shown?.date === next.date) {
      const left = shown.entries.find((entry) => entry.id === panel.entryId);
      if (left && !next.entries.some((entry) => entry.id === left.id)) {
        showEntryPanel(null);
        announce(
          `The ${entryLabel(left, shownExercises.current)} entry was deleted or moved elsewhere.`,
        );
      }
    }
    shownDay.current = next;
    setEntriesDay(next);
  }

  // A write's own answer counts as newer than any entries request under way.
  function showWrittenEntries(
    change: (entries: readonly LogEntry[]) => LogEntry[],
  ): void {
    const shown = shownDay.current;
    if (!shown) return;
    latestRequest.current.entries += 1;
    showDay({ date: shown.date, entries: change(shown.entries) });
  }

  function showEntryPanel(next: EntryPanel | null): void {
    openEntry.current = next;
    setEntryPanel(next);
    setEntryFailure(null);
    setDeleteError(null);
  }

  function moveEntryFocus(target: EntryFocusTarget): void {
    setEntryFocus({ id: nextEntryId(), target });
  }

  function sendEntryWrite<Result>(
    call: () => Promise<Result>,
    onStored: (result: Result, panel: EntryPanel | null) => void,
    onFailed: (failure: ApiFailure, panel: EntryPanel | null) => void,
  ): void {
    if (entryInFlight.current) return;
    entryInFlight.current = true;
    const sentFrom = openEntry.current;
    setEntryBusy(true);
    const settle = () => {
      entryInFlight.current = false;
      if (mounted.current) setEntryBusy(false);
    };
    call().then(
      (result) => {
        settle();
        if (!mounted.current) return;
        onStored(result, sentFrom);
        loadEntries();
      },
      (error: unknown) => {
        settle();
        if (!(error instanceof ApiError)) throw error;
        if (mounted.current) onFailed(error.failure, sentFrom);
      },
    );
  }

  // The entry is gone either way, so the row goes; focus follows it in the
  // list (§3.6, §5).
  function showEntryGone(
    entry: LogEntry,
    sentFrom: EntryPanel | null,
    announcement: string,
  ): void {
    if (openEntry.current === sentFrom) showEntryPanel(null);
    showWrittenEntries((entries) => withoutEntry(entries, entry.id));
    announce(announcement);
  }

  function saveEntry(entry: LogEntry, values: LogFormValues): void {
    if (entryInFlight.current) return;
    const changes = entryChanges(entry, values);
    if (!changes) {
      showEntryPanel(null);
      moveEntryFocus({ kind: 'edit', entryId: entry.id });
      announce('No changes to save.');
      return;
    }
    setEntryFailure(null);
    sendEntryWrite(
      () => api.updateEntry(entry.id, changes),
      (saved, sentFrom) => {
        showWrittenEntries((entries) => withEntry(entries, saved));
        if (openEntry.current === sentFrom) {
          showEntryPanel(null);
          moveEntryFocus({ kind: 'edit', entryId: saved.id });
        }
        announce(
          `Saved ${entryAmountText(saved, shownExercises.current)} at ${formatClockTime(saved.at)}.`,
        );
      },
      (failure, sentFrom) => {
        if (failure.kind === 'daemon' && failure.code === 'not_found') {
          showEntryGone(
            entry,
            sentFrom,
            `Couldn’t save: the ${formatClockTime(entry.at)} entry was deleted elsewhere.`,
          );
          loadEntries();
          return;
        }
        if (openEntry.current === sentFrom) {
          setEntryFailure({ id: nextEntryId(), ...placeEditFailure(failure) });
        }
      },
    );
  }

  function deleteEntry(entry: LogEntry): void {
    const label = entryLabel(entry, shownExercises.current);
    setDeleteError(null);
    sendEntryWrite(
      () => api.deleteEntry(entry.id),
      (_none, sentFrom) => {
        showEntryGone(entry, sentFrom, `Deleted the ${label} entry.`);
      },
      (failure, sentFrom) => {
        if (failure.kind === 'daemon' && failure.code === 'not_found') {
          showEntryGone(
            entry,
            sentFrom,
            `The ${label} entry was already deleted.`,
          );
          loadEntries();
          return;
        }
        if (openEntry.current === sentFrom) {
          setDeleteError(actionErrorText('delete', failure));
        }
      },
    );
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
        if (action === 'done') loadEntries();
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
    (failed.reminders && !missed) ||
    (failed.entries && !entriesDay);
  if (failedOnLoad) return { status: 'unreachable' };
  if (!state || !exercises || !config || !missed || !entriesDay) {
    return { status: 'loading' };
  }

  const suggestionOf = (reminder: Reminder) =>
    usableSuggestionText(reminder.suggestion, exercises) ?? '';

  return {
    status: 'ready',
    state,
    exercises,
    config,
    missed,
    streamClosed,
    refetchFailed: (
      ['reminders', 'entries', 'exercises', 'config'] as const
    ).filter((kind) => failed[kind]),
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
    logForm,
    logStatus,
    logFocus,
    logFormMarker,
    onOpenLog(reminder) {
      openLogForm(reminder, 'button');
    },
    onLogSubmit: submitLog,
    onLogCancel() {
      if (openLog.current && !openLog.current.busy) {
        closeLogForm(null, 'opener');
      }
    },
    entriesDate: entriesDay.date,
    entries: entriesDay.entries,
    entryPanel,
    entryBusy,
    entryFailure,
    deleteError,
    entryFocus,
    onOpenEntryPanel(panel) {
      if (!entryInFlight.current) showEntryPanel(panel);
    },
    onCloseEntryPanel() {
      const closed = openEntry.current;
      if (!closed || entryInFlight.current) return;
      showEntryPanel(null);
      moveEntryFocus(closed);
    },
    onSaveEntry: saveEntry,
    onDeleteEntry: deleteEntry,
    notificationOffer:
      notifications.permission === 'default'
        ? {
            asking: askingPermission,
            desktopNotifications: showsDesktopNotifications(state.warnings),
          }
        : null,
    onTurnOnNotifications: turnOnNotifications,
  };
}
