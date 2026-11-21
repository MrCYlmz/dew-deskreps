import { request, type IncomingHttpHeaders } from 'node:http';
import { connect } from 'node:net';

import { ErrorBodySchema } from './http.js';

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

// node:http, unlike fetch, sends the Host header as given and streams a body
// in chunks without a Content-Length.
export function rawRequest(
  port: number,
  options: {
    path: string;
    host?: string;
    method?: string;
    headers?: Record<string, string>;
    chunks?: Uint8Array[];
  },
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: {
          ...options.headers,
          host: options.host ?? `127.0.0.1:${String(port)}`,
        },
        agent: false,
      },
      (incoming) => {
        let body = '';
        incoming.setEncoding('utf8');
        incoming.on('data', (chunk: string) => {
          body += chunk;
        });
        incoming.on('end', () => {
          resolve({
            status: incoming.statusCode ?? 0,
            headers: incoming.headers,
            body,
          });
        });
      },
    );
    outgoing.on('error', reject);
    for (const chunk of options.chunks ?? []) outgoing.write(chunk);
    outgoing.end();
  });
}

export function errorCode(response: RawResponse): string {
  return ErrorBodySchema.parse(JSON.parse(response.body)).error.code;
}

export function acceptsConnection(
  host: string,
  port: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      resolve(false);
    });
  });
}
