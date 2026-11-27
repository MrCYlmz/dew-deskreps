import type { SkipRequest } from '../../../src/api/contract';

// The free-text reason trimmed; an empty or blank one skips without a reason
// (AC 8).
export function skipRequestFrom(typed: string): SkipRequest {
  const reason = typed.trim();
  return reason ? { reason } : {};
}
