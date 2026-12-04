import { createServer } from 'node:http';

import { AgentApiError, createAgentApi, parseApiOrigin } from './agent-api.ts';
import { createMcpHttpHandler } from './http.ts';

export function createRemoteServer(options: { resource: string; authorizationServer: string; apiOrigin: string }) {
  const apiOrigin = parseApiOrigin(options.apiOrigin).origin;
  const handler = createMcpHttpHandler({
    resource: options.resource,
    authorizationServer: options.authorizationServer,
    async authorize(bearer) {
      // Do not accept stdio pairing credentials at the OAuth resource. The
      // backend, not this shape check, validates signature, audience and grant.
      if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(bearer)) return undefined;
      const api = createAgentApi(apiOrigin, bearer);
      try {
        await api.request('GET', '/agent/v1/whoami');
        return api;
      } catch (error) {
        if (error instanceof AgentApiError && (error.status === 401 || error.status === 403)) return undefined;
        throw error;
      }
    },
  });
  return createServer({ headersTimeout: 10_000, requestTimeout: 20_000, keepAliveTimeout: 5_000 }, (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end('{"status":"ok"}');
      return;
    }
    void handler(req, res).catch(() => { res.destroy(); });
  });
}
