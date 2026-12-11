// Local integration only. Start from an empty, disposable PostgreSQL database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright-core';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const cli = join(repo, 'mcp/dist/cli.cjs');
const api = 'http://127.0.0.1:18780';
const web = 'http://127.0.0.1:18781';
const db = process.env.POMODOSO_E2E_DATABASE_URL;
const backend = process.env.POMODOSO_E2E_BACKEND;
assert.ok(backend, 'POMODOSO_E2E_BACKEND must point to the compiled backend');
assert.ok(db, 'POMODOSO_E2E_DATABASE_URL must point to a disposable local database');
assert.match(db, /^postgres(?:ql)?:\/\/(?:[^/]*@)?(?:localhost|127\.0\.0\.1)(?::\d+)?\/pomodoso_mcp_e2e_[a-z0-9_]+(?:\?sslmode=disable)?$/);

const secret = randomBytes(32).toString('hex');
const user = { id: randomUUID(), aud: 'authenticated', email: 'mcp-e2e@example.test', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
const claims = { sub: user.id, aud: user.aud, email: user.email, exp: Math.floor(Date.now() / 1000) + 3600 };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
const humanToken = `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
const fixtureSession = { access_token: humanToken, refresh_token: 'fixture', token_type: 'bearer', expires_at: claims.exp, expires_in: 3600, user };
const auth = createServer((request, response) => {
  response.setHeader('access-control-allow-origin', web);
  response.setHeader('access-control-allow-headers', request.headers['access-control-request-headers'] ?? 'content-type');
  response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  response.setHeader('content-type', 'application/json');
  if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
  if (request.url === '/auth/v1/.well-known/jwks.json') { response.end('{"keys":[]}'); return; }
  if (request.method === 'POST' && request.url === '/auth/v1/token?grant_type=password') {
    request.resume();
    response.end(JSON.stringify(fixtureSession));
    return;
  }
  if (request.method === 'GET' && request.url === '/auth/v1/user' && request.headers.authorization === `Bearer ${humanToken}`) {
    response.end(JSON.stringify(user));
    return;
  }
  response.writeHead(404).end('{}');
});
const home = await mkdtemp(join(tmpdir(), 'pomodoso-mcp-e2e-'));
const children = [];
function run(cmd, args, env = {}, stdio = 'ignore', cwd = home) {
  const child = spawn(cmd, args, { cwd, env: { PATH: process.env.PATH, HOME: home, ...env }, stdio });
  children.push(child);
  return child;
}
async function until(fn, message) {
  for (let i = 0; i < 160; i++) {
    const result = await fn();
    if (result) return result;
    await sleep(100);
  }
  throw new Error(message);
}
async function isUp(url) {
  try { return (await fetch(url, { signal: AbortSignal.timeout(1000) })).ok; }
  catch { return false; }
}

let client;
let browser;
try {
  auth.listen(0, '127.0.0.1');
  await once(auth, 'listening');
  const supabase = `http://127.0.0.1:${auth.address().port}`;
  run(backend, [], { DATABASE_URL: db, SUPABASE_URL: supabase, SUPABASE_JWT_SECRET: secret,
    AGENTS_ENABLED: 'true', FRONTEND_URL: web, PORT: new URL(api).port }, ['ignore', 'ignore', 'inherit']);
  run(process.execPath, [join(repo, 'web/node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', new URL(web).port, '--strictPort'], {
    VITE_API_URL: api, VITE_AGENTS_ENABLED: 'true', VITE_SUPABASE_URL: supabase, VITE_SUPABASE_ANON_KEY: 'local-fixture',
    VITE_GA_ID: '', VITE_SENTRY_DSN: '', VITE_CRISP_WEBSITE_ID: '',
  }, ['ignore', 'ignore', 'inherit'], join(repo, 'web'));
  await until(() => isUp(`${api}/health`), 'Backend did not start');
  await until(() => isUp(`${web}/agents/connect`), 'Web did not start');

  const env = { POMODOSO_API_URL: api };
  const pairing = run(process.execPath, [cli, 'connect', '--name', 'Pairing fixture'], env, ['ignore', 'ignore', 'pipe']);
  const done = once(pairing, 'exit');
  let diagnostics = '';
  pairing.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
  const [, url, code] = await until(() => diagnostics.match(/Open (http:\/\/\S+) and enter verification code ([a-f0-9]{12})\./), 'CLI did not display a pairing code');
  assert.equal(new URL(url).origin, web);
  const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => console.error(error.message));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByText('Sign in to your account').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('next'), new URL(url).pathname + new URL(url).search);
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill('fixture-secret');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText('Pairing fixture', { exact: true }).waitFor();
  const approve = page.getByRole('button', { name: 'Approve connection' });
  assert.equal(await approve.isDisabled(), true);
  assert.equal(await page.locator('input:checked').count(), 0);
  const input = page.getByLabel('Verification code from your MCP client');
  await input.fill(code === '000000000000' ? '111111111111' : '000000000000');
  await page.getByLabel('Read tasks, projects and workspaces').check();
  await page.getByLabel('Log focus time, run agent-only work spans and delete time entries').check();
  assert.equal(await approve.isDisabled(), true, 'Consent must be explicit');
  await page.getByLabel('I agree to sync eligible Pomodoso data', { exact: false }).check();
  await approve.click();
  await page.getByRole('alert').getByText(/code is incorrect/).waitFor();
  await input.fill(code);
  await approve.click();
  await page.getByText('Approved. Return to your MCP client to finish connecting.').waitFor();
  const codeResult = await Promise.race([done, sleep(15_000, [-1], { ref: false })]);
  assert.equal(codeResult[0], 0, 'CLI did not store the redeemed credential');

  client = new Client({ name: 'pairing-smoke', version: '0.1.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli], env: { HOME: home, ...env }, stderr: 'pipe' }));
  const result = await client.callTool({ name: 'whoami', arguments: {} });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent?.user_id, user.id);
  assert.deepEqual(result.structuredContent?.scopes, ['tasks:read', 'time:write']);
  assert.equal(result.structuredContent?.uses_per_day, 10);
  const workspaces = await client.callTool({ name: 'list_workspaces', arguments: {} });
  assert.equal(workspaces.isError, undefined);
  const denied = await client.callTool({ name: 'list_habits', arguments: {} });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /403/);

  const device = randomUUID();
  const workspace = randomUUID();
  const task = randomUUID();
  const sessionId = randomUUID();
  const headers = { authorization: `Bearer ${humanToken}`, 'x-pomodoso-device': device };
  const pushed = await fetch(`${api}/sync/push`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ entities: [
      { table: 'workspace', id: workspace, data: { name: 'Local QA' } },
      { table: 'task', id: task, data: { workspace_id: workspace, title: 'Local QA task' } },
    ] }),
  });
  assert.equal(pushed.status, 200);
  assert.deepEqual(await pushed.json(), { accepted: 2 });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    return result.structuredContent;
  };
  const pull = async (since) => {
    const query = new URLSearchParams({ time_tombstones: 'true', ...(since ? { since } : {}) });
    const response = await fetch(`${api}/sync/pull?${query}`, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  const start = { task_id: task, id: sessionId };
  const opened = await call('start_work', start);
  assert.equal(opened.status, 'active');
  assert.deepEqual(await call('start_work', start), opened);
  const duringWork = await pull();
  assert.ok(!duringWork.entities.some(e => e.id === sessionId));
  await call('heartbeat_work', { session_id: sessionId });
  const stop = { session_id: sessionId, seconds: 72 };
  const closed = await call('stop_work', stop);
  assert.equal(closed.status, 'completed');
  assert.equal(closed.duration_seconds, 72);
  assert.deepEqual(await call('stop_work', stop), closed);
  const afterWork = await pull(duringWork.server_time);
  const entry = afterWork.entities.find(e => e.id === sessionId);
  assert.equal(entry?.table, 'pomodoro_session');
  assert.equal(entry.data.mode, 'stopwatch');
  assert.equal(entry.data.duration_seconds, 72);
  await call('delete_time_entry', { task_id: task, entry_id: sessionId });
  const afterDelete = await pull(afterWork.server_time);
  assert.ok(afterDelete.entities.find(e => e.id === sessionId)?.deleted_at);

  const revoke = await fetch(`${api}/agents/${result.structuredContent.agent_id}`, { method: 'DELETE', headers });
  assert.equal(revoke.status, 204);
  const revoked = await client.callTool({ name: 'whoami', arguments: {} });
  assert.equal(revoked.isError, true);
  assert.match(revoked.content[0].text, /401/);
  const draining = await pull();
  assert.ok(draining.entities.find(e => e.id === sessionId)?.deleted_at);
  const ack = await fetch(`${api}/agents/sync/drain`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ device_id: device, receipt: draining.drain_receipt, recovery_epoch: 0 }),
  });
  assert.equal(ack.status, 204);
  assert.equal((await fetch(`${api}/sync/pull`, { headers })).status, 403);
  console.log('Chrome approval → Rust/PostgreSQL → stdio work span → sync/tombstone → revoke and drain: OK');
} finally {
  await client?.close();
  await browser?.close();
  for (const child of children.reverse()) child.kill();
  auth.close();
  await sleep(400);
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
}
