import { useLayoutEffect, useRef } from 'preact/hooks';

// When `key` changes while focus is inside the container, or was there and its
// element is gone, focus moves to what `findTarget` names, so keyboard users
// keep their place when the content under them changes (UI draft §4).
// `findTarget` returns null to leave focus where it is.
export function useFocusOnChange<Container extends HTMLElement>(
  key: string,
  findTarget: (container: Container) => HTMLElement | null,
) {
  const containerRef = useRef<Container | null>(null);
  const lastFocused = useRef<Element | null>(null);
  const shownKey = useRef(key);

  // With the first commit, so focus that lands before the first paint counts.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const remember = (event: FocusEvent) => {
      lastFocused.current =
        event.target instanceof Element ? event.target : null;
    };
    const forget = (event: FocusEvent) => {
      if (
        event.relatedTarget instanceof Node &&
        !container.contains(event.relatedTarget)
      ) {
        lastFocused.current = null;
      }
    };
    container.addEventListener('focusin', remember);
    container.addEventListener('focusout', forget);
    return () => {
      container.removeEventListener('focusin', remember);
      container.removeEventListener('focusout', forget);
    };
  }, []);

  useLayoutEffect(() => {
    if (shownKey.current === key) return;
    shownKey.current = key;
    const container = containerRef.current;
    if (!container) return;
    const active = document.activeElement;
    const focusInside = active !== null && container.contains(active);
    const focusLost =
      (active === null || active === document.body) &&
      lastFocused.current !== null &&
      !lastFocused.current.isConnected;
    if (focusInside || focusLost) findTarget(container)?.focus();
    // The element is gone, so it no longer says where focus was; kept, it
    // would pull focus back on a later change.
    if (focusLost) lastFocused.current = null;
  });

  return containerRef;
}
