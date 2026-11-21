import type { z } from 'zod';

// Error map for safeParse: plain phrases for the issues zod words for
// developers. Messages a schema sets itself take precedence over it.
export function plainIssueMessage(
  issue: z.core.$ZodRawIssue,
): string | undefined {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) return 'is missing';
      return issue.expected === 'int'
        ? 'must be a whole number'
        : `must be ${issue.expected}`;
    case 'too_small':
      return `must be at least ${String(issue.minimum)}${unitOf(issue.origin)}`;
    case 'too_big':
      return `must be at most ${String(issue.maximum)}${unitOf(issue.origin)}`;
    case 'unrecognized_keys':
      return 'is unknown';
    case 'invalid_value':
      return `must be one of ${issue.values.map((value) => JSON.stringify(value)).join(', ')}`;
    case 'invalid_format':
      return 'has an invalid format';
    default:
      return undefined;
  }
}

function unitOf(origin: string): string {
  if (origin === 'string') return ' characters';
  if (origin === 'array') return ' items';
  return '';
}

// A key is cut to this many characters in a message, so
// the message stays one short line.
const MAX_KEY_LENGTH = 60;

// The field by its dot-joined path, never its value (A57). An unknown key is
// named by its own path.
export function issuePath(issue: z.core.$ZodIssue): string {
  const path = issue.path.map((segment) => String(segment));
  if (issue.code === 'unrecognized_keys' && issue.keys[0] !== undefined) {
    path.push(issue.keys[0]);
  }
  return path.map(printableKey).join('.');
}

function printableKey(key: string): string {
  const escaped = escapeControlCharacters(key);
  return escaped.length > MAX_KEY_LENGTH
    ? `${escaped.slice(0, MAX_KEY_LENGTH)}…`
    : escaped;
}

// Control characters would reach the terminal or the journal, a newline or
// line separator would split the line, and format characters (bidi
// overrides, zero-width) would reorder or hide text, so they are written as
// \uXXXX escapes (A57).
export function escapeControlCharacters(text: string): string {
  // A character outside the BMP is written as its surrogate pair.
  return text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => {
    let escaped = '';
    for (let index = 0; index < character.length; index++) {
      escaped += `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`;
    }
    return escaped;
  });
}
