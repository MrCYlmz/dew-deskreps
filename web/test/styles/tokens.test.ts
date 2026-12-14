import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const tokens = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'styles', 'tokens.css'),
  'utf8',
);

describe('Design tokens (GH-7 AC 10, UI draft §1)', () => {
  it('declares the entry row’s text column width as the one new token', () => {
    expect(tokens).toMatch(/--entry-text-min-width:\s*12rem;/);
  });
});

describe('Design tokens (GH-11 AC 5, UI draft §1)', () => {
  it('declares the 30-day chart’s height as the one new token', () => {
    expect(tokens).toMatch(/--stats-chart-height:\s*4rem;/);
  });
});
describe('Page widths (GH-56 AC 1, 4, UI draft §1)', () => {
  it('declares the wide page from the desktop breakpoint as 80rem', () => {
    expect(tokens).toMatch(/--page-max-width-wide:\s*80rem;/);
  });

  it('keeps the page below the breakpoint at 40rem', () => {
    expect(tokens).toMatch(/--page-max-width:\s*40rem;/);
  });
});
