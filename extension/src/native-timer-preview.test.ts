import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_TIMER_STATE } from '../../shared/types/src/types/index.ts';
import { nativeTimerControlResponse, registerNativeTimerPreview, nativeTimerPreviewResponse, type NativeTimerActions } from './native-timer-preview.ts';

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
  registerNativeTimerPreview(value => nativeTimerPreviewResponse(value, () => new Promise(resolve => { resolveRead = resolve; })), {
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

test('control applies only to the observed Pomodoro session, inside one queued operation', async () => {
  const session = '9cb3150b-9b78-43c0-9cb6-abe7908df195';
  let state = { ...IDLE_TIMER_STATE };
  const calls: string[] = [];
  let queued = 0;
  const actions: NativeTimerActions = {
    serialize: async op => { queued++; return op(); },
    read: async () => state,
    start: async () => { calls.push('start'); state = { ...state, status: 'active', sessionId: session, pomodoroStartedAt: 1, plannedDurationSeconds: 1500 }; return state; },
    pause: async () => { calls.push('pause'); state = { ...state, status: 'paused', pomoPausedAt: 2 }; return state; },
    resume: async () => { calls.push('resume'); state = { ...state, status: 'active', pomoPausedAt: null }; return state; },
    stop: async () => { calls.push('stop'); state = { ...IDLE_TIMER_STATE }; return state; },
    controlAllowed: async () => consent,
  };
  let consent = false;
  assert.deepEqual(await nativeTimerControlResponse({ ...request, op: 'start' }, actions), { version: 1, id, ok: false, error: 'unavailable' });
  assert.equal(((await nativeTimerControlResponse({ ...request, op: 'status' }, actions)) as { ok: boolean }).ok, true);
  consent = true;
  assert.deepEqual(await nativeTimerControlResponse({ ...request, op: 'start' }, actions, () => false), { version: 1, id, ok: false, error: 'unavailable' });
  assert.deepEqual(calls, []);
  queued = 0;
  const send = (payload: object) => nativeTimerControlResponse({ ...request, ...payload }, actions);
  assert.equal(((await send({ op: 'start' })) as { ok: boolean }).ok, true);
  assert.deepEqual(await send({ op: 'start' }), { version: 1, id, ok: false, error: 'state_changed' });
  assert.deepEqual(await send({ op: 'pause', session_id: id }), { version: 1, id, ok: false, error: 'state_changed' });
  assert.equal(((await send({ op: 'pause', session_id: session })) as { ok: boolean }).ok, true);
  assert.deepEqual(await send({ op: 'stop', session_id: session, expected_status: 'active' }), { version: 1, id, ok: false, error: 'state_changed' });
  assert.equal(((await send({ op: 'resume', session_id: session })) as { ok: boolean }).ok, true);
  state = { ...state, taskId: id };
  assert.deepEqual(await send({ op: 'stop', session_id: session, expected_status: 'active' }), { version: 1, id, ok: false, error: 'task_attached' });
  state = { ...state, taskId: null, pendingSegment: { taskId: id, durationSeconds: 60, startedAt: '2026-12-06T10:00:00.000Z' } };
  assert.deepEqual(await send({ op: 'stop', session_id: session, expected_status: 'active' }), { version: 1, id, ok: false, error: 'task_attached' });
  state = { ...state, pendingSegment: null };
  const stopped = await send({ op: 'stop', session_id: session, expected_status: 'active' });
  assert.equal((stopped as { ok: boolean }).ok, true);
  assert.deepEqual(calls, ['start', 'pause', 'resume', 'stop']);
  assert.equal(queued, 9);
  assert.equal(await send({ op: 'start', task_id: id }), null);
  // A failure after the change began may have half-applied it.
  assert.deepEqual(await nativeTimerControlResponse({ ...request, op: 'start' }, { ...actions, start: async () => { throw new Error('private'); } }),
    { version: 1, id, ok: false, error: 'outcome_unknown' });
  assert.deepEqual(await nativeTimerControlResponse({ ...request, op: 'start' }, { ...actions, read: async () => { throw new Error('private'); } }),
    { version: 1, id, ok: false, error: 'unavailable' });
});
