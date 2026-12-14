import { useId } from 'preact/hooks';
import type { ExerciseStats } from '../../logic/stats';
import { Tag } from '../atoms/Tag';

interface StatsTotalsProps {
  // In the order shown; empty when nothing was ever logged.
  exercises: readonly ExerciseStats[];
}

// The section `Totals`: today, this week, this month and all time per
// exercise, the unit once under the name (GH-11 UI draft §3.3).
export function StatsTotals({ exercises }: StatsTotalsProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      {/* A focus target for when the view turns empty (UI draft §3.6). */}
      <h2 id={headingId} class="section__heading" tabindex={-1}>
        Totals
      </h2>
      {exercises.length === 0 ? (
        <p class="list-empty">
          Nothing logged yet. Log an exercise on Today, and its totals and last
          30 days show here.
        </p>
      ) : (
        <>
          <p class="section__intro">Weeks start on Monday.</p>
          <div class="data-table__scroll">
            <table class="data-table" aria-labelledby={headingId}>
              <thead>
                <tr>
                  <th scope="col">Exercise</th>
                  <th scope="col" class="data-table__number">
                    Today
                  </th>
                  <th scope="col" class="data-table__number">
                    This week
                  </th>
                  <th scope="col" class="data-table__number">
                    This month
                  </th>
                  <th scope="col" class="data-table__number">
                    All time
                  </th>
                </tr>
              </thead>
              <tbody>
                {exercises.map((exercise) => (
                  <tr key={exercise.exerciseId}>
                    <th scope="row" class="data-table__name">
                      {exercise.name}
                      {exercise.archived && <Tag>Archived</Tag>}
                      {exercise.unit && (
                        <span class="data-table__unit">{exercise.unit}</span>
                      )}
                    </th>
                    <td class="data-table__number">{exercise.today}</td>
                    <td class="data-table__number">{exercise.week}</td>
                    <td class="data-table__number">{exercise.month}</td>
                    <td class="data-table__number">{exercise.allTime}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
