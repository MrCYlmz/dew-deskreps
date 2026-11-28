import { render, screen, within } from '@testing-library/preact';
import { App } from '../../src/App';
import type { FakeDaemon } from './fakeApiClient';
import { sectionOf } from './queries';
import {
  PLANK_ID,
  PULL_UPS_ID,
  SQUATS_ID,
  WALL_SIT_ID,
  exerciseWith,
} from './state';

// More of the UI draft's exercises (§3.2, §3.7), next to `pushUps`.
export const plankWithMax = exerciseWith({
  id: PLANK_ID,
  name: 'Plank',
  unit: 'seconds',
  category: 'core',
  defaultTarget: 45,
  maxTarget: 90,
});
export const pullUps = exerciseWith({
  id: PULL_UPS_ID,
  name: 'Pull-ups',
  category: 'pull',
  defaultTarget: 5,
  maxTarget: 12,
  disabled: true,
});
export const squats = exerciseWith({
  id: SQUATS_ID,
  name: 'Squats',
  category: 'legs',
  defaultTarget: 20,
  maxTarget: 40,
});
export const wallSit = exerciseWith({
  id: WALL_SIT_ID,
  name: 'Wall sit',
  unit: 'seconds',
  category: 'legs',
  defaultTarget: 60,
  active: false,
  hasEntries: true,
});

// Hash routes (decisions.md): set before the app renders, without a
// hashchange event.
export function startAt(hash: string): void {
  window.history.replaceState(null, '', `/${hash}`);
}

export function resetRoute(): void {
  window.history.replaceState(null, '', '/');
}

// Renders the app on #/exercises and waits until the view is ready, which its
// Exercises heading shows (UI draft §3.1, §3.2).
export async function renderExercises(daemon: FakeDaemon): Promise<void> {
  startAt('#/exercises');
  render(<App api={daemon.api} />);
  await screen.findByRole('heading', { level: 2, name: 'Exercises' });
}

function normalized(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function activeSection(): HTMLElement {
  return sectionOf(
    screen.getByRole('heading', { level: 2, name: 'Exercises' }),
  );
}

export function archivedSection(): HTMLElement {
  return sectionOf(screen.getByRole('heading', { level: 2, name: 'Archived' }));
}

export function rowsOf(section: HTMLElement): HTMLElement[] {
  return within(section).queryAllByRole('listitem');
}

// The list item whose text starts with the exercise's name: a row shows its
// name first (UI draft §3.2).
export function rowOf(section: HTMLElement, name: string): HTMLElement {
  const rows = rowsOf(section).filter((row) =>
    normalized(row.textContent).startsWith(name),
  );
  const [row] = rows;
  if (rows.length !== 1 || !row) {
    throw new Error(
      `expected one row for "${name}", found ${String(rows.length)}`,
    );
  }
  return row;
}

export function activeRow(name: string): HTMLElement {
  return rowOf(activeSection(), name);
}

export function archivedRow(name: string): HTMLElement {
  return rowOf(archivedSection(), name);
}

export function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

export function addForm(): HTMLElement {
  return screen.getByRole('form', { name: 'Add exercise' });
}

export function editForm(name: string): HTMLElement {
  return screen.getByRole('form', { name: `Edit ${name}` });
}

export function removeConfirmation(name: string): HTMLElement {
  return screen.getByRole('group', { name: `Remove ${name}?` });
}

// The form's fields by their labels (UI draft §3.3).
export function formFields(form: HTMLElement) {
  return {
    name: () => within(form).getByRole('textbox', { name: 'Name' }),
    unit: () => within(form).getByRole('combobox', { name: 'Unit' }),
    lockedUnit: () =>
      within(form).getByRole('textbox', { name: 'Unit (locked)' }),
    category: () => within(form).getByRole('combobox', { name: 'Category' }),
    defaultTarget: () =>
      within(form).getByRole('spinbutton', { name: 'Default target' }),
    maxTarget: () =>
      within(form).getByRole('spinbutton', { name: 'Max target (optional)' }),
    disabled: () => within(form).getByRole('checkbox', { name: 'Disabled' }),
  };
}

export const hints = {
  name: 'Up to 60 characters. Each name can be used once, archived exercises included.',
  defaultTarget: 'The amount a reminder suggests: 1 to 1000.',
  maxTarget:
    'The most a suggestion may ask for: 1 to 1000, at least the default target. Leave it empty for no limit.',
  disabled: 'Not suggested by reminders. You can still log it.',
};

export function announcedText(): string {
  return normalized(screen.getByRole('status').textContent);
}
