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

// The field by its dot-joined path, never its value (A57). An unknown key is
// named by its own path.
export function issuePath(issue: z.core.$ZodIssue): string {
  const path = issue.path.map((segment) => String(segment));
  if (issue.code === 'unrecognized_keys' && issue.keys[0] !== undefined) {
    path.push(issue.keys[0]);
  }
  return path.join('.');
}
