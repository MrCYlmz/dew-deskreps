import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const base = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'styles', 'base.css'),
  'utf8',
);

interface MediaRule {
  query: string;
  body: string;
}

// Every @media rule with its query and its body, whitespace collapsed.
function mediaRules(css: string): MediaRule[] {
  const rules: MediaRule[] = [];
  for (const match of css.matchAll(/@media([^{]*)\{/g)) {
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0 && end < css.length) {
      if (css[end] === '{') depth += 1;
      if (css[end] === '}') depth -= 1;
      end += 1;
    }
    rules.push({
      query: (match[1] ?? '').replace(/\s+/g, ' ').trim(),
      body: css
        .slice(match.index + match[0].length, end - 1)
        .replace(/\s+/g, ' '),
    });
  }
  return rules;
}

const widthRules = mediaRules(base).filter((rule) =>
  rule.query.includes('width'),
);
const desktop = widthRules.map((rule) => rule.body).join(' ');

describe('Desktop breakpoint (GH-56 AC 1, 4, UI draft §3.2, §4)', () => {
  it('switches layout at a window of 64rem and at no other width', () => {
    expect(widthRules.length).toBeGreaterThan(0);
    for (const rule of widthRules) {
      expect(rule.query).toBe('(min-width: 64rem)');
    }
  });

  it('splits the columns 3 : 2 from the breakpoint', () => {
    expect(desktop).toContain(
      'grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);',
    );
  });

  it('widens the page to the wide page width from the breakpoint', () => {
    expect(desktop).toContain('max-width: var(--page-max-width-wide);');
  });
});
