import type { AddressInfo } from 'node:net';

import { serve } from '@hono/node-server';

import { createApp } from '../api/app.js';
import type { Clock } from '../domain/ports.js';

// The API holds the user's data: never reachable from other machines.
const HOSTNAME = '127.0.0.1';

export interface DaemonOptions {
  clock: Clock;
  // 0 takes a free port; RunningDaemon.port reports the real one.
  port: number;
  staticRoot?: string;
}

export interface RunningDaemon {
  port: number;
  stop(): Promise<void>;
}

export async function startDaemon(
  options: DaemonOptions,
): Promise<RunningDaemon> {
  let boundPort = options.port;
  const app = createApp({
    startedAt: options.clock.now(),
    port: () => boundPort,
    ...(options.staticRoot !== undefined && {
      staticRoot: options.staticRoot,
    }),
  });

  const { server, address } = await new Promise<{
    server: ReturnType<typeof serve>;
    address: AddressInfo;
  }>((resolve, reject) => {
    const server = serve(
      { fetch: app.fetch, port: options.port, hostname: HOSTNAME },
      (address) => {
        server.off('error', reject);
        resolve({ server, address });
      },
    );
    server.once('error', reject);
  });
  boundPort = address.port;

  return {
    port: address.port,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
