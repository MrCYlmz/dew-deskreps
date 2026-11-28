// GH-42 AC 5, SR-29: the repo's .npmrc keeps install scripts behind an
// allow-list and refuses package versions younger than 3 days.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const npmrcPath = path.resolve(import.meta.dirname, '../.npmrc');

// npm reads .npmrc as ini: `key=value` with whitespace trimmed, `#` and `;`
// start comment lines, a later line for the same key wins, and `key[]=value`
// adds to a list. Keys below a `[section]` header are not top-level settings,
// so npm does not apply them.
async function npmrcSettings(): Promise<Map<string, string>> {
  const settings = new Map<string, string>();
  for (const line of (await readFile(npmrcPath, 'utf8')).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[')) break;
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';'))
      continue;
    const separator = trimmed.indexOf('=');
    if (separator === -1) continue;
    settings.set(
      trimmed.slice(0, separator).trim().replace(/\[\]$/, ''),
      trimmed.slice(separator + 1).trim(),
    );
  }
  return settings;
}

describe('.npmrc supply-chain settings', () => {
  it('allows install scripts only for allow-listed packages', async () => {
    expect((await npmrcSettings()).get('strict-allow-scripts')).toBe('true');
  });

  it('refuses package versions published less than 3 days ago', async () => {
    expect((await npmrcSettings()).get('min-release-age')).toBe('3');
  });

  // `before` overrides min-release-age when both are set.
  it('sets no fixed date that would replace the minimum release age', async () => {
    expect((await npmrcSettings()).has('before')).toBe(false);
  });

  it('exempts no package from the minimum release age', async () => {
    expect((await npmrcSettings()).has('min-release-age-exclude')).toBe(false);
  });
});
