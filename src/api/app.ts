import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { routePath } from 'hono/route';

import type { Config } from '../config.js';
import { createExerciseService } from '../daemon/exercise-service.js';
import {
  RequestRefused,
  type ReminderService,
} from '../daemon/reminder-service.js';
import type { Logger, Repository } from '../domain/ports.js';
import { describeForLog } from '../storage/errors.js';
import { errorResponse } from './errors.js';
import { stateResponse, type RaisedWarning } from './responses.js';
import { registerRoutes } from './routes.js';
import { escapeControlCharacters } from '../domain/issues.js';
import { securityBaseline } from './security.js';
import type { EventHub } from './sse.js';

export interface AppDeps {
  // Read per request: with port 0 the bound port is known only after the app
  // exists.
  port: () => number;
  // Built UI (web/dist/); left out where only the API is needed.
  staticRoot?: string;
  repository: Repository;
  reminders: ReminderService;
  events: EventHub;
  config: () => Config;
  logger: Logger;
  // The warnings of the desktop adapters (SPEC §5), for the state body.
  desktopWarnings: () => readonly RaisedWarning[];
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  // Before every route and handler, so nothing escapes the baseline.
  app.use('*', ...securityBaseline(deps.port));

  const { reminders, events } = deps;
  const state = () =>
    stateResponse(reminders.state(), [
      ...deps.desktopWarnings(),
      ...events.warnings(),
    ]);
  events.readStateFrom(state);
  registerRoutes(app, {
    ...deps,
    exercises: createExerciseService(reminders),
    state,
  });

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
    // The route pattern, not the path: the path is the client's text.
    deps.logger.error(
      `${c.req.method} ${routePath(c)} failed: ${describeForLog(error)}`,
    );
    return errorResponse(c, 'internal_error', 'Internal error');
  });

  return app;
}
