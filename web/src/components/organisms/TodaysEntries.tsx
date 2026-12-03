import { useEffect, useId, useLayoutEffect, useRef } from 'preact/hooks';
import type { Exercise, LogEntry } from '../../../../src/api/contract';
import { formatClockTime } from '../../logic/formatClockTime';
import type { LogFormValues } from '../../logic/logForm';
import {
  deleteConfirmationText,
  entryLabel,
  entrySummary,
  entryTotals,
} from '../../logic/todaysEntries';
import { Button } from '../atoms/Button';
import { Confirmation } from '../molecules/Confirmation';
import { useFocusOnChange } from '../useFocusOnChange';
import { EntryEditForm } from './EntryEditForm';
import type { ShownLogFailure } from './LogForm';

// The one edit form or delete confirmation open in the list (GH-7 UI draft
// §3.5).
export interface EntryPanel {
  kind: 'edit' | 'delete';
  entryId: string;
}

export type EntryFocusTarget = EntryPanel | { kind: 'heading' };

export interface EntryFocusRequest {
  // A new id moves focus again, even to the same target.
  id: number;
  target: EntryFocusTarget;
}

interface TodaysEntriesProps {
  // The local date the entries are for.
  date: string;
  // Newest first, as shown.
  entries: readonly LogEntry[];
  // As fetched, archived ones included.
  exercises: readonly Exercise[];
  panel: EntryPanel | null;
  // While an edit or delete is sent, every row's Edit and Delete are busy
  // too, so its answer always has its form or confirmation to land in.
  busy: boolean;
  editFailure: ShownLogFailure | null;
  deleteError: string | null;
  focus: EntryFocusRequest | null;
  onOpen: (panel: EntryPanel) => void;
  onClose: () => void;
  onSave: (entry: LogEntry, values: LogFormValues) => void;
  onDelete: (entry: LogEntry) => void;
}

function keyOf(target: EntryFocusTarget): string {
  return target.kind === 'heading'
    ? target.kind
    : `${target.kind}:${target.entryId}`;
}

// Today's entries with their totals (GH-7 UI draft §3.3).
export function TodaysEntries({
  date,
  entries,
  exercises,
  panel,
  busy,
  editFailure,
  deleteError,
  focus,
  onOpen,
  onClose,
  onSave,
  onDelete,
}: TodaysEntriesProps) {
  const headingId = useId();
  const focusTargets = useRef(new Map<string, HTMLElement>());
  const targetRef = (target: EntryFocusTarget) => {
    const key = keyOf(target);
    return (element: HTMLElement | null) => {
      if (element) focusTargets.current.set(key, element);
      else focusTargets.current.delete(key);
    };
  };
  const shownDate = useRef(date);
  const shownIds = useRef<readonly string[]>([]);
  // The row focus was last in; null once it moved to the heading.
  const focusedId = useRef<string | null>(null);

  // When the row with focus leaves the list, focus moves to the next row's
  // Edit, else the previous one's, in the order shown before; else, and on a
  // new day, to the heading (UI draft §5).
  const sectionRef = useFocusOnChange<HTMLElement>(
    `${date} ${entries.map((entry) => entry.id).join(' ')}`,
    () => {
      const heading = focusTargets.current.get('heading') ?? null;
      if (date !== shownDate.current) return heading;
      const goneId = focusedId.current;
      const isShown = (entryId: string) =>
        entries.some((entry) => entry.id === entryId);
      if (goneId === null || isShown(goneId)) return null;
      const position = shownIds.current.indexOf(goneId);
      const neighbour =
        shownIds.current.slice(position + 1).find(isShown) ??
        shownIds.current.slice(0, position).reverse().find(isShown);
      return (
        (neighbour === undefined
          ? undefined
          : focusTargets.current.get(`edit:${neighbour}`)) ?? heading
      );
    },
  );

  useEffect(() => {
    shownDate.current = date;
    shownIds.current = entries.map((entry) => entry.id);
  });

  // Focus moves only while it is in the section or was lost with an element
  // that went, never away from what the user moved to meanwhile.
  useLayoutEffect(() => {
    if (!focus) return;
    const active = document.activeElement;
    const inSection =
      active !== null && (sectionRef.current?.contains(active) ?? false);
    if (inSection || active === null || active === document.body) {
      focusTargets.current.get(keyOf(focus.target))?.focus();
    }
  }, [focus]);

  return (
    <section
      ref={sectionRef}
      class="todays-entries"
      aria-labelledby={headingId}
    >
      <h2
        ref={targetRef({ kind: 'heading' })}
        id={headingId}
        class="section__heading"
        tabindex={-1}
        onFocus={() => {
          focusedId.current = null;
        }}
      >
        Today’s entries
      </h2>
      {entries.length === 0 ? (
        <p class="entries-empty">Nothing logged today.</p>
      ) : (
        <>
          <h3 class="section__subheading">Totals</h3>
          <ul class="entry-totals">
            {entryTotals(entries, exercises).map((total) => (
              <li key={total.exerciseId} class="entry-totals__item">
                <span class="entry-totals__name">{total.name}</span>
                <span class="entry-totals__amount">{total.amount}</span>
              </li>
            ))}
          </ul>
          <h3 class="section__subheading">Entries</h3>
          <ul class="entry-list">
            {entries.map((entry) => {
              const { id } = entry;
              const label = entryLabel(entry, exercises);
              const editing = panel?.kind === 'edit' && panel.entryId === id;
              const deleting = panel?.kind === 'delete' && panel.entryId === id;
              return (
                <li
                  key={id}
                  class={editing ? 'entry-row entry-row--editing' : 'entry-row'}
                  aria-busy={deleting && busy ? 'true' : undefined}
                  onFocusIn={() => {
                    focusedId.current = id;
                  }}
                >
                  {editing ? (
                    <EntryEditForm
                      entry={entry}
                      exercises={exercises}
                      busy={busy}
                      failure={editFailure}
                      onSubmit={(values) => {
                        onSave(entry, values);
                      }}
                      onCancel={onClose}
                    />
                  ) : (
                    <>
                      <div class="entry-row__text">
                        <p class="entry-row__main">
                          <span class="entry-row__time">
                            {formatClockTime(entry.at)}
                          </span>
                          {entrySummary(entry, exercises)}
                        </p>
                        {entry.note && (
                          <p class="entry-row__note">{entry.note}</p>
                        )}
                      </div>
                      {deleting ? (
                        <div class="entry-row__extra">
                          <Confirmation
                            question={`Delete the ${label} entry?`}
                            text={deleteConfirmationText(entry)}
                            confirmLabel="Delete"
                            cancelLabel="Cancel"
                            busy={busy}
                            error={deleteError}
                            onConfirm={() => {
                              onDelete(entry);
                            }}
                            onCancel={onClose}
                          />
                        </div>
                      ) : (
                        <div class="button-row">
                          <Button
                            ref={targetRef({ kind: 'edit', entryId: id })}
                            busy={busy}
                            label={`Edit, ${label} entry`}
                            onClick={() => {
                              onOpen({ kind: 'edit', entryId: id });
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            ref={targetRef({ kind: 'delete', entryId: id })}
                            busy={busy}
                            label={`Delete, ${label} entry`}
                            onClick={() => {
                              onOpen({ kind: 'delete', entryId: id });
                            }}
                          >
                            Delete
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
