import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { chmod, lstat, mkdtemp, rm, symlink } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { encodeNativeTimerFrame, NativeTimerDecoder } from './native-timer-framing.ts';
import { startNativeTimerHost } from './native-timer-host.ts';

const skip = process.platform !== 'darwin' && process.platform !== 'linux';
const opts = { skip, timeout: 5000 };
const id = '1c2a0000-0000-4000-8000-000000000001';
const request = { version: 1, id, op: 'start' };
const response = { version: 1, id, ok: true, timer: { session_id: id, mode: 'pomodoro', status: 'active', started_at_ms: 42, planned_seconds: 1500, paused_at_ms: null } };

function readFrame(stream: Readable): Promise<unknown> {
  const decoder = new NativeTimerDecoder();
  return new Promise((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      try { decoder.push(chunk, value => { cleanup(); resolve(value); }); }
      catch (error) { cleanup(); reject(error); }
    };
    const onClose = () => { cleanup(); reject(new Error('stream closed without a reply')); };
    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('close', onClose);
    };
    stream.on('data', onData);
    stream.once('close', onClose);
  });
}

async function directory(t: TestContext) {
  const path = await mkdtemp('/tmp/pmd-host-');
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function hostFixture(t: TestContext, deadlineMs = 2000) {
  const input = new PassThrough();
  const output = new PassThrough();
  const host = await startNativeTimerHost({ directory: await directory(t), input, output, deadlineMs });
  t.after(async () => { host.close(); await host.done; });
  const connect = async (): Promise<Socket> => {
    const socket = createConnection(host.socketPath);
    t.after(() => socket.destroy());
    await once(socket, 'connect');
    return socket;
  };
  return { ...host, input, output, connect };
}

test('native host round-trips correlated frames over a Unix socket and cleans up on Chrome EOF', opts, async t => {
  const host = await hostFixture(t);
  assert.equal((await lstat(host.socketPath)).isSocket(), true);
  for (const op of ['start', 'status']) {
    const socket = await host.connect();
    const result = readFrame(socket);
    const outbound = readFrame(host.output);
    const closed = once(socket, 'close');
    socket.write(encodeNativeTimerFrame({ ...request, op }));
    assert.deepEqual(await outbound, { ...request, op });
    host.input.write(encodeNativeTimerFrame(response));
    assert.deepEqual(await result, response);
    await closed;
  }
  host.input.end();
  await host.done;
  await assert.rejects(lstat(host.socketPath), { code: 'ENOENT' });
});

test('a wrong id or extra payload closes the Chrome channel without forwarding private data', opts, async t => {
  for (const invalid of [{ ...response, id: '1c2a0000-0000-4000-8000-000000000002' }, { ...response, timer: { ...response.timer, task_title: 'never expose this' } }]) {
    const host = await hostFixture(t);
    const socket = await host.connect();
    const result = readFrame(socket);
    const outbound = readFrame(host.output);
    socket.write(encodeNativeTimerFrame(request));
    await outbound;
    host.input.write(encodeNativeTimerFrame(invalid));
    assert.deepEqual(await result, { version: 1, id, ok: false, error: 'outcome_unknown' });
    await host.done;
  }
});

test('a hanging mutation reports uncertainty once, excludes a concurrent peer and is not replayed', opts, async t => {
  const host = await hostFixture(t, 350);
  const socket = await host.connect();
  const result = readFrame(socket);
  const outbound = readFrame(host.output);
  socket.write(encodeNativeTimerFrame(request));
  assert.deepEqual(await outbound, request);
  const duplicate = await host.connect();
  duplicate.resume();
  await once(duplicate, 'close');
  const later: Buffer[] = [];
  host.output.on('data', (chunk: Buffer) => later.push(chunk));
  assert.deepEqual(await result, { version: 1, id, ok: false, error: 'outcome_unknown' });
  await host.done;
  assert.deepEqual(later, []);
});

test('a caller that goes away with a pending mutation does not cause a replay', opts, async t => {
  const host = await hostFixture(t, 100);
  const socket = await host.connect();
  const outbound = readFrame(host.output);
  socket.write(encodeNativeTimerFrame(request));
  assert.deepEqual(await outbound, request);
  socket.destroy();
  await host.done;
  await assert.rejects(lstat(host.socketPath), { code: 'ENOENT' });
});

test('a half-closed caller can receive its reply and Chrome gets a separate deadline', opts, async t => {
  const host = await hostFixture(t, 600);
  const socket = await host.connect();
  const result = readFrame(socket);
  const outbound = readFrame(host.output);
  await delay(375);
  socket.end(encodeNativeTimerFrame(request));
  assert.deepEqual(await outbound, request);
  await delay(375);
  host.input.write(encodeNativeTimerFrame(response));
  assert.deepEqual(await result, response);
});

test('host recovers a dead socket but never replaces a live socket or a plain file', opts, async t => {
  const dir = await directory(t);
  const path = join(dir, 'bridge.sock');
  const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(process.argv[1], () => console.log('ready'))`, path], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { child.kill('SIGKILL'); });
  await once(child.stdout, 'data');
  const start = () => startNativeTimerHost({ directory: dir, input: new PassThrough(), output: new PassThrough() });
  await assert.rejects(start(), /socket is in use/);
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
  assert.equal((await lstat(path)).isSocket(), true);
  const host = await start();
  try { assert.equal((await lstat(path)).isSocket(), true); }
  finally { host.close(); await host.done; }
  const { writeFile, readFile } = await import('node:fs/promises');
  await writeFile(path, 'keep');
  await assert.rejects(start(), /socket is in use/);
  assert.equal(await readFile(path, 'utf8'), 'keep');
});

test('the bundled entry rejects the wrong Chrome origin before opening any socket', opts, async t => {
  const home = await directory(t);
  const entry = fileURLToPath(new URL('../dist/native-timer-host.cjs', import.meta.url));
  const result = spawnSync(process.execPath, [entry, 'chrome-extension://not-pomodoso/'], {
    env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 3000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  await assert.rejects(lstat(join(home, '.pomodoso-timer')), { code: 'ENOENT' });
});

test('host refuses a shared or symlinked socket directory', opts, async t => {
  const path = await directory(t);
  const input = new PassThrough();
  const output = new PassThrough();
  const alias = join(path, 'link');
  await symlink(path, alias, 'dir');
  await assert.rejects(startNativeTimerHost({ directory: alias, input, output }), /mode 0700/);
  await chmod(path, 0o755);
  await assert.rejects(startNativeTimerHost({ directory: path, input, output }), /mode 0700/);
});
