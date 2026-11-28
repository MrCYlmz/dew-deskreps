import { useEffect } from 'preact/hooks';

const PLAIN_ICON = '/favicon.svg';
const PENDING_ICON = '/favicon-pending.svg';

// A29, A38: the tab shows a pending reminder by its title and icon on every
// view; the icon only switches between the two static files (SR-23).
export function useTabSignal(pending: boolean): void {
  useEffect(() => {
    document.title = pending ? '(!) DeskReps' : 'DeskReps';
    const icon =
      document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = pending ? PENDING_ICON : PLAIN_ICON;
  }, [pending]);
}
