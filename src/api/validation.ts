import type { Context, ValidationTargets } from 'hono';
import type { z } from 'zod';

import { issuePath, plainIssueMessage } from '../storage/issues.js';
import { errorResponse } from './errors.js';

// Passed to every zValidator: a bad path id, query or body is 400
// invalid_request naming the first bad field by its path, never its value
// (A34, A57).

export function rejectInvalid(
  result:
    | { success: true }
    | {
        success: false;
        error: z.core.$ZodError;
        target: keyof ValidationTargets;
      },
  c: Context,
): Response | undefined {
  if (result.success) return undefined;
  const [issue] = result.error.issues;
  const field = issue === undefined ? '' : issuePath(issue);
  return errorResponse(
    c,
    'invalid_request',
    `${field === '' ? TARGET_NAMES[result.target] : field} ${issue?.message ?? 'is invalid'}`,
  );
}

const TARGET_NAMES: Record<keyof ValidationTargets, string> = {
  json: 'the request body',
  form: 'the form',
  query: 'the query',
  param: 'the path',
  header: 'the headers',
  cookie: 'the cookies',
};

export const plainMessages = {
  validationFunction: <Schema extends z.ZodType>(
    schema: Schema,
    value: unknown,
  ) => schema.safeParseAsync(value, { error: plainIssueMessage }),
};
