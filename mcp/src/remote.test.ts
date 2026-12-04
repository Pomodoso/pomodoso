import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { createRemoteServer } from './remote.ts';

const jwt = 'fixture.oauth.token';

test('remote HTTP authorizes against the backend, passes the same credential, and fails closed', async t => {
  let status = 200;
  const requests: Array<{ url: string | undefined; token: string | undefined }> = [];
  const api = createServer((req, res) => {
    requests.push({ url: req.url, token: req.headers.authorization });
    const result = status === 200 ? { user_id: 'configured-account', agent_id: 'remote-agent', scopes: ['tasks:read'] } : { error: 'backend_error' };
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(result));
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  const address = api.address();
  assert.ok(address && typeof address !== 'string');
  const remote = createRemoteServer({ resource: 'https://mcp.example.invalid/mcp', authorizationServer: 'https://auth.example.invalid/auth/v1',
    apiOrigin: `http://127.0.0.1:${address.port}` });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  const listen = remote.address();
  assert.ok(listen && typeof listen !== 'string');
  const client = new Client({ name: 'remote-test', version: '0.1.0' });
  t.after(async () => {
    await client.close();
    await Promise.all([remote, api].map(server => new Promise<void>(resolve => { server.close(() => resolve()); })));
  });
  const url = new URL(`http://127.0.0.1:${listen.port}/mcp`);
  const health = await fetch(new URL('/health', url));
  assert.deepEqual(await health.json(), { status: 'ok' });
  const stdio = await fetch(url, { method: 'POST', headers: { authorization: `Bearer pmd_${'0'.repeat(64)}` } });
  assert.equal(stdio.status, 401);
  assert.equal(requests.length, 0);
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${jwt}` } } }));
  const result = await client.callTool({ name: 'whoami', arguments: {} });
  assert.deepEqual(result.structuredContent, { user_id: 'configured-account', agent_id: 'remote-agent', scopes: ['tasks:read'] });
  assert.ok(requests.length >= 3);
  assert.ok(requests.every(req => req.url === '/agent/v1/whoami' && req.token === `Bearer ${jwt}`));
  status = 401;
  const denied = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${jwt}` } });
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('www-authenticate') ?? '', /https:\/\/mcp\.example\.invalid\/.well-known/);
  status = 500;
  const outage = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${jwt}` } });
  assert.equal(outage.status, 503);
  assert.deepEqual(await outage.json(), { error: 'mcp_unavailable' });
});

test('the remote bundle does not start with missing environment configuration', async () => {
  const actual = fileURLToPath(new URL('../dist/remote.cjs', import.meta.url));
  const child = spawn(process.execPath, [actual], { env: {}, stdio: 'ignore' });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1);
});
