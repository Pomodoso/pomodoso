import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { createMcpHttpHandler } from './http.ts';

async function fixture(t: TestContext) {
  const issuer = 'https://auth.example.invalid/auth/v1';
  const tokens = new Map([['account-a-token', 'account-a'], ['account-b-token', 'account-b']]);
  let handler: ReturnType<typeof createMcpHttpHandler>;
  const server = createServer((req, res) => { void handler(req, res); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const resource = new URL(`http://127.0.0.1:${address.port}/mcp`);
  handler = createMcpHttpHandler({ resource: resource.href, authorizationServer: issuer, authorize: async token => {
    const user = tokens.get(token);
    if (!user) return undefined;
    return { async request(method, path) {
      assert.equal(method, 'GET');
      assert.equal(path, '/agent/v1/whoami');
      return { user_id: user };
    } };
  } });
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  return { resource, issuer, tokens };
}

test('unauthenticated requests discover the public resource and issuer', async t => {
  const { resource, issuer } = await fixture(t);
  const missing = await fetch(resource, { method: 'POST' });
  const metadata = new URL('/.well-known/oauth-protected-resource/mcp', resource);
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get('www-authenticate'), `Bearer resource_metadata="${metadata.href}"`);
  const invalid = await fetch(resource, { method: 'POST', headers: { authorization: 'Bearer revoked' } });
  assert.equal(invalid.status, 401);
  assert.match(invalid.headers.get('www-authenticate') ?? '', /invalid_token/);
  for (const url of [metadata, new URL('/.well-known/oauth-protected-resource', resource)]) {
    const result = await fetch(url);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      resource: resource.href, authorization_servers: [issuer], bearer_methods_supported: ['header'],
    });
  }
});

test('Streamable HTTP runs the same tools with no cross-request identity and rechecks revoked tokens', async t => {
  const { resource, tokens } = await fixture(t);
  async function connect(token: string) {
    const client = new Client({ name: 'http-fixture', version: '0.1.0' });
    t.after(() => client.close());
    const transport = new StreamableHTTPClientTransport(resource, { requestInit: { headers: { authorization: `Bearer ${token}` } } });
    await client.connect(transport);
    assert.equal(transport.sessionId, undefined);
    return client;
  }
  const [a, b] = await Promise.all([connect('account-a-token'), connect('account-b-token')]);
  assert.ok((await a.listTools()).tools.some(tool => tool.name === 'log_time'));
  const who = { name: 'whoami', arguments: {} };
  const results = await Promise.all([a.callTool(who), b.callTool(who)]);
  assert.deepEqual(results.map(result => result.structuredContent), [{ user_id: 'account-a' }, { user_id: 'account-b' }]);
  tokens.delete('account-a-token');
  await assert.rejects(a.callTool(who), /invalid_token/);
  assert.deepEqual((await b.callTool(who)).structuredContent, { user_id: 'account-b' });
});

test('HTTP rejects cross-origin browser requests and bounds JSON before MCP dispatch', async t => {
  const { resource } = await fixture(t);
  const headers = { authorization: 'Bearer account-a-token', 'content-type': 'application/json' };
  const foreign = await fetch(resource, { method: 'POST', headers: { ...headers, origin: 'https://unrelated.invalid' } });
  assert.equal(foreign.status, 403);
  assert.equal((await fetch(resource)).status, 405);
  assert.equal((await fetch(resource, { method: 'POST', headers, body: '{invalid' })).status, 400);
  assert.equal((await fetch(resource, { method: 'POST', headers, body: 'x'.repeat(65_537) })).status, 413);
});
