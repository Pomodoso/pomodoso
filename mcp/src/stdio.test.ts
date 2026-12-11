import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Exercise the real bundled executable and transport, not just tool handlers.
test('bundled CLI speaks MCP on stdio and authenticates a loopback API call', async t => {
  const token = `pmd_${'0'.repeat(64)}`;
  const seen: Array<{ path: string | undefined; authorized: boolean }> = [];
  const http = createServer((request, response) => {
    const authorized = request.headers.authorization === `Bearer ${token}`;
    seen.push({ path: request.url, authorized });
    response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ agent_id: 'fixture', scopes: ['tasks:read'], uses_per_day: 10 }));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const client = new Client({ name: 'stdio-test', version: '0.1.0' });
  t.after(async () => {
    try { await client.close(); }
    finally { await new Promise<void>(resolve => { http.close(() => resolve()); }); }
  });
  const address = http.address();
  assert.ok(address && typeof address !== 'string');
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/cli.cjs', import.meta.url))],
    env: { POMODOSO_AGENT_TOKEN: token, POMODOSO_API_URL: `http://127.0.0.1:${address.port}` },
    stderr: 'pipe',
  }));
  assert.equal((await client.listTools()).tools.some(tool => tool.name === 'timer_status'), false);
  const result = await client.callTool({ name: 'whoami', arguments: {} });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { agent_id: 'fixture', scopes: ['tasks:read'], uses_per_day: 10 });
  assert.deepEqual(seen, [{ path: '/agent/v1/whoami', authorized: true }]);
});
