import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const webRoot = join(import.meta.dirname, '..');

function parsedIndexHtml(): Document {
  const html = readFileSync(join(webRoot, 'index.html'), 'utf8');
  return new DOMParser().parseFromString(html, 'text/html');
}

// AC 12, UI draft §1 and §6: two static icons, and index.html starts on the
// plain one.
describe('index.html and the favicons', () => {
  it('links the plain favicon as an SVG icon', () => {
    const icons = parsedIndexHtml().querySelectorAll('link[rel="icon"]');

    expect(icons).toHaveLength(1);
    expect(icons[0]?.getAttribute('href')).toBe('/favicon.svg');
    expect(icons[0]?.getAttribute('type')).toBe('image/svg+xml');
  });

  it('keeps the plain title', () => {
    expect(parsedIndexHtml().title).toBe('DeskReps');
  });

  it.each(['favicon.svg', 'favicon-pending.svg'])(
    'ships %s as a static SVG file in web/public',
    (file) => {
      const path = join(webRoot, 'public', file);

      expect(existsSync(path)).toBe(true);
      const svg = readFileSync(path, 'utf8');
      expect(svg).toMatch(/<svg[\s>]/);
      expect(svg).not.toMatch(/<script|<foreignObject|\shref=["']https?:/i);
    },
  );
});
