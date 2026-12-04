import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import type { AgentApi } from './agent-api.ts';
import { createPomodosoServer } from './tools.ts';

const metadataPath = '/.well-known/oauth-protected-resource';
const maxBodyBytes = 64 * 1024;

interface HttpOptions {
  resource: string;
  authorizationServer: string;
  /** Validate and bind the bearer to an active agent on every MCP request. */
  authorize: (bearer: string) => Promise<AgentApi | undefined>;
}

function endpoint(value: string): URL {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username || url.password || url.search || url.hash) throw new Error('Invalid MCP OAuth endpoint.');
  return url;
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

class PayloadError extends Error {
  readonly status: number;
  constructor(status: number) { super(); this.status = status; }
}

async function jsonBody(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers['content-length']) > maxBodyBytes) throw new PayloadError(413);
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new PayloadError(415);
  const chunks: Buffer[] = [];
  let length = 0;
  // Leave the socket intact so the 413 response can be sent before disconnecting.
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    length += chunk.byteLength;
    if (length > maxBodyBytes) throw new PayloadError(413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new PayloadError(400); }
}

/** Internal transport factory. No public listener until a real OAuth authorizer is wired. */
export function createMcpHttpHandler(options: HttpOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const resource = endpoint(options.resource);
  // Validate but keep the exact configured issuer identifier in metadata.
  endpoint(options.authorizationServer);
  if (resource.pathname !== '/mcp') throw new Error('The MCP resource must use /mcp.');
  const resourceMetadata = new URL(`${metadataPath}${resource.pathname}`, resource);
  const discovery = {
    resource: resource.href,
    authorization_servers: [options.authorizationServer],
    bearer_methods_supported: ['header'],
  };

  return async (req, res) => {
    // No browser cross-origin use. Native MCP clients generally omit Origin.
    if (req.headers.origin !== undefined && req.headers.origin !== resource.origin) {
      json(res, 403, { error: 'invalid_origin' });
      return;
    }
    if (req.method === 'GET' && (req.url === metadataPath || req.url === resourceMetadata.pathname)) {
      json(res, 200, discovery);
      return;
    }
    if (req.url !== resource.pathname) { json(res, 404, { error: 'not_found' }); return; }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      json(res, 405, { error: 'method_not_allowed' });
      return;
    }
    const reject = (invalid: boolean) => {
      const error = invalid ? ', error="invalid_token"' : '';
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadata.href}"${error}`);
      json(res, 401, { error: invalid ? 'invalid_token' : 'unauthorized' });
    };
    const authorization = req.headers.authorization;
    const bearer = authorization && authorization.length <= 8192
      ? authorization.match(/^Bearer ([A-Za-z0-9._~+/-]+=*)$/i)?.[1] : undefined;
    if (!bearer) { reject(authorization !== undefined); return; }

    try {
      const api = await options.authorize(bearer);
      if (!api) { reject(true); return; }
      const body = await jsonBody(req);
      const server = createPomodosoServer(api);
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      // Each request gets a separate protocol instance. No session ID can
      // authorize another request, and there is no retained MCP server state.
      res.once('close', () => { void server.close().catch(() => undefined); });
      await server.connect(transport);
      res.setHeader('Cache-Control', 'no-store');
      await transport.handleRequest(req, res, body);
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof PayloadError) {
        if (error.status === 413) res.setHeader('Connection', 'close');
        json(res, error.status, { error: 'invalid_payload' });
      } else {
        json(res, 503, { error: 'mcp_unavailable' });
      }
    }
  };
}
