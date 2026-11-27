import type { AddressInfo, Socket } from 'node:net';

import { serve } from '@hono/node-server';
import { Hono } from 'hono';

import { createApp } from '../api/app.js';
import { securityBaseline } from '../api/security.js';
import type { RaisedWarning } from '../api/responses.js';
import type { EventHub } from '../api/sse.js';
import type { Config } from '../config.js';
import type { Logger, Repository } from '../domain/ports.js';
import type { ReminderService } from './reminder-service.js';

// The API holds the user's data: never reachable from other machines.
const HOSTNAME = '127.0.0.1';

export interface Services {
  repository: Repository;
  reminders: ReminderService;
  events: EventHub;
  desktopWarnings?: () => readonly RaisedWarning[];
}

export interface BindOptions {
  // 0 takes a free port; BoundDaemon.port reports the real one.
  port: number;
  staticRoot?: string;
  config: () => Config;
  logger: Logger;
}

export interface DaemonOptions extends BindOptions, Services {}

export interface RunningDaemon {
  port: number;
  // Stops accepting connections; resolves once the open ones have ended.
  stop(): Promise<void>;
}

export interface BoundDaemon extends RunningDaemon {
  // Answers the requests held since the bind, and every later one.
  serve(services: Services): void;
  // Closes every open connection, held ones included.
  closeConnections(): void;
}

// SPEC §3.5 startup order: the port is bound before the data is loaded, and
// a request that arrives meanwhile passes the security baseline, then waits
// for `serve`.
export async function bindDaemon(options: BindOptions): Promise<BoundDaemon> {
  let boundPort = options.port;
  const port = () => boundPort;
  const loaded = Promise.withResolvers<Hono>();
  let app: Hono | undefined;

  const holding = new Hono();
  holding.use('*', ...securityBaseline(port));
  holding.all('*', async (c) => (await loaded.promise).fetch(c.req.raw, c.env));

  const sockets = new Set<Socket>();
  const { server, address } = await new Promise<{
    server: ReturnType<typeof serve>;
    address: AddressInfo;
  }>((resolve, reject) => {
    const server = serve(
      {
        fetch: (request, env) => (app ?? holding).fetch(request, env),
        port: options.port,
        hostname: HOSTNAME,
      },
      (address) => {
        server.off('error', reject);
        resolve({ server, address });
      },
    );
    server.once('error', reject);
    server.on('connection', (socket: Socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
  });
  boundPort = address.port;

  return {
    port: address.port,
    serve(services) {
      app = createApp({
        port,
        ...(options.staticRoot !== undefined && {
          staticRoot: options.staticRoot,
        }),
        repository: services.repository,
        reminders: services.reminders,
        events: services.events,
        ...(services.desktopWarnings !== undefined && {
          desktopWarnings: services.desktopWarnings,
        }),
        config: options.config,
        logger: options.logger,
      });
      loaded.resolve(app);
    },
    closeConnections() {
      for (const socket of sockets) socket.destroy();
    },
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

export async function startDaemon(
  options: DaemonOptions,
): Promise<RunningDaemon> {
  const daemon = await bindDaemon(options);
  daemon.serve({
    repository: options.repository,
    reminders: options.reminders,
    events: options.events,
  });
  return daemon;
}
