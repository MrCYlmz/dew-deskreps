import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

import type { StateResponse } from './contract.js';
import { securityBaseline } from './security.js';

export interface AppDeps {
  startedAt: Date;
  // Read per request: with port 0 the bound port is known only after the app
  // exists.
  port: () => number;
  // Built UI (web/dist/); left out where only the API is needed.
  staticRoot?: string;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  // Before every route and handler, so nothing escapes the baseline.
  app.use('*', ...securityBaseline(deps.port));

  app.get('/api/state', (c) => {
    const state: StateResponse = {
      session: { startedAt: deps.startedAt.toISOString() },
      pendingReminder: null,
      nextDueAt: null,
      meeting: { inMeeting: false },
    };
    return c.json(state);
  });

  app.all('/api/*', (c) =>
    c.json(
      {
        error: {
          code: 'not_found',
          message: `No route for ${c.req.method} ${c.req.path}`,
        },
      },
      404,
    ),
  );

  if (deps.staticRoot !== undefined) {
    app.use('*', serveStatic({ root: deps.staticRoot }));
  }

  return app;
}
