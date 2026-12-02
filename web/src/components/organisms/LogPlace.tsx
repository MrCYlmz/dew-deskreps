import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Button } from '../atoms/Button';

export interface LogPlaceFocusRequest {
  // A new id moves focus again, even to the same target.
  id: number;
  // `opener` falls back to the Log button once the opener is gone.
  target: 'opener' | 'log-button';
}

interface LogPlaceProps {
  // The open log form; while none is open, the Log button shows instead.
  children: ComponentChildren;
  // Changes each time a form opens, also when the same target opens again;
  // null while none is open.
  openKey: number | null;
  // False when the openLogForm event opened it last: then it has no opener.
  openedByButton: boolean;
  // The confirmation or notice line (UI draft §3.6, §3.7).
  status: string | null;
  focus: LogPlaceFocusRequest | null;
  onLog: () => void;
}

// The one place a log form opens, below the card place (GH-23 UI draft §3.1).
export function LogPlace({
  children,
  openKey,
  openedByButton,
  status,
  focus,
  onLog,
}: LogPlaceProps) {
  const placeRef = useRef<HTMLDivElement | null>(null);
  const logButtonRef = useRef<HTMLButtonElement | null>(null);
  const opener = useRef<Element | null>(null);

  // A layout effect, so the button that opened the form still has focus: the
  // form takes it only in its own effect. The Log button goes as the form
  // opens, which leaves focus on the body.
  useLayoutEffect(() => {
    if (openKey === null) return;
    const active = document.activeElement;
    opener.current = openedByButton && active !== document.body ? active : null;
  }, [openKey]);

  // Focus moves only while it is in the place or was lost with the form,
  // never away from what the user moved to meanwhile (UI draft §5).
  useLayoutEffect(() => {
    if (!focus) return;
    const active = document.activeElement;
    const inPlace =
      active !== null && (placeRef.current?.contains(active) ?? false);
    if (!inPlace && active !== null && active !== document.body) return;
    const target =
      focus.target === 'opener' &&
      opener.current instanceof HTMLElement &&
      opener.current.isConnected
        ? opener.current
        : logButtonRef.current;
    target?.focus();
  }, [focus]);

  return (
    <div ref={placeRef} class="log-place">
      {openKey === null ? (
        <div class="button-row">
          <Button ref={logButtonRef} onClick={onLog}>
            Log
          </Button>
        </div>
      ) : (
        children
      )}
      {status && <p class="log-status">{status}</p>}
    </div>
  );
}
