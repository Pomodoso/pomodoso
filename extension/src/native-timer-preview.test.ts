import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_TIMER_STATE } from '../../shared/types/src/types/index.ts';
import { registerNativeTimerPreview, nativeTimerPreviewResponse } from './native-timer-preview.ts';

const id = 'a0bc17bd-0dcf-4d86-b1ea-0a0a9c302ce1';
const request = { version: 1, id };

test('native preview gives a timer-only status and never returns task details', async () => {
  const response = await nativeTimerPreviewResponse({ ...request, op: 'status' }, async () => ({ ...IDLE_TIMER_STATE,
    taskTitle: 'Private task', taskId: id }));
  assert.deepEqual(response, { version: 1, id, ok: true, timer: { session_id: null, status: 'idle', mode: 'pomodoro',
    started_at_ms: null, planned_seconds: null, paused_at_ms: null } });
});

test('native preview denies mutations without loading state and rejects open-ended payloads', async () => {
  const read = async () => { assert.fail('must not read or change the timer'); };
  for (const payload of [{ op: 'start' }, { op: 'pause', session_id: id }, { op: 'resume', session_id: id },
    { op: 'stop', session_id: id, expected_status: 'active' }]) {
    assert.deepEqual(await nativeTimerPreviewResponse({ ...request, ...payload }, read),
      { version: 1, id, ok: false, error: 'unavailable' });
  }
  assert.equal(await nativeTimerPreviewResponse({ ...request, op: 'status', task_id: id }, read), null);
  assert.deepEqual(await nativeTimerPreviewResponse({ ...request, op: 'status' }, async () => { throw new Error('private storage error'); }),
    { version: 1, id, ok: false, error: 'unavailable' });
});

test('preview ports require permission, drop concurrent requests and never publish a revoked read', async t => {
  const listener = <T>(initial: (value: T) => void = () => {}) => {
    let handle = initial;
    return { addListener: (fn: (value: T) => void) => { handle = fn; }, emit: (value: T) => handle(value) };
  };
  const added = listener<chrome.permissions.Permissions>();
  const removed = listener<chrome.permissions.Permissions>();
  const permission: chrome.permissions.Permissions = { permissions: ['nativeMessaging'] };
  let allowed = false;
  const ports: ReturnType<typeof port>[] = [];
  function port() {
    const replies: unknown[] = [];
    let disconnects = 0;
    return { replies, get disconnects() { return disconnects; }, disconnect: () => { disconnects++; },
      postMessage: (msg: unknown) => replies.push(msg), onMessage: listener<unknown>(), onDisconnect: listener<void>() };
  }
  let resolveRead!: (state: typeof IDLE_TIMER_STATE) => void;
  registerNativeTimerPreview(() => new Promise(resolve => { resolveRead = resolve; }), {
    runtime: { connectNative: () => { const p = port(); ports.push(p); return p; } },
    permissions: { contains: async () => allowed, onAdded: added, onRemoved: removed },
  });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const grant = async () => { allowed = true; added.emit(permission); await flush(); };
  const revoke = () => { allowed = false; removed.emit(permission); };
  t.after(revoke);
  await flush();
  assert.equal(ports.length, 0);
  await grant();
  assert.equal(ports.length, 1);
  const first = ports[0]!;
  const read = { ...request, op: 'status' };
  first.onMessage.emit(read);
  await flush();
  revoke();
  resolveRead({ ...IDLE_TIMER_STATE });
  await flush();
  assert.equal(first.disconnects, 1);
  assert.deepEqual(first.replies, []);
  await grant();
  const second = ports[1]!;
  second.onMessage.emit(read);
  await flush();
  second.onMessage.emit(read);
  resolveRead({ ...IDLE_TIMER_STATE });
  await flush();
  assert.equal(second.disconnects, 1);
  assert.deepEqual(second.replies, []);
});
