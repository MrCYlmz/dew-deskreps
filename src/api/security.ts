import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';

import { errorResponse } from './errors.js';

// Playbook API conventions, "Security baseline" (AD-2). createApp mounts
// these first, so they also cover 404s and static files.

const BODY_LIMIT_BYTES = 64 * 1024;

const SAFE_METHODS = new Set(['GET', 'HEAD']);
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'none']);
const FOREIGN_FETCH_SITES = new Set(['cross-site', 'same-site']);

// The Host the host check accepted, for the checks after it.
export interface SecurityEnv {
  Variables: { ownHost: string };
}

// SR-4: only the headers the playbook lists.
const securityHeaders = secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'"],
    imgSrc: ["'self'", 'data:'],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'none'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  },
  xContentTypeOptions: true,
  referrerPolicy: true,
  crossOriginOpenerPolicy: true,
  crossOriginResourcePolicy: true,
  originAgentCluster: false,
  strictTransportSecurity: false,
  xDnsPrefetchControl: false,
  xDownloadOptions: false,
  xFrameOptions: false,
  xPermittedCrossDomainPolicies: false,
  xXssProtection: false,
});

// SR-1: a DNS rebinding page reaches us under its own name, so only our own
// host and the port we actually bound are accepted.
function hostCheck(port: () => number): MiddlewareHandler<SecurityEnv> {
  return async (c, next) => {
    const host = c.req.header('host');
    const ownHosts = [
      `127.0.0.1:${String(port())}`,
      `localhost:${String(port())}`,
    ];
    if (host === undefined || !ownHosts.includes(host)) {
      return errorResponse(c, 'forbidden_host', 'Request host not allowed');
    }
    c.set('ownHost', host);
    await next();
  };
}

// SR-30: a foreign page may navigate to the UI but must not read the API or
// hold its connections, so this covers GET and HEAD too; anywhere else it
// may only navigate. The path is the decoded one routing uses, so an encoded
// /api path cannot slip past.
const fetchSiteCheck: MiddlewareHandler = async (c, next) => {
  const { path } = c.req;
  const fetchSite = c.req.header('sec-fetch-site');
  const isApi = path === '/api' || path.startsWith('/api/');
  if (
    fetchSite !== undefined &&
    FOREIGN_FETCH_SITES.has(fetchSite) &&
    (isApi || !SAFE_METHODS.has(c.req.method))
  ) {
    return errorResponse(c, 'forbidden_origin', 'Request origin not allowed');
  }
  await next();
};

// SR-2: a website can send simple cross-site requests to localhost; a JSON
// content type forces a preflight, which we never answer, and Origin and
// Sec-Fetch-Site reveal the rest.
const writeCheck: MiddlewareHandler<SecurityEnv> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) {
    await next();
    return;
  }

  const mediaType = c.req.header('content-type')?.split(';')[0]?.trim();
  if (mediaType?.toLowerCase() !== 'application/json') {
    return errorResponse(
      c,
      'unsupported_media_type',
      'Requests that change state must be sent as application/json',
    );
  }

  const origin = c.req.header('origin');
  const fetchSite = c.req.header('sec-fetch-site');
  // The request URL may not name our own origin: an absolute-form request
  // line names its own.
  const ownOrigin = `http://${c.get('ownHost')}`;
  if (
    (origin !== undefined && origin !== ownOrigin) ||
    (fetchSite !== undefined && !ALLOWED_FETCH_SITES.has(fetchSite))
  ) {
    return errorResponse(c, 'forbidden_origin', 'Request origin not allowed');
  }

  await next();
};

// SR-5
const requestBodyLimit = bodyLimit({
  maxSize: BODY_LIMIT_BYTES,
  onError: (c) =>
    errorResponse(
      c,
      'payload_too_large',
      `Request body exceeds ${String(BODY_LIMIT_BYTES)} bytes`,
    ),
});

export function securityBaseline(
  port: () => number,
): MiddlewareHandler<SecurityEnv>[] {
  return [
    securityHeaders,
    hostCheck(port),
    fetchSiteCheck,
    writeCheck,
    requestBodyLimit,
  ];
}
