import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { Config } from '../config.js';
import {
  RequestRefused,
  type ReminderService,
} from '../daemon/reminder-service.js';
import type { Logger, Repository } from '../domain/ports.js';
import { errorResponse } from './errors.js';
import { registerRoutes } from './routes.js';
import { escapeControlCharacters } from '../domain/issues.js';
import { securityBaseline } from './security.js';

export interface AppDeps {
  // Read per request: with port 0 the bound port is known only after the app
  // exists.
  port: () => number;
  // Built UI (web/dist/); left out where only the API is needed.
  staticRoot?: string;
  repository: Repository;
  reminders: ReminderService;
  config: () => Config;
  // Left out where internal errors need not be logged.
  logger?: Logger;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  // Before every route and handler, so nothing escapes the baseline.
  app.use('*', ...securityBaseline(deps.port));

  registerRoutes(app, deps);

  app.all('/api/*', (c) =>
    errorResponse(
      c,
      'not_found',
      `No route for ${c.req.method} ${escapeControlCharacters(c.req.path)}`,
    ),
  );

  if (deps.staticRoot !== undefined) {
    app.use('*', serveStatic({ root: deps.staticRoot }));
  }

  app.onError((error, c) => {
    if (error instanceof RequestRefused) {
      return errorResponse(c, error.code, error.message);
    }
    // The JSON validator's answer to a body that does not parse.
    if (error instanceof HTTPException && error.status === 400) {
      return errorResponse(
        c,
        'invalid_request',
        'the request body is not valid JSON',
      );
    }
    deps.logger?.error(
      `${c.req.method} ${c.req.path} failed: ${error.name}: ${error.message}`,
    );
    return errorResponse(c, 'internal_error', 'Internal error');
  });

  return app;
}
