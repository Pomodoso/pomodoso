// Real Chrome smoke with an isolated profile and a fixture-only allowlisted ID.
// Build the extension with VITE_MCP_TIMER_PREVIEW=true, and build the MCP host first.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { endianness } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, openTab, sleep } from './driver.mjs';

const home = await mkdtemp('/tmp/pmd-realnative.');
let chrome;
try {
  const dir = join(home, 'extension');
  await cp(fileURLToPath(new URL('../dist', import.meta.url)), dir, { recursive: true });
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.ok(manifest.optional_permissions?.includes('nativeMessaging'), 'build with VITE_MCP_TIMER_PREVIEW=true');
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pub = publicKey.export({ type: 'spki', format: 'der' });
  const id = [...createHash('sha256').update(pub).digest('hex').slice(0, 32)].map(h => 'abcdefghijklmnop'[parseInt(h, 16)]).join('');
  const origin = `chrome-extension://${id}/`;
  manifest.key = pub.toString('base64');
  manifest.optional_permissions = manifest.optional_permissions.filter(p => p !== 'nativeMessaging');
  manifest.permissions.push('nativeMessaging'); // isolated fixture, not the shipped permission flow
  await writeFile(manifestPath, JSON.stringify(manifest));

  const bundle = fileURLToPath(new URL('../../mcp/dist/native-timer-host.cjs', import.meta.url));
  assert.ok((await lstat(bundle)).isFile());
  const launcher = join(home, 'launcher');
  const socketPath = join(home, '.pomodoso-timer/bridge.sock');
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  // Only this fixture wrapper maps its throwaway origin to the pinned origin.
  await writeFile(launcher, `#!/bin/sh\n[ "$1" = '${origin}' ] || exit 1\nHOME=${quote(home)} exec ${quote(process.execPath)} ${quote(bundle)} chrome-extension://kloaflkoffpkpldhaipegeabhhkijhbj/\n`, { mode: 0o700 });
  chrome = await launch(dir, { prepareProfile: async profile => {
    const hosts = join(profile, 'NativeMessagingHosts');
    await mkdir(hosts);
    await writeFile(join(hosts, 'com.pomodoso.timer.json'), JSON.stringify({
      name: 'com.pomodoso.timer', description: 'isolated test', path: launcher, type: 'stdio', allowed_origins: [origin],
    }));
  } });
  assert.equal(chrome.extensionId, id);
  const tab = await openTab(chrome);
  const waitUntil = Date.now() + 10000;
  while (!await lstat(socketPath).then(st => st.isSocket(), () => false)) {
    if (Date.now() > waitUntil) throw new Error('Chrome did not start the fixture native host');
    await sleep(100);
  }
  await tab.js(`chrome.storage.local.set({ timerState: { status:'active', mode:'pomodoro', sessionId: '00000000-0000-4000-8000-000000000001', pomodoroStartedAt: 42, pomosDate: null, plannedDurationSeconds: 1500, pomoPausedAt: null, taskTitle: 'Private fixture' } })`);
  const little = endianness() === 'LE';
  const rpc = (op) => new Promise((resolve, reject) => {
    const requestId = randomUUID();
    const body = Buffer.from(JSON.stringify({ version: 1, id: requestId, op }));
    const header = Buffer.alloc(4);
    if (little) header.writeUInt32LE(body.length); else header.writeUInt32BE(body.length);
    const s = createConnection(socketPath, () => s.end(Buffer.concat([header, body])));
    const chunks = [];
    s.setTimeout(3000, () => s.destroy(new Error('deadline')));
    s.on('error', reject);
    s.on('data', chunk => chunks.push(chunk));
    s.on('end', () => {
      try {
        const frame = Buffer.concat(chunks);
        assert.equal(little ? frame.readUInt32LE() : frame.readUInt32BE(), frame.length - 4);
        const reply = JSON.parse(frame.subarray(4).toString('utf8'));
        assert.equal(reply.id, requestId);
        resolve(reply);
      } catch (error) { reject(error); }
    });
  });
  const status = await rpc('status');
  assert.equal(status.ok, true);
  assert.equal(status.timer.status, 'active');
  assert.equal(Object.hasOwn(status.timer, 'taskTitle'), false);
  assert.equal((await rpc('start')).error, 'unavailable');
  // The real local MCP entry point, opted in, reads the same Chrome timer with no API running.
  const sdk = new URL('../../mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/', import.meta.url);
  const { Client } = await import(new URL('index.js', sdk).href);
  const { StdioClientTransport } = await import(new URL('stdio.js', sdk).href);
  const client = new Client({ name: 'chrome-native-status-fixture', version: '0.1.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../../mcp/dist/cli.cjs', import.meta.url)), '--local-timer-status'],
      env: { HOME: home, POMODOSO_AGENT_TOKEN: `pmd_${'0'.repeat(64)}`, POMODOSO_API_URL: 'http://127.0.0.1:1' }, stderr: 'pipe' }));
    const reply = await client.callTool({ name: 'timer_status', arguments: {} });
    assert.deepEqual(reply.structuredContent, status.timer);
  } finally { await client.close(); }
  console.log('Real Chrome → native host → Unix socket → stdio MCP timer_status passed; mutations rejected');
} finally {
  chrome?.close();
  await rm(home, { recursive: true, force: true });
}
