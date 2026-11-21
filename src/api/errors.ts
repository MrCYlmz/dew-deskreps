import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

import type { ErrorBody, ErrorCode } from './contract.js';

// SPEC §7: each code has one status.
const STATUS_OF: Record<ErrorCode, ContentfulStatusCode> = {
  invalid_request: 400,
  unknown_exercise: 400,
  forbidden_host: 403,
  forbidden_origin: 403,
  not_found: 404,
  reminder_not_open: 409,
  no_suggestion: 409,
  exercise_archived: 409,
  exercise_name_taken: 409,
  exercise_has_entries: 409,
  not_paused: 409,
  limit_reached: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  storage_error: 500,
  internal_error: 500,
  too_many_streams: 503,
};

// The SPEC §7 error body with the status of its code.
export function errorResponse(
  c: Context,
  code: ErrorCode,
  message: string,
): Response {
  const body: ErrorBody = { error: { code, message } };
  return c.json(body, STATUS_OF[code]);
}
