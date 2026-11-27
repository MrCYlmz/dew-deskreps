import { render, screen } from '@testing-library/preact';
import { App } from '../../src/App';
import type { FakeDaemon } from './fakeApiClient';

// index.html carries the plain favicon link the view switches (UI draft §6).
export function installFaviconLink(): HTMLLinkElement {
  const link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/svg+xml';
  link.href = '/favicon.svg';
  document.head.append(link);
  return link;
}

export function removeFaviconLinks(): void {
  for (const link of document.head.querySelectorAll('link[rel="icon"]')) {
    link.remove();
  }
  document.title = 'DeskReps';
}

export function faviconHref(): string | null {
  return (
    document.head.querySelector('link[rel="icon"]')?.getAttribute('href') ??
    null
  );
}

// Renders the Today view against the fake daemon and waits until it is ready,
// which the header's session line shows (UI draft §2.1).
export async function renderToday(daemon: FakeDaemon): Promise<void> {
  render(<App api={daemon.api} />);
  await screen.findByText(/^Session started at /);
}
