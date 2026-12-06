import assert from 'node:assert/strict';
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

test('disconnect after dispatch tears down the channel rather than replaying a mutation', opts, async t => {
  const host = await hostFixture(t);
  const socket = await host.connect();
  const outbound = readFrame(host.output);
  socket.write(encodeNativeTimerFrame(request));
  assert.deepEqual(await outbound, request);
  socket.destroy();
  await host.done;
  await assert.rejects(lstat(host.socketPath), { code: 'ENOENT' });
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
