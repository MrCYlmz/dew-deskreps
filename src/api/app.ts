import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

import type { StateResponse } from './contract.js';

export interface AppDeps {
  startedAt: Date;
  // Built UI (web/dist/); left out where only the API is needed.
  staticRoot?: string;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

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
