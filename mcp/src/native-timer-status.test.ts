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

test('opted-in control forwards the observed session once and reports uncertainty without replay', {
  skip: process.platform !== 'darwin' && process.platform !== 'linux', timeout: 10000,
}, async t => {
  const home = await mkdtemp('/tmp/pmd-stdio-ctl-');
  const input = new PassThrough();
  const output = new PassThrough();
  const host = await startNativeTimerHost({ directory: join(home, '.pomodoso-timer'), input, output, deadlineMs: 300 });
  const client = new Client({ name: 'local-timer-control-test', version: '0.1.0' });
  t.after(async () => {
    try { await client.close(); }
    finally { host.close(); await host.done; await rm(home, { recursive: true, force: true }); }
  });
  const session = '9cb3150b-9b78-43c0-9cb6-abe7908df195';
  const active = { session_id: session, status: 'active', mode: 'pomodoro', started_at_ms: 1, planned_seconds: 1500, paused_at_ms: null };
  const seen: unknown[] = [];
  let silent = false;
  const decoder = new NativeTimerDecoder();
  output.on('data', chunk => decoder.push(chunk, value => {
    const request = parseLocalTimerRequest(value)!;
    seen.push({ op: request.op, ...('session_id' in request ? { session_id: request.session_id } : {}) });
    if (silent) return; // Chrome never answers: the host must report uncertainty.
    const reply = request.op === 'pause' && request.session_id !== session
      ? { version: 1, id: request.id, ok: false, error: 'state_changed' }
      : { version: 1, id: request.id, ok: true, timer: active };
    input.write(encodeNativeTimerFrame(reply));
  }));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/cli.cjs', import.meta.url)), '--local-timer-control'],
    env: { HOME: home, POMODOSO_AGENT_TOKEN: `pmd_${'0'.repeat(64)}`, POMODOSO_API_URL: 'http://127.0.0.1:1' }, stderr: 'pipe',
  }));
  const names = (await client.listTools()).tools.map(tool => tool.name).filter(name => /(^timer_|_pomodoro$)/.test(name)).sort();
  assert.deepEqual(names, ['pause_pomodoro', 'resume_pomodoro', 'start_pomodoro', 'stop_pomodoro', 'timer_status']);
  assert.deepEqual((await client.callTool({ name: 'start_pomodoro', arguments: {} })).structuredContent, active);
  const stale = await client.callTool({ name: 'pause_pomodoro', arguments: { session_id: '00000000-0000-4000-8000-000000000001' } });
  assert.equal(stale.isError, true);
  assert.match(JSON.stringify(stale.content), /timer changed/);
  silent = true;
  const unknown = await client.callTool({ name: 'pause_pomodoro', arguments: { session_id: session } });
  assert.equal(unknown.isError, true);
  assert.match(JSON.stringify(unknown.content), /may or may not have been applied/);
  await host.done; // The host tears down Chrome's channel rather than retrying.
  assert.deepEqual(seen, [{ op: 'start' }, { op: 'pause', session_id: '00000000-0000-4000-8000-000000000001' }, { op: 'pause', session_id: session }]);
});
