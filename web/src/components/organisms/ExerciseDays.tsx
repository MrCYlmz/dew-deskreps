import { useId } from 'preact/hooks';
import {
  barsOf,
  dayRowLabel,
  highestDayText,
  shortDateLabel,
  unitHeader,
  type ExerciseStats,
} from '../../logic/stats';
import { BarChart } from '../atoms/BarChart';
import { Tag } from '../atoms/Tag';
import { DayTable } from '../molecules/DayTable';

interface ExerciseDaysProps {
  exercise: ExerciseStats;
  // The first of the 30 days and today, YYYY-MM-DD.
  from: string;
  to: string;
}

// One exercise's last 30 days: its highest day, the chart and the chart as a
// table; a line instead when nothing was logged in them (GH-11 UI draft
// §3.4).
export function ExerciseDays({ exercise, from, to }: ExerciseDaysProps) {
  const headingId = useId();
  const { highestDay, days } = exercise;
  return (
    <section class="exercise-days" aria-labelledby={headingId}>
      <h3 id={headingId} class="exercise-days__heading">
        {exercise.name}
        {exercise.archived && <Tag>Archived</Tag>}
      </h3>
      {highestDay === null ? (
        <p class="exercise-days__line">Nothing logged in the last 30 days.</p>
      ) : (
        <>
          <p class="exercise-days__line">
            {highestDayText(highestDay, exercise.unit)}
          </p>
          <BarChart
            bars={barsOf(days)}
            startLabel={shortDateLabel(from)}
            endLabel="Today"
          />
          <DayTable
            subject={exercise.name}
            caption={`${exercise.name}, last 30 days`}
            valueHeader={unitHeader(exercise.unit)}
            rows={days.map(({ date, amount }) => ({
              date,
              label: dayRowLabel(date, to),
              amount,
            }))}
          />
        </>
      )}
    </section>
  );
}
