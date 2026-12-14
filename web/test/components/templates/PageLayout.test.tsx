import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { PageLayout } from '../../../src/components/templates/PageLayout';
import { isBefore } from '../../helpers/pageColumns';

// The app bar across the window (GH-56 AC 1, 2; UI draft §2, §3.1, §9.1): a
// full-width header whose one inner box holds the bar (title, then the views)
// and the session line, and the main content after it.

afterEach(() => {
  cleanup();
});

function renderLayout(withSummary: boolean) {
  render(
    <PageLayout
      title="DeskReps"
      nav={
        <nav aria-label="Views">
          <a href="#/">Today</a>
        </nav>
      }
      summary={withSummary && <p>Session started at 08:12</p>}
    >
      <p>Main content</p>
    </PageLayout>,
  );
  return {
    header: screen.getByRole('banner'),
    title: screen.getByRole('heading', { level: 1, name: 'DeskReps' }),
    nav: screen.getByRole('navigation', { name: 'Views' }),
    main: screen.getByRole('main'),
  };
}

describe('App bar (GH-56 UI draft §3.1)', () => {
  it('holds the bar and the session line in one inner box of the header', () => {
    const { header, title, nav } = renderLayout(true);

    expect(header.children).toHaveLength(1);
    const inner = header.firstElementChild;
    const bar = title.parentElement;
    expect(bar).not.toBe(inner);
    expect(bar?.parentElement).toBe(inner);
    expect(nav.parentElement).toBe(bar);
    expect(screen.getByText('Session started at 08:12').parentElement).toBe(
      inner,
    );
  });

  it('holds only the bar in the inner box without a session line', () => {
    const { header, title, nav } = renderLayout(false);

    expect(header.children).toHaveLength(1);
    const inner = header.firstElementChild;
    expect(inner?.children).toHaveLength(1);
    expect(title.parentElement?.parentElement).toBe(inner);
    expect(nav.parentElement).toBe(title.parentElement);
  });

  it('puts the views right after the title in the bar', () => {
    const { title, nav } = renderLayout(true);

    expect(title.nextElementSibling).toBe(nav);
  });

  it('puts the main content after the header, outside it', () => {
    const { header, main } = renderLayout(true);

    expect(header.contains(main)).toBe(false);
    expect(isBefore(header, main)).toBe(true);
    expect(screen.getByText('Main content').parentElement).toBe(main);
  });
});
