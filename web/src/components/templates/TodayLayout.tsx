import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import { useFocusOnChange } from '../useFocusOnChange';
import { PageColumns } from './PageColumns';

interface TodayLayoutProps {
  alerts: ComponentChildren;
  warnings: ComponentChildren;
  // The reminder card, the next reminder time, or nothing while paused.
  cardPlace: ComponentChildren;
  // Changes whenever the card place shows something else.
  cardPlaceKey: string;
  // The Log button or the open log form, with its confirmation line.
  log: ComponentChildren;
  pause: ComponentChildren;
  missed: ComponentChildren;
  // Today's entries, the record, last (GH-7 UI draft §3.1).
  entries: ComponentChildren;
  announcer: ComponentChildren;
}

const FOCUS_TARGET = '[tabindex="-1"]';

export function TodayLayout({
  alerts,
  warnings,
  cardPlace,
  cardPlaceKey,
  log,
  pause,
  missed,
  entries,
  announcer,
}: TodayLayoutProps) {
  const pauseRef = useRef<HTMLDivElement | null>(null);
  // When the card changes or goes with focus in it, focus moves to the card
  // place's new heading; while paused without a card, the pause status stands
  // in its place (UI draft §2.3 C, §4).
  const cardPlaceRef = useFocusOnChange<HTMLDivElement>(
    cardPlaceKey,
    (place) =>
      place.querySelector<HTMLElement>(FOCUS_TARGET) ??
      pauseRef.current?.querySelector<HTMLElement>(FOCUS_TARGET) ??
      null,
  );
  return (
    <>
      {alerts}
      {warnings}
      <PageColumns
        primary={
          <>
            <div ref={cardPlaceRef} class="today-layout__card-place">
              {cardPlace}
            </div>
            {log}
            <div ref={pauseRef}>{pause}</div>
          </>
        }
        secondary={
          <>
            {missed}
            {entries}
          </>
        }
      />
      {announcer}
    </>
  );
}
