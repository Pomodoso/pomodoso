import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseLocalTimerRequest } from '@pomodoso/types/local-timer-bridge';
import { encodeNativeTimerFrame, NativeTimerDecoder } from './native-timer-framing.ts';
import { startNativeTimerHost } from './native-timer-host.ts';

test('opted-in stdio CLI reads native status without an API call and does not expose mutations', {
  skip: process.platform !== 'darwin' && process.platform !== 'linux', timeout: 8000,
}, async t => {
  const home = await mkdtemp('/tmp/pmd-stdio-timer-');
  const input = new PassThrough();
  const output = new PassThrough();
  const host = await startNativeTimerHost({ directory: join(home, '.pomodoso-timer'), input, output });
  const client = new Client({ name: 'local-timer-stdio-test', version: '0.1.0' });
  t.after(async () => {
    try { await client.close(); }
    finally { host.close(); await host.done; await rm(home, { recursive: true, force: true }); }
  });
  const status = { session_id: null, status: 'idle', mode: 'pomodoro', started_at_ms: null, planned_seconds: null, paused_at_ms: null };
  const decoder = new NativeTimerDecoder();
  let requests = 0;
  output.on('data', chunk => decoder.push(chunk, value => {
    const request = parseLocalTimerRequest(value);
    assert.equal(request?.op, 'status');
    requests++;
    input.write(encodeNativeTimerFrame({ version: 1, id: request!.id, ok: true, timer: status }));
  }));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/cli.cjs', import.meta.url)), '--local-timer-status'],
    // Status comes from the socket, not an API (nothing on loopback port 1).
    env: { HOME: home, POMODOSO_AGENT_TOKEN: `pmd_${'0'.repeat(64)}`, POMODOSO_API_URL: 'http://127.0.0.1:1' }, stderr: 'pipe',
  }));
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  assert.deepEqual(tools.filter(name => /(^timer_|_pomodoro$)/.test(name)), ['timer_status']);
  assert.deepEqual((await client.callTool({ name: 'timer_status', arguments: {} })).structuredContent, status);
  assert.equal(requests, 1);
  host.close(); await host.done;
  assert.equal((await client.callTool({ name: 'timer_status', arguments: {} })).isError, true);
  assert.equal(requests, 1);
});
