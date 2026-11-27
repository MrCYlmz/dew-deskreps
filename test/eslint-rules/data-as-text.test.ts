// AC 18, SR-23, SPEC A55: the root ESLint config flags innerHTML,
// dangerouslySetInnerHTML and data strings in href and src for web/.
// Probes are linted through the real eslint.config.js, as `npm run lint` does;
// only type-aware parsing is turned off, because probe files are not in a
// tsconfig project.
import path from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const RULE_ID = 'sr23/data-as-text';
const repoRoot = path.resolve(import.meta.dirname, '../..');

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfig: [tseslint.configs.disableTypeChecked],
});

const TS_PRELUDE = `
declare const data: { url: string; text: string };
declare const el: HTMLElement;
declare const pending: boolean;
`;

async function sr23Reports(
  code: string,
  file = 'web/src/probe.tsx',
): Promise<number> {
  const prelude =
    file.endsWith('.ts') || file.endsWith('.tsx') ? TS_PRELUDE : '';
  const [result] = await eslint.lintText(prelude + code, {
    filePath: path.join(repoRoot, file),
  });
  if (result === undefined) throw new Error(`no lint result for ${file}`);
  // A parse error would also show zero rule reports; the probe must parse.
  expect(result.messages.filter((message) => message.fatal === true)).toEqual(
    [],
  );
  return result.messages.filter((message) => message.ruleId === RULE_ID).length;
}

describe('SR-23 lint rule reports markup and data URLs (AC 18, A55)', () => {
  it.each([
    ['innerHTML assignment', 'el.innerHTML = data.text;'],
    ['innerHTML assignment of a literal', "el.innerHTML = '';"],
    [
      'dangerouslySetInnerHTML attribute',
      'export const C = () => <div dangerouslySetInnerHTML={{ __html: data.text }} />;',
    ],
    ['data in a JSX href', 'export const C = () => <a href={data.url} />;'],
    ['data in a JSX src', 'export const C = () => <img src={data.url} />;'],
    [
      'data assigned to an href property',
      '(el as HTMLAnchorElement).href = data.url;',
    ],
    [
      'data assigned to a src property',
      '(el as HTMLImageElement).src = data.url;',
    ],
    ["setAttribute('href', data)", "el.setAttribute('href', data.url);"],
    ["setAttribute('src', data)", "el.setAttribute('src', data.url);"],
  ])('reports %s', async (_form, code) => {
    expect(await sr23Reports(code)).toBeGreaterThan(0);
  });
});

describe('SR-23 lint rule reports the bypass forms (backend review M1, security L1)', () => {
  it.each([
    [
      'an href in an inline JSX spread',
      'export const C = () => <a {...{ href: data.url }} />;',
    ],
    [
      'an href in a spread const',
      'const props = { href: data.url };\nexport const C = () => <a {...props} />;',
    ],
    [
      'data in xlink:href',
      'export const C = () => (\n  <svg>\n    <use xlink:href={data.url} />\n  </svg>\n);',
    ],
    [
      'setAttribute with an upper-case name',
      "el.setAttribute('HREF', data.url);",
    ],
    [
      'setAttribute with a template-literal name',
      'el.setAttribute(`href`, data.url);',
    ],
    [
      'setAttributeNS with an href',
      "el.setAttributeNS(null, 'href', data.url);",
    ],
    ['Object.assign with an href', 'Object.assign(el, { href: data.url });'],
    [
      'Object.assign with innerHTML',
      'Object.assign(el, { innerHTML: data.text });',
    ],
    [
      'an innerHTML key in an object literal',
      'export const update = { innerHTML: data.text };',
    ],
    [
      'an outerHTML key in an object literal',
      'export const update = { outerHTML: data.text };',
    ],
    [
      'data as an href value in an object literal',
      'export const link = { href: data.url };',
    ],
    [
      'data as a src value in an object literal',
      'export const image = { src: data.url };',
    ],
    [
      'a computed dangerouslySetInnerHTML key in a JSX spread',
      "export const C = () => <div {...{ ['dangerouslySetInnerHTML']: { __html: data.text } }} />;",
    ],
    [
      'a computed dangerouslySetInnerHTML key in an object literal',
      "export const props = { ['dangerouslySetInnerHTML']: { __html: data.text } };",
    ],
  ])('reports %s', async (_form, code) => {
    expect(await sr23Reports(code)).toBeGreaterThan(0);
  });
});

describe('SR-23 lint rule resolves consts where they are declared (backend review m1, m2)', () => {
  it('reports a const that points at data even when the usage scope shadows its source', async () => {
    const code = `
const x = data.url;
const q = x;
export function C() {
  const x = '/ok';
  return <a href={q} />;
}
`;
    expect(await sr23Reports(code)).toBeGreaterThan(0);
  });

  it('allows a const chain that ends in a literal', async () => {
    const code = `
const x = '/ok';
const q = x;
export const C = () => <a href={q} />;
`;
    expect(await sr23Reports(code)).toBe(0);
  });

  it('reports cyclic consts instead of crashing ESLint', async () => {
    const code = `
const a = b;
const b = a;
export const C = () => <a href={a} />;
`;
    expect(await sr23Reports(code)).toBeGreaterThan(0);
  });
});

describe('SR-23 lint rule allows static URLs and text (AC 18, A29)', () => {
  it.each([
    ['a literal JSX href', 'export const C = () => <a href="/today" />;'],
    ['a literal JSX src', 'export const C = () => <img src="/icon.svg" />;'],
    [
      "a literal setAttribute('href')",
      "el.setAttribute('href', '/favicon.svg');",
    ],
    [
      'a literal href value in an object literal',
      "export const link = { href: '/today' };",
    ],
    [
      'the favicon swap between two const literals',
      `const PLAIN_ICON = '/favicon.svg';
const PENDING_ICON = '/favicon-pending.svg';
(el as HTMLLinkElement).href = pending ? PENDING_ICON : PLAIN_ICON;`,
    ],
    [
      'the favicon swap in JSX',
      `const PLAIN_ICON = '/favicon.svg';
const PENDING_ICON = '/favicon-pending.svg';
export const C = () => <link rel="icon" href={pending ? PENDING_ICON : PLAIN_ICON} />;`,
    ],
    ['data as JSX text', 'export const C = () => <p>{data.text}</p>;'],
    ['data as textContent', 'el.textContent = data.text;'],
    ['data in a text attribute', "el.setAttribute('title', data.text);"],
  ])('allows %s', async (_form, code) => {
    expect(await sr23Reports(code)).toBe(0);
  });
});

describe('SR-23 lint rule covers every script file under web/ (backend review m3)', () => {
  it.each([
    'web/src/probe.ts',
    'web/src/probe.tsx',
    'web/src/probe.js',
    'web/src/probe.mjs',
  ])('reports innerHTML in %s', async (file) => {
    expect(
      await sr23Reports('document.body.innerHTML = location.hash;', file),
    ).toBeGreaterThan(0);
  });

  it('reports data in a JSX href in a .jsx file', async () => {
    const code = 'export const C = (props) => <a href={props.url} />;';
    expect(await sr23Reports(code, 'web/src/probe.jsx')).toBeGreaterThan(0);
  });
});

// Preact renames xlinkHref and xlink:href to href on SVG elements
// (preact/src/diff/props.js), so xlinkHref is an href too.
describe('SR-23 lint rule reports data in xlinkHref (backend review N1, security N1)', () => {
  it.each([
    [
      'data in a JSX xlinkHref on an SVG link',
      'export const C = () => (\n  <svg>\n    <a xlinkHref={data.url} />\n  </svg>\n);',
    ],
    [
      'data in a JSX xlinkHref on use',
      'export const C = () => <use xlinkHref={data.url} />;',
    ],
    [
      'an xlinkHref in an inline JSX spread',
      'export const C = () => <use {...{ xlinkHref: data.url }} />;',
    ],
    [
      'data as an xlinkHref value in an object literal',
      'export const link = { xlinkHref: data.url };',
    ],
    [
      'data assigned to an xlinkHref property',
      '(el as unknown as { xlinkHref: string }).xlinkHref = data.url;',
    ],
  ])('reports %s', async (_form, code) => {
    expect(await sr23Reports(code)).toBeGreaterThan(0);
  });

  it('allows a literal xlinkHref', async () => {
    const code = 'export const C = () => <use xlinkHref="#icon-snooze" />;';
    expect(await sr23Reports(code)).toBe(0);
  });
});

describe('SR-23 lint rule resolves names held in a const (backend review N2, security N2)', () => {
  it.each([
    [
      'setAttribute with an href name held in a const',
      "const n = 'href';\nel.setAttribute(n, data.url);",
    ],
    [
      'an innerHTML assignment through a const key',
      "const k = 'innerHTML';\n(el as unknown as Record<string, string>)[k] = data.text;",
    ],
    [
      'data under a computed href key held in a const',
      "const k = 'href';\nexport const link = { [k]: data.url };",
    ],
    [
      'a dangerouslySetInnerHTML member assignment',
      'declare const p: Record<string, unknown>;\np.dangerouslySetInnerHTML = { __html: data.text };',
    ],
  ])('reports %s', async (_form, code) => {
    expect(await sr23Reports(code)).toBeGreaterThan(0);
  });

  it.each([
    [
      'setAttribute with a text attribute name held in a const',
      "const n = 'title';\nel.setAttribute(n, data.text);",
    ],
    [
      'setAttribute with an href name held in a const and a literal URL',
      "const n = 'href';\nel.setAttribute(n, '/today');",
    ],
  ])('allows %s', async (_form, code) => {
    expect(await sr23Reports(code)).toBe(0);
  });
});

describe('SR-23 lint rule allows an href with no URL (backend review N3)', () => {
  it.each([
    [
      'a literal or undefined href',
      "export const C = () => <a href={pending ? '/today' : undefined} />;",
    ],
    ['a null href', 'export const C = () => <a href={null} />;'],
  ])('allows %s', async (_form, code) => {
    expect(await sr23Reports(code)).toBe(0);
  });
});
