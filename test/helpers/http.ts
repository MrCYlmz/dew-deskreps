import { z } from 'zod';

// Playbook API conventions: errors are `{ error: { code, message } }`.
export const ErrorBodySchema = z.strictObject({
  error: z.strictObject({
    code: z.string().min(1),
    message: z.string().min(1),
  }),
});

// Playbook security baseline, step 1: on every response.
export const securityHeaders = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

// The daemon answers only requests addressed to its own host and port
// (security baseline, step 2), so app tests address it the way the browser
// does: the URL and the Host header name the same host.
export const appPort = 4777;
export const ownHost = `127.0.0.1:${String(appPort)}`;

export interface DaemonRequestOptions {
  host?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
}

export function daemonRequest(
  path: string,
  {
    host = ownHost,
    method = 'GET',
    headers = {},
    body,
  }: DaemonRequestOptions = {},
): Request {
  return new Request(`http://${host}${path}`, {
    method,
    headers: { ...headers, host },
    ...(body !== undefined && { body, duplex: 'half' }),
  });
}
