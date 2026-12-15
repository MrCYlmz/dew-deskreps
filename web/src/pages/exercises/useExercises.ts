import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Exercise, StateResponse } from '../../../../src/api/contract';
import { ApiError, type ApiClient } from '../../api/client';
import type {
  ExerciseFocusRequest,
  ExerciseFocusTarget,
  ExercisePanel,
  ExerciseRowStatus,
} from '../../components/organisms/ActiveExercises';
import type { ShownFormFailure } from '../../components/organisms/ExerciseForm';
import { actionErrorText } from '../../logic/actionError';
import {
  addRequestFrom,
  changesFrom,
  placeFormFailure,
  type ExerciseFormValues,
} from '../../logic/exerciseForm';
import {
  exerciseListsOf,
  neighbourOf,
  withExercise,
} from '../../logic/exerciseList';
import { isSameExercise } from '../../logic/sameState';

export interface Announcement {
  id: number;
  text: string;
}

export interface ExercisesReady {
  status: 'ready';
  // Each by name, as shown.
  active: readonly Exercise[];
  archived: readonly Exercise[];
  // From /api/state, for the tab signal only; false while it is unknown.
  reminderPending: boolean;
  streamClosed: boolean;
  refetchFailed: boolean;
  announcement: Announcement | null;
  panel: ExercisePanel | null;
  formBusy: boolean;
  formFailure: ShownFormFailure | null;
  rowStatus: (exerciseId: string) => ExerciseRowStatus;
  focus: ExerciseFocusRequest | null;
  onOpen: (panel: ExercisePanel) => void;
  onClose: () => void;
  onAdd: (values: ExerciseFormValues) => void;
  onSave: (exercise: Exercise, values: ExerciseFormValues) => void;
  onToggleDisabled: (exercise: Exercise) => void;
  onRemove: (exercise: Exercise) => void;
}

// Shown in every status (UI draft §2).
interface ExercisesSignals {
  reminderPending: boolean;
  streamClosed: boolean;
}

export type ExercisesViewModel =
  | ({ status: 'loading' } & ExercisesSignals)
  | ({ status: 'unreachable' } & ExercisesSignals)
  | ExercisesReady;

type RowAction = 'toggle' | 'remove';

interface RowActionStatus {
  busy: boolean;
  error: string | null;
  // The exercise as shown when the action started: its error stays while a
  // refetch shows it unchanged (GH-5 AC 10 rule).
  shown: Exercise;
}

const rowKey = (action: RowAction, exerciseId: string) =>
  `${action}:${exerciseId}`;

export function useExercises(api: ApiClient): ExercisesViewModel {
  const [exercises, setExercises] = useState<readonly Exercise[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [state, setState] = useState<StateResponse>();
  const [streamClosed, setStreamClosed] = useState(false);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [panel, setPanel] = useState<ExercisePanel | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formFailure, setFormFailure] = useState<ShownFormFailure | null>(null);
  const [rowActions, setRowActions] = useState<Record<string, RowActionStatus>>(
    {},
  );
  const [focus, setFocus] = useState<ExerciseFocusRequest | null>(null);

  const mounted = useRef(true);
  // Only the newest answer of each kind may land, so a slow old one never
  // overwrites a newer one; a write's own answer counts as newest too.
  const latestList = useRef(0);
  const latestState = useRef(0);
  const shownExercises = useRef<readonly Exercise[]>([]);
  const openPanel = useRef<ExercisePanel | null>(null);
  const formInFlight = useRef(false);
  const rowsInFlight = useRef(new Set<string>());
  const counter = useRef(0);
  const nextId = () => ++counter.current;

  function announce(text: string): void {
    setAnnouncement({ id: nextId(), text });
  }

  function moveFocus(target: ExerciseFocusTarget): void {
    setFocus({ id: nextId(), target });
  }

  function open(next: ExercisePanel | null): void {
    openPanel.current = next;
    setPanel(next);
    setFormFailure(null);
    setRowActions((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([key, status]) => status.busy || !key.startsWith('remove:'),
        ),
      ),
    );
  }

  // Focus after an exercise leaves the active list (UI draft §4).
  function focusAfterRemoval(exerciseId: string): void {
    const { active } = exerciseListsOf(shownExercises.current);
    const neighbour = neighbourOf(active, exerciseId);
    moveFocus(
      neighbour ? { kind: 'edit', exerciseId: neighbour } : { kind: 'heading' },
    );
  }

  function show(next: readonly Exercise[]): void {
    const opened = openPanel.current;
    if (opened && opened.kind !== 'add') {
      const before = shownExercises.current.find(
        (exercise) => exercise.id === opened.exerciseId,
      );
      const after = next.find((exercise) => exercise.id === opened.exerciseId);
      if (before && !after?.active) {
        focusAfterRemoval(before.id);
        open(null);
        announce(`${before.name} was removed elsewhere.`);
      }
    }
    shownExercises.current = next;
    setExercises(next);
    setRowActions((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([, status]) => {
          if (status.busy) return true;
          const now = next.find(({ id }) => id === status.shown.id);
          return now !== undefined && isSameExercise(now, status.shown);
        }),
      ),
    );
  }

  function loadExercises(): void {
    const request = ++latestList.current;
    const isLatest = () => mounted.current && request === latestList.current;
    api.getExercises().then(
      (response) => {
        if (!isLatest()) return;
        setLoadFailed(false);
        show(response.exercises);
      },
      () => {
        if (isLatest()) setLoadFailed(true);
      },
    );
  }

  // Only for the tab signal: a state that cannot be fetched leaves it plain
  // and shows no error (decisions.md, gap 2).
  function loadState(): void {
    const request = ++latestState.current;
    api.getState().then(
      (next) => {
        if (mounted.current && request === latestState.current) setState(next);
      },
      () => undefined,
    );
  }

  function showWritten(written: Exercise): void {
    latestList.current += 1;
    show(withExercise(shownExercises.current, written));
  }

  // The API client is fixed for the page's lifetime, so the view loads and
  // subscribes once on mount; a layout effect, so the requests go out as the
  // view opens rather than after its first paint.
  useLayoutEffect(() => {
    mounted.current = true;
    const unsubscribe = api.subscribe({
      onState(next) {
        latestState.current += 1;
        setState(next);
      },
      onChanged(kind) {
        // hasEntries changes come as `changed: exercises` (A53).
        if (kind === 'exercises') loadExercises();
      },
      onClosed() {
        setStreamClosed(true);
      },
      // `changed` events sent while the stream was down are lost (GH-5 AC 3);
      // the daemon sends a fresh state on connect.
      onReconnected: loadExercises,
      // The app opens the log form on Today (UI draft GH-23 Q15).
      onOpenLogForm: () => undefined,
      // The app shows and closes browser notifications on every view.
      onShowNotification: () => undefined,
      onCloseNotification: () => undefined,
    });
    loadExercises();
    loadState();
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, []);

  function failureOf(error: unknown): ApiError {
    if (error instanceof ApiError) return error;
    throw error;
  }

  function submit(
    action: 'add' | 'save',
    call: () => Promise<Exercise>,
    onDone: (written: Exercise) => void,
  ): void {
    if (formInFlight.current) return;
    formInFlight.current = true;
    const submittedIn = openPanel.current;
    setFormBusy(true);
    setFormFailure(null);
    const settle = () => {
      formInFlight.current = false;
      if (mounted.current) setFormBusy(false);
    };
    call().then(
      (written) => {
        settle();
        if (!mounted.current) return;
        showWritten(written);
        if (openPanel.current === submittedIn) onDone(written);
        loadExercises();
      },
      (error: unknown) => {
        settle();
        const { failure } = failureOf(error);
        if (!mounted.current) return;
        if (openPanel.current === submittedIn) {
          setFormFailure({
            id: nextId(),
            ...placeFormFailure(action, failure),
          });
        }
        // The unit locks once the list shows the entries (decisions.md,
        // gap 1).
        if (
          failure.kind === 'daemon' &&
          failure.code === 'exercise_has_entries'
        ) {
          loadExercises();
        }
      },
    );
  }

  function runRowAction(
    action: RowAction,
    exercise: Exercise,
    call: () => Promise<Exercise>,
    onDone: (written: Exercise) => void,
    errorAction: 'disable' | 'enable' | 'remove',
  ): void {
    const key = rowKey(action, exercise.id);
    if (rowsInFlight.current.has(key)) return;
    rowsInFlight.current.add(key);
    setRowActions((current) => ({
      ...current,
      [key]: { busy: true, error: null, shown: exercise },
    }));
    const settle = (status: RowActionStatus | null) => {
      rowsInFlight.current.delete(key);
      if (!mounted.current) return;
      setRowActions((current) => {
        const others = Object.fromEntries(
          Object.entries(current).filter(([other]) => other !== key),
        );
        return status ? { ...others, [key]: status } : others;
      });
    };
    call().then(
      (written) => {
        settle(null);
        if (!mounted.current) return;
        onDone(written);
        showWritten(written);
        loadExercises();
      },
      (error: unknown) => {
        const { failure } = failureOf(error);
        settle({
          busy: false,
          error: actionErrorText(errorAction, failure),
          shown: exercise,
        });
      },
    );
  }

  if (!exercises) {
    const reminderPending = state?.openReminder?.status === 'pending';
    return loadFailed
      ? { status: 'unreachable', reminderPending, streamClosed }
      : { status: 'loading', reminderPending, streamClosed };
  }

  const { active, archived } = exerciseListsOf(exercises);

  return {
    status: 'ready',
    active,
    archived,
    reminderPending: state?.openReminder?.status === 'pending',
    streamClosed,
    refetchFailed: loadFailed,
    announcement,
    panel,
    formBusy,
    formFailure,
    rowStatus(exerciseId) {
      const toggle = rowActions[rowKey('toggle', exerciseId)];
      const remove = rowActions[rowKey('remove', exerciseId)];
      return {
        toggleBusy: toggle?.busy ?? false,
        toggleError: toggle?.error ?? null,
        removeBusy: remove?.busy ?? false,
        removeError: remove?.error ?? null,
      };
    },
    focus,
    onOpen: open,
    onClose() {
      const closed = openPanel.current;
      if (!closed) return;
      open(null);
      moveFocus(
        closed.kind === 'add'
          ? { kind: 'add' }
          : closed.kind === 'edit'
            ? { kind: 'edit', exerciseId: closed.exerciseId }
            : { kind: 'remove', exerciseId: closed.exerciseId },
      );
    },
    onAdd(values) {
      submit(
        'add',
        () => api.addExercise(addRequestFrom(values)),
        (added) => {
          open(null);
          moveFocus({ kind: 'edit', exerciseId: added.id });
          announce(`Added ${added.name}.`);
        },
      );
    },
    onSave(exercise, values) {
      const changes = changesFrom(exercise, values);
      if (!changes) {
        open(null);
        moveFocus({ kind: 'edit', exerciseId: exercise.id });
        announce('No changes to save.');
        return;
      }
      submit(
        'save',
        () => api.updateExercise(exercise.id, changes),
        (saved) => {
          open(null);
          moveFocus({ kind: 'edit', exerciseId: saved.id });
          announce(`Saved ${saved.name}.`);
        },
      );
    },
    onToggleDisabled(exercise) {
      const disabling = !exercise.disabled;
      runRowAction(
        'toggle',
        exercise,
        () => api.updateExercise(exercise.id, { disabled: disabling }),
        (written) => {
          announce(
            written.disabled
              ? `Disabled ${written.name}. It won’t be suggested.`
              : `Enabled ${written.name}.`,
          );
        },
        disabling ? 'disable' : 'enable',
      );
    },
    onRemove(exercise) {
      runRowAction(
        'remove',
        exercise,
        () => api.updateExercise(exercise.id, { active: false }),
        (removed) => {
          focusAfterRemoval(removed.id);
          open(null);
          announce(`Removed ${removed.name}. It’s in the archived list now.`);
        },
        'remove',
      );
    },
  };
}
