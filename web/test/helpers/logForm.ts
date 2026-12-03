import { act, screen, within } from '@testing-library/preact';
import { byWholeText } from './queries';

// The log form's section, labelled by its h2 (UI draft §3.3).
export function logForm(heading: string): HTMLElement {
  return screen.getByRole('region', { name: heading });
}

export async function findLogForm(heading: string): Promise<HTMLElement> {
  return screen.findByRole('region', { name: heading });
}

// Every open log form, whichever target it was opened for.
export function openLogForms(): HTMLElement[] {
  return screen.queryAllByRole('region', {
    name: /^Log (for the \d\d:\d\d reminder|an exercise)$/,
  });
}

// The form's fields and buttons by their labels (UI draft §3.3).
export function logFields(form: HTMLElement) {
  return {
    exercise: () => within(form).getByRole('combobox', { name: 'Exercise' }),
    amount: () => within(form).getByRole('spinbutton', { name: 'Amount' }),
    sets: () => within(form).getByRole('spinbutton', { name: 'Sets' }),
    time: () => within(form).getByLabelText('Time'),
    note: () => within(form).getByRole('textbox', { name: 'Note' }),
    submit: (name = 'Log') => within(form).getByRole('button', { name }),
    cancel: () => within(form).getByRole('button', { name: 'Cancel' }),
  };
}

export function optionNames(select: HTMLElement): string[] {
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent);
}

// The visible lines in the log place reading `text`, which are not the
// announcer's copy of it (UI draft §3.6, §7).
export function logStatusLines(text: string | RegExp): HTMLElement[] {
  return screen
    .queryAllByText(typeof text === 'string' ? byWholeText(text) : text)
    .filter((line) => line.closest('[role="status"]') === null);
}

export function logStatusLine(text: string): HTMLElement {
  const lines = logStatusLines(text);
  const [line] = lines;
  if (lines.length !== 1 || !line) {
    throw new Error(
      `expected one line reading "${text}" outside the announcer, found ${String(lines.length)}`,
    );
  }
  return line;
}

// Any confirmation or notice line of the log place (UI draft §3.2, §3.6, §3.7).
export const ANY_LOG_STATUS =
  /^(Logged |Log form closed: |That reminder is already done or skipped)/;

// The page-level Log button that opens a manual form (UI draft §3.2), not the
// form's own submit button.
export function manualLogButton(): HTMLElement {
  const buttons = screen
    .getAllByRole('button', { name: 'Log' })
    .filter((button) => button.closest('form') === null);
  const [button] = buttons;
  if (buttons.length !== 1 || !button) {
    throw new Error(
      `expected one Log button outside a form, found ${String(buttons.length)}`,
    );
  }
  return button;
}

export function queryManualLogButton(): HTMLElement | null {
  return (
    screen
      .queryAllByRole('button', { name: 'Log' })
      .find((button) => button.closest('form') === null) ?? null
  );
}

// The page's visibility as the browser reports it; a change fires
// visibilitychange as when the user switches tabs (UI draft §6).
export async function setTabVisibility(
  visibility: 'hidden' | 'visible',
): Promise<void> {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => visibility === 'hidden',
  });
  await act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

export function resetTabVisibility(): void {
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(document, 'hidden');
}
