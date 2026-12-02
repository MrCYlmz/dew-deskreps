import { useLayoutEffect } from 'preact/hooks';
import type { TabSignal } from '../logic/tabSignal';

const PLAIN_ICON = '/favicon.svg';
const PENDING_ICON = '/favicon-pending.svg';

const titles: Record<TabSignal, string> = {
  plain: 'DeskReps',
  pending: '(!) DeskReps',
  'log-form': '(!) Log form open – DeskReps',
};

// A29, A38: the tab shows a pending reminder, or a log form opened while it
// was hidden, by its title and icon; the icon only switches between the two
// static files (SR-23).
export function useTabSignal(signal: TabSignal): void {
  // With the commit that shows the change, so the tab never lags the page.
  useLayoutEffect(() => {
    document.title = titles[signal];
    const icon =
      document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = signal === 'plain' ? PLAIN_ICON : PENDING_ICON;
  }, [signal]);
}
