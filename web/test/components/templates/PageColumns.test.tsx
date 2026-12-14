import { cleanup, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it } from 'vitest';
import { PageColumns } from '../../../src/components/templates/PageColumns';
import { pageColumns } from '../../helpers/pageColumns';

// The two-column template (GH-56 AC 1, 4, 6; UI draft §2, §3.2): primary,
// then secondary, each in its own plain column, adding no landmark.

afterEach(() => {
  cleanup();
});

function renderColumns() {
  render(
    <PageColumns
      primary={
        <>
          <section aria-label="First primary">First primary</section>
          <section aria-label="Second primary">Second primary</section>
        </>
      }
      secondary={<section aria-label="Secondary">Secondary</section>}
    />,
  );
  return {
    firstPrimary: screen.getByRole('region', { name: 'First primary' }),
    secondPrimary: screen.getByRole('region', { name: 'Second primary' }),
    secondary: screen.getByRole('region', { name: 'Secondary' }),
  };
}

describe('PageColumns (GH-56 UI draft §3.2)', () => {
  it('puts the primary content in the first column and the secondary in the second', () => {
    const { firstPrimary, secondPrimary, secondary } = renderColumns();

    const columns = pageColumns(firstPrimary, secondary);
    expect(Array.from(columns.primary.children)).toEqual([
      firstPrimary,
      secondPrimary,
    ]);
    expect(Array.from(columns.secondary.children)).toEqual([secondary]);
  });

  it('makes both columns plain divs, so they add no landmark', () => {
    const { firstPrimary, secondary } = renderColumns();

    const columns = pageColumns(firstPrimary, secondary);
    expect(columns.primary.tagName).toBe('DIV');
    expect(columns.secondary.tagName).toBe('DIV');
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });
});
