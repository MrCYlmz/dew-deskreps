import type { Exercise } from '../../../../src/api/contract';
import { exerciseDetails } from '../../logic/exerciseList';
import { ItemSummary } from '../molecules/ItemSummary';

interface ArchivedExercisesProps {
  // In the order shown.
  exercises: readonly Exercise[];
}

// Read-only: unarchiving is #36, and disabled says nothing about an exercise
// never suggested (UI draft §3.7, open question 13).
export function ArchivedExercises({ exercises }: ArchivedExercisesProps) {
  return (
    <section>
      <h2 class="section__heading">Archived</h2>
      <p class="section__intro">
        Removed exercises keep their entries in the history. They can’t be
        edited or brought back in this version.
      </p>
      {exercises.length === 0 ? (
        <p class="list-empty">No archived exercises.</p>
      ) : (
        <ul class="exercise-list">
          {exercises.map((exercise) => (
            <li key={exercise.id} class="exercise-row">
              <ItemSummary
                title={exercise.name}
                details={exerciseDetails(exercise)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
