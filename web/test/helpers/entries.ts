import { screen, within } from '@testing-library/preact';
import type { Exercise, LogEntry } from '../../../src/api/contract';
import {
  OPEN_REMINDER_ID,
  PLANK_ID,
  PUSH_UPS_ID,
  exerciseWith,
  isoFromLocalTime,
} from './state';

export const ENTRY_1035_ID = '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9';
export const ENTRY_0958_ID = '2c3d4e5f-6071-4829-93a4-b5c6d7e8f90a';
export const ENTRY_0840_ID = '3d4e5f60-7182-493a-a4b5-c6d7e8f90a1b';
export const ENTRY_0815_ID = '4e5f6071-8293-4a4b-b5c6-d7e8f90a1b2c';
// An entry the daemon stores during a test, by a Done or a log.
export const NEW_ENTRY_ID_AT_1059 = '60718293-a4b5-4c6d-97e8-f90a1b2c3d4e';
export const OLD_PUSH_UPS_ID = '5f607182-93a4-4b5c-86d7-e8f90a1b2c3d';

// An archived exercise that still has entries (UI draft §3.5).
export const oldPushUps: Exercise = exerciseWith({
  id: OLD_PUSH_UPS_ID,
  name: 'Old push-ups',
  active: false,
  hasEntries: true,
});

export function entryWith(overrides: Partial<LogEntry>): LogEntry {
  return {
    id: ENTRY_1035_ID,
    exerciseId: PUSH_UPS_ID,
    amount: 20,
    at: isoFromLocalTime(10, 35),
    ...overrides,
  };
}

// The UI draft's day (§3.3, §3.4); it is 11:00. The 10:35 entry was logged at
// 10:35:42 for the open reminder, with sets and a note.
export const pushUpsAt1035 = entryWith({
  sets: 2,
  at: new Date(2026, 10, 19, 10, 35, 42).toISOString(),
  reminderId: OPEN_REMINDER_ID,
  note: 'Slow tempo, full range',
});
export const plankAt0958 = entryWith({
  id: ENTRY_0958_ID,
  exerciseId: PLANK_ID,
  amount: 45,
  at: isoFromLocalTime(9, 58),
});
export const pushUpsAt0840 = entryWith({
  id: ENTRY_0840_ID,
  amount: 25,
  at: isoFromLocalTime(8, 40),
});
export const oldPushUpsAt0815 = entryWith({
  id: ENTRY_0815_ID,
  exerciseId: OLD_PUSH_UPS_ID,
  amount: 10,
  at: isoFromLocalTime(8, 15),
});

export const todaysEntries = [pushUpsAt1035, plankAt0958, pushUpsAt0840];

// The query the Today view loads its day with (AC 5).
export function dayQuery(date: string, offset = 0) {
  return { from: date, to: date, limit: 500, offset };
}

function normalized(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// The text a reader sees: element boundaries read as a gap, as CSS lays the
// row's time and text apart (UI draft §3.4); buttons are left out.
export function shownText(element: Element): string {
  const parts: string[] = [];
  for (const node of element.childNodes) {
    if (node instanceof Element) {
      if (node.tagName !== 'BUTTON') parts.push(` ${shownText(node)} `);
    } else {
      parts.push(node.textContent ?? '');
    }
  }
  return normalized(parts.join(''));
}

export function entriesHeading(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Today’s entries' });
}

export function entriesSection(): HTMLElement {
  const section = entriesHeading().closest('section');
  if (!section) throw new Error('“Today’s entries” is in no <section>');
  return section;
}

// The first list after the section's h3 `heading`.
function listUnder(heading: 'Totals' | 'Entries'): HTMLElement {
  const section = entriesSection();
  const subheading = within(section).getByRole('heading', {
    level: 3,
    name: heading,
  });
  const list = within(section)
    .getAllByRole('list')
    .find(
      (candidate) =>
        subheading.compareDocumentPosition(candidate) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    );
  if (!list) throw new Error(`no list under the ${heading} heading`);
  return list;
}

export function totalsLines(): string[] {
  return within(listUnder('Totals'))
    .getAllByRole('listitem')
    .map((line) => shownText(line));
}

export function entryRows(): HTMLElement[] {
  return within(listUnder('Entries')).getAllByRole('listitem');
}

export function entryRow(index: number): HTMLElement {
  const row = entryRows()[index];
  if (!row) throw new Error(`no entry row ${String(index)}`);
  return row;
}

// Each row's text without its buttons, top to bottom.
export function entryRowTexts(): string[] {
  return entryRows().map((row) => shownText(row));
}

export function entryButton(
  action: 'Edit' | 'Delete',
  entry: string,
): HTMLElement {
  return screen.getByRole('button', { name: `${action}, ${entry} entry` });
}

// The edit form, labelled by its h4 `Edit the HH:MM entry` (UI draft §3.5).
export function entryEditForm(time: string): HTMLElement {
  return screen.getByRole('form', { name: `Edit the ${time} entry` });
}

export function queryEntryEditForms(): HTMLElement[] {
  return screen.queryAllByRole('form', { name: /^Edit the \d\d:\d\d entry$/ });
}

// The delete confirmation, labelled by its question (UI draft §3.6).
export function deleteConfirmation(entry: string): HTMLElement {
  return screen.getByRole('group', { name: `Delete the ${entry} entry?` });
}

export function queryDeleteConfirmations(): HTMLElement[] {
  return screen.queryAllByRole('group', { name: /^Delete the .* entry\?$/ });
}

// The `Error:` line of a field, read through its aria-describedby.
export function fieldError(field: HTMLElement): string | null {
  const ids = (field.getAttribute('aria-describedby') ?? '').split(' ');
  const line = ids
    .map((id) => document.getElementById(id))
    .find((element) => element?.textContent.trim().startsWith('Error:'));
  return line ? normalized(line.textContent) : null;
}

export const editHints = {
  reps: 'Reps, 1 to 10000.',
  seconds: 'Seconds, 1 to 10000.',
  sets: 'Optional, 1 to 100. Leave it empty for none.',
  time: 'Today, up to now.',
  note: 'Optional, one line, up to 500 characters.',
};

export const entriesRefreshFailed =
  'Couldn’t refresh today’s entries. Check that DeskReps is running, then reload the page.';
