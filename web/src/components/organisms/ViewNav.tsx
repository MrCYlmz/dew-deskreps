export type View = 'today' | 'exercises';

interface ViewNavProps {
  current: View;
}

// The two fixed targets are written here, never taken from data (SR-23).
export function ViewNav({ current }: ViewNavProps) {
  return (
    <nav aria-label="Views">
      <ul class="view-nav__list">
        <li>
          <a
            class="view-nav__link"
            href="#/"
            aria-current={current === 'today' ? 'page' : undefined}
          >
            Today
          </a>
        </li>
        <li>
          <a
            class="view-nav__link"
            href="#/exercises"
            aria-current={current === 'exercises' ? 'page' : undefined}
          >
            Exercises
          </a>
        </li>
      </ul>
    </nav>
  );
}
