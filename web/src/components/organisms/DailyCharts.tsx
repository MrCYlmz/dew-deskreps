import { useEffect, useId, useLayoutEffect, useRef } from 'preact/hooks';
import {
  shortDateLabel,
  summaryNeighbourOf,
  type ExerciseStats,
} from '../../logic/stats';
import { useFocusOnChange } from '../useFocusOnChange';
import { ExerciseDays } from './ExerciseDays';

interface DailyChartsProps {
  // In the order of the totals table.
  exercises: readonly ExerciseStats[];
  // The first of the 30 days and today, YYYY-MM-DD.
  from: string;
  to: string;
}

// The section `Last 30 days`: one chart per exercise (GH-11 UI draft §3.4).
export function DailyCharts({ exercises, from, to }: DailyChartsProps) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const exerciseParts = useRef(new Map<string, HTMLElement>());
  // The exercises with a summary, as last shown.
  const withSummary = exercises
    .filter(({ highestDay }) => highestDay !== null)
    .map(({ exerciseId }) => exerciseId);
  const shownWithSummary = useRef<readonly string[]>([]);
  // The exercise focus was last in; null once it moved to the heading.
  const focusedId = useRef<string | null>(null);

  // When the summary with focus goes, focus moves to the next exercise's
  // summary, else the previous one's, in the order shown before; else to the
  // heading (UI draft §3.6, §5).
  const sectionRef = useFocusOnChange<HTMLElement>(
    withSummary.join(' '),
    () => {
      const goneId = focusedId.current;
      if (goneId === null || withSummary.includes(goneId)) return null;
      const neighbour = summaryNeighbourOf(
        shownWithSummary.current,
        withSummary,
        goneId,
      );
      const summary =
        neighbour === null
          ? null
          : exerciseParts.current
              .get(neighbour)
              ?.querySelector<HTMLElement>('summary');
      return summary ?? headingRef.current;
    },
  );

  useEffect(() => {
    shownWithSummary.current = withSummary;
  });

  // A rename can reorder the charts, and Chrome and Firefox drop focus to
  // the body when Preact moves the node that has it; it is still connected,
  // so the rule above does not see it. The element focused before this
  // render's commit takes focus back (UI draft §3.6).
  const focusedBeforeCommit = useRef<HTMLElement | null>(null);
  const active = document.activeElement;
  focusedBeforeCommit.current =
    active instanceof HTMLElement &&
    (sectionRef.current?.contains(active) ?? false)
      ? active
      : null;
  useLayoutEffect(() => {
    const focused = focusedBeforeCommit.current;
    if (focused?.isConnected && document.activeElement !== focused) {
      focused.focus();
    }
  });

  return (
    <section ref={sectionRef} aria-labelledby={headingId}>
      <h2
        ref={headingRef}
        id={headingId}
        class="section__heading"
        tabindex={-1}
        onFocus={() => {
          focusedId.current = null;
        }}
      >
        Last 30 days
      </h2>
      <p class="section__intro">
        {shortDateLabel(from)} to {shortDateLabel(to)}. Each bar is one day;
        today is the last.
      </p>
      <div class="daily-charts">
        {exercises.map((exercise) => {
          const { exerciseId } = exercise;
          return (
            <div
              key={exerciseId}
              ref={(element) => {
                if (element) exerciseParts.current.set(exerciseId, element);
                else exerciseParts.current.delete(exerciseId);
              }}
              onFocusIn={() => {
                focusedId.current = exerciseId;
              }}
            >
              <ExerciseDays exercise={exercise} from={from} to={to} />
            </div>
          );
        })}
      </div>
    </section>
  );
}
