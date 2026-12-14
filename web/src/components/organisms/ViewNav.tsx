export type View = 'today' | 'exercises' | 'stats';

interface ViewNavProps {
  current: View;
}

// The fixed targets are written here, never taken from data (SR-23).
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
        <li>
          <a
            class="view-nav__link"
            href="#/stats"
            aria-current={current === 'stats' ? 'page' : undefined}
          >
            Stats
          </a>
        </li>
      </ul>
    </nav>
  );
}
