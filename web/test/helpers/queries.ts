import { screen, waitFor, within } from '@testing-library/preact';

function normalized(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

// The one alert whose whole text is `text`, wherever its parts sit in spans.
export function alertWithText(
  text: string,
  container: HTMLElement = document.body,
): HTMLElement {
  const alerts = within(container)
    .queryAllByRole('alert')
    .filter((alert) => normalized(alert.textContent) === text);
  const [alert] = alerts;
  if (alerts.length !== 1 || !alert) {
    const shown = within(container)
      .queryAllByRole('alert')
      .map((alert) => `"${normalized(alert.textContent)}"`);
    throw new Error(
      `expected one alert reading "${text}", found ${String(alerts.length)} among [${shown.join(', ')}]`,
    );
  }
  return alert;
}

export async function findAlertWithText(
  text: string,
  container: HTMLElement = document.body,
): Promise<HTMLElement> {
  return waitFor(() => alertWithText(text, container));
}

export function alertTexts(container: HTMLElement = document.body): string[] {
  return within(container)
    .queryAllByRole('alert')
    .map((alert) => normalized(alert.textContent));
}

// The polite live region that announces a success (UI draft §5).
export function announcer(): HTMLElement {
  return screen.getByRole('status');
}

// The <section> a heading opens (UI draft §2).
export function sectionOf(heading: HTMLElement): HTMLElement {
  const section = heading.closest('section');
  if (!section) {
    throw new Error(`"${normalized(heading.textContent)}" is in no <section>`);
  }
  return section;
}

// The card place's section, labelled by its own h2 (UI draft §2.3).
export function cardRegion(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

export function pauseSection(): HTMLElement {
  return sectionOf(
    screen.getByRole('heading', { level: 2, name: 'Pause reminders' }),
  );
}

export function missedSection(): HTMLElement {
  return sectionOf(
    screen.getByRole('heading', { level: 2, name: 'Missed today' }),
  );
}

export function isBusy(container: HTMLElement): boolean {
  return (
    container.getAttribute('aria-busy') === 'true' ||
    container.querySelector('[aria-busy="true"]') !== null
  );
}

// An element whose whole text, across its child elements, is `text`.
export function byWholeText(text: string) {
  return (_content: string, element: Element | null): boolean =>
    element !== null &&
    normalized(element.textContent) === text &&
    Array.from(element.children).every(
      (child) => normalized(child.textContent) !== text,
    );
}
