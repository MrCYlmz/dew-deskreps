import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { createApp } from '../../src/api/app.js';
import {
  appPort,
  daemonRequest,
  ErrorBodySchema,
  ownHost,
  securityHeaders,
  type DaemonRequestOptions,
} from '../helpers/http.js';

// Security baseline, ACs 17–21; header values, codes and order from the
// playbook's API conventions, "Security baseline".

const startedAt = new Date('2026-11-19T08:15:00.000Z');
const ownOrigin = `http://${ownHost}`;
const json = { 'content-type': 'application/json' };
const bodyLimitBytes = 64 * 1024;

let webDist: string;
let app: Hono;

beforeEach(async () => {
  webDist = await mkdtemp(join(tmpdir(), 'deskreps-web-dist-'));
  await writeFile(
    join(webDist, 'index.html'),
    '<!doctype html><title>DeskReps built UI</title>',
  );
  await mkdir(join(webDist, 'assets'));
  await writeFile(join(webDist, 'assets', 'index.js'), 'export {};');
  app = createApp({ startedAt, port: () => appPort, staticRoot: webDist });
});

afterEach(async () => {
  await rm(webDist, { recursive: true, force: true });
});

function send(path: string, options?: DaemonRequestOptions) {
  return app.request(daemonRequest(path, options));
}

async function expectRejection(
  response: Response,
  status: number,
  code: string,
) {
  expect(response.status).toBe(status);
  const body = ErrorBodySchema.parse(await response.json());
  expect(body.error.code).toBe(code);
}

// A write that passes every check reaches routing: GH-1 has no write routes,
// so it ends in the API's own 404.
async function expectPassedSecurity(response: Response) {
  await expectRejection(response, 404, 'not_found');
}

function corsHeaderNames(response: Response): string[] {
  return [...response.headers.keys()].filter((name) =>
    name.startsWith('access-control-'),
  );
}

const responseCases: [string, string, DaemonRequestOptions][] = [
  ['the state route', '/api/state', {}],
  ['a HEAD request', '/api/state', { method: 'HEAD' }],
  ['an unknown API path', '/api/does-not-exist', {}],
  ['the built UI at /', '/', {}],
  ['a built asset', '/assets/index.js', {}],
  ['a missing static file', '/missing.png', {}],
  ['a foreign Host rejection', '/api/state', { host: 'evil.example:4777' }],
  ['a missing content type rejection', '/api/state', { method: 'POST' }],
  [
    'a foreign Origin rejection',
    '/api/state',
    {
      method: 'POST',
      headers: { ...json, origin: 'http://evil.example' },
    },
  ],
  [
    'a body size rejection',
    '/api/state',
    {
      method: 'POST',
      headers: { ...json, 'content-length': String(bodyLimitBytes + 1) },
      body: new Uint8Array(bodyLimitBytes + 1),
    },
  ],
];

describe('AC 17: security headers', () => {
  test.each(responseCases)(
    '%s carries every security header',
    async (_name, path, options) => {
      const response = await send(path, options);

      for (const [name, value] of Object.entries(securityHeaders)) {
        expect(response.headers.get(name), name).toBe(value);
      }
    },
  );
});

describe('AC 18: Host check', () => {
  test.each([ownHost, `localhost:${String(appPort)}`])(
    'Host %s is the daemon itself and gets an answer',
    async (host) => {
      const response = await send('/api/state', { host });

      expect(response.status).toBe(200);
    },
  );

  const foreignHosts = [
    'evil.example:4777',
    'evil.example',
    '127.0.0.1:9999',
    'localhost:9999',
    '127.0.0.1',
    'localhost',
    '127.0.0.2:4777',
    '0.0.0.0:4777',
    '[::1]:4777',
    'localhost.evil.example:4777',
  ];
  const paths = ['/api/state', '/api/does-not-exist', '/', '/assets/index.js'];

  describe.each(foreignHosts)('Host %s', (host) => {
    test.each(paths)('%s answers 403 forbidden_host', async (path) => {
      await expectRejection(await send(path, { host }), 403, 'forbidden_host');
    });
  });

  test('a foreign Host is rejected before any check on writes', async () => {
    await expectRejection(
      await send('/api/state', {
        host: 'evil.example:4777',
        method: 'POST',
        body: new Uint8Array(bodyLimitBytes + 1),
      }),
      403,
      'forbidden_host',
    );
  });
});

describe('AC 19: content type on writes', () => {
  test.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
    '%s without a content type answers 415 unsupported_media_type',
    async (method) => {
      await expectRejection(
        await send('/api/state', { method }),
        415,
        'unsupported_media_type',
      );
    },
  );

  test.each([
    'text/plain',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
  ])(
    'a POST sent as %s answers 415 unsupported_media_type',
    async (contentType) => {
      await expectRejection(
        await send('/api/state', {
          method: 'POST',
          headers: { 'content-type': contentType },
          body: new TextEncoder().encode('{}'),
        }),
        415,
        'unsupported_media_type',
      );
    },
  );

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    '%s as application/json passes the security checks',
    async (method) => {
      await expectPassedSecurity(
        await send('/api/state', { method, headers: json }),
      );
    },
  );

  test.each(['GET', 'HEAD'])('%s needs no content type', async (method) => {
    const response = await send('/api/state', { method });

    expect(response.status).toBe(200);
  });
});

describe('AC 19: origin of writes', () => {
  test('a write with neither Origin nor Sec-Fetch-Site passes', async () => {
    await expectPassedSecurity(
      await send('/api/state', { method: 'POST', headers: json }),
    );
  });

  test('a write from the daemon’s own origin passes', async () => {
    await expectPassedSecurity(
      await send('/api/state', {
        method: 'POST',
        headers: { ...json, origin: ownOrigin },
      }),
    );
  });

  test('a write to localhost from the localhost origin passes', async () => {
    const host = `localhost:${String(appPort)}`;

    await expectPassedSecurity(
      await send('/api/state', {
        host,
        method: 'POST',
        headers: { ...json, origin: `http://${host}` },
      }),
    );
  });

  test.each([
    'http://evil.example',
    'null',
    `http://127.0.0.1:9999`,
    `https://${ownHost}`,
    `http://localhost:${String(appPort)}`,
  ])('a write from Origin %s answers 403 forbidden_origin', async (origin) => {
    await expectRejection(
      await send('/api/state', {
        method: 'POST',
        headers: { ...json, origin },
      }),
      403,
      'forbidden_origin',
    );
  });

  test.each(['same-origin', 'none'])(
    'a write with Sec-Fetch-Site %s passes',
    async (site) => {
      await expectPassedSecurity(
        await send('/api/state', {
          method: 'POST',
          headers: { ...json, 'sec-fetch-site': site },
        }),
      );
    },
  );

  test.each(['same-site', 'cross-site'])(
    'a write with Sec-Fetch-Site %s answers 403 forbidden_origin',
    async (site) => {
      await expectRejection(
        await send('/api/state', {
          method: 'POST',
          headers: { ...json, 'sec-fetch-site': site },
        }),
        403,
        'forbidden_origin',
      );
    },
  );

  test('a write from the own origin but a cross-site fetch answers 403 forbidden_origin', async () => {
    await expectRejection(
      await send('/api/state', {
        method: 'POST',
        headers: { ...json, origin: ownOrigin, 'sec-fetch-site': 'cross-site' },
      }),
      403,
      'forbidden_origin',
    );
  });

  // A request line in absolute form names a URL of its own; the browser
  // addressed the host in the Host header, so that is the own origin.
  function absoluteFormWrite(origin: string): Request {
    return new Request('http://evil.example/api/state', {
      method: 'POST',
      headers: { ...json, host: ownHost, origin },
    });
  }

  test('a write whose URL names the foreign Origin is still checked against the Host', async () => {
    await expectRejection(
      await app.request(absoluteFormWrite('http://evil.example')),
      403,
      'forbidden_origin',
    );
  });

  test('a write from the Host’s origin passes whatever host the URL names', async () => {
    await expectPassedSecurity(await app.request(absoluteFormWrite(ownOrigin)));
  });

  test('a foreign Origin is rejected before the body size', async () => {
    await expectRejection(
      await send('/api/state', {
        method: 'POST',
        headers: { ...json, origin: 'http://evil.example' },
        body: new Uint8Array(bodyLimitBytes + 1),
      }),
      403,
      'forbidden_origin',
    );
  });

  test('a missing content type is rejected before the body size', async () => {
    await expectRejection(
      await send('/api/state', {
        method: 'POST',
        body: new Uint8Array(bodyLimitBytes + 1),
      }),
      415,
      'unsupported_media_type',
    );
  });
});

describe('AC 20: body size', () => {
  test('a body of exactly 64 KiB passes', async () => {
    await expectPassedSecurity(
      await send('/api/state', {
        method: 'POST',
        headers: { ...json, 'content-length': String(bodyLimitBytes) },
        body: new Uint8Array(bodyLimitBytes),
      }),
    );
  });

  test('a body over 64 KiB with its length announced answers 413 payload_too_large', async () => {
    await expectRejection(
      await send('/api/state', {
        method: 'POST',
        headers: { ...json, 'content-length': String(bodyLimitBytes + 1) },
        body: new Uint8Array(bodyLimitBytes + 1),
      }),
      413,
      'payload_too_large',
    );
  });

  test('a streamed body over 64 KiB without a length answers 413 payload_too_large', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bodyLimitBytes));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });

    await expectRejection(
      await send('/api/state', { method: 'POST', headers: json, body }),
      413,
      'payload_too_large',
    );
  });
});

describe('AC 21: no CORS', () => {
  test.each(responseCases)(
    '%s carries no CORS headers',
    async (_name, path, options) => {
      expect(corsHeaderNames(await send(path, options))).toEqual([]);
    },
  );

  test('a request from a foreign Origin gets no CORS headers', async () => {
    const response = await send('/api/state', {
      headers: { origin: 'http://evil.example' },
    });

    expect(corsHeaderNames(response)).toEqual([]);
  });

  test.each(['http://evil.example', ownOrigin])(
    'a preflight from %s is refused without CORS headers',
    async (origin) => {
      const response = await send('/api/state', {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });

      // A preflight carries no Content-Type, and step 3 checks that first.
      expect(response.status).toBe(415);
      expect(corsHeaderNames(response)).toEqual([]);
    },
  );
});

// Playbook: a test walks `app.routes`, so a route added later outside the
// baseline fails here.
describe('every registered route', () => {
  function concretePath(routePath: string): string {
    return routePath.replace(/:[^/]+/g, 'x').replace(/\*/g, 'x');
  }

  function methodsToTry(routeMethod: string): string[] {
    return routeMethod === 'ALL' ? ['GET', 'POST'] : [routeMethod];
  }

  test('the app has routes to walk', () => {
    expect(app.routes.length).toBeGreaterThan(0);
  });

  test('every route answers a foreign Host with 403 forbidden_host', async () => {
    for (const route of app.routes) {
      for (const method of methodsToTry(route.method)) {
        const path = concretePath(route.path);
        const response = await send(path, {
          host: 'evil.example:4777',
          method,
          headers: json,
        });

        expect(response.status, `${method} ${path}`).toBe(403);
        const body = ErrorBodySchema.parse(await response.json());
        expect(body.error.code, `${method} ${path}`).toBe('forbidden_host');
      }
    }
  });

  test('every non-GET route answers a foreign Origin with 403 forbidden_origin', async () => {
    for (const route of app.routes) {
      const writeMethods = methodsToTry(route.method).filter(
        (method) => method !== 'GET' && method !== 'HEAD',
      );
      for (const method of writeMethods) {
        const path = concretePath(route.path);
        const response = await send(path, {
          method,
          headers: { ...json, origin: 'http://evil.example' },
        });

        expect(response.status, `${method} ${path}`).toBe(403);
        const body = ErrorBodySchema.parse(await response.json());
        expect(body.error.code, `${method} ${path}`).toBe('forbidden_origin');
      }
    }
  });
});
