import assert from 'node:assert/strict';
import { endianness } from 'node:os';
import { test } from 'node:test';
import { LOCAL_TIMER_FRAME_BYTES, localTimerCanApply, localTimerSnapshot, parseLocalTimerRequest } from '@pomodoso/types/local-timer-bridge';
import { IDLE_TIMER_STATE, type TimerState } from '../../shared/types/src/types/index.ts';
import { encodeNativeTimerFrame, NativeTimerDecoder } from './native-timer-framing.ts';

const id = 'a0bc17bd-0dcf-4d86-b1ea-0a0a9c302ce1';
const session = '9cb3150b-9b78-43c0-9cb6-abe7908df195';
const status = { version: 1, id, op: 'status' };
const header = (bytes: number) => {
  const b = Buffer.alloc(4);
  if (endianness() === 'LE') b.writeUInt32LE(bytes); else b.writeUInt32BE(bytes);
  return b;
};

test('native timer framing decodes split and coalesced UTF-8 messages', () => {
  const first = encodeNativeTimerFrame(status);
  const second = encodeNativeTimerFrame({ diagnostic: '⌛' });
  const messages: unknown[] = [];
  const decoder = new NativeTimerDecoder();
  for (const byte of first.subarray(0, 3)) decoder.push(Buffer.from([byte]), value => messages.push(value));
  const split = second.indexOf(Buffer.from('⌛')) + 1;
  decoder.push(Buffer.concat([first.subarray(3), second.subarray(0, split)]), value => messages.push(value));
  decoder.push(second.subarray(split), value => messages.push(value));
  decoder.end();
  assert.deepEqual(messages, [status, { diagnostic: '⌛' }]);
});

test('a zero, oversized, truncated or malformed frame closes the stream', () => {
  const unexpected = () => assert.fail('invalid frame was delivered');
  for (const invalid of [header(0), header(LOCAL_TIMER_FRAME_BYTES + 1), Buffer.concat([header(1), Buffer.from([255])]), Buffer.concat([header(1), Buffer.from('{')]), Buffer.concat([header(5), Buffer.from('\uFEFF{}')])]) {
    const decoder = new NativeTimerDecoder();
    assert.throws(() => decoder.push(invalid, unexpected), /invalid native timer frame/);
    assert.throws(() => decoder.push(encodeNativeTimerFrame(status), unexpected), /stream is closed/);
  }
  const decoder = new NativeTimerDecoder();
  decoder.push(encodeNativeTimerFrame(status).subarray(0, -1), unexpected);
  assert.throws(() => decoder.end(), /incomplete native timer frame/);
  assert.throws(() => encodeNativeTimerFrame('a'.repeat(LOCAL_TIMER_FRAME_BYTES - 1)), /invalid native timer frame/);
  assert.throws(() => encodeNativeTimerFrame(1n), error => error instanceof Error && error.message === 'invalid native timer frame' && error.cause instanceof TypeError);
});

test('native timer framing accepts exactly 16 KiB', () => {
  const payload = 'a'.repeat(LOCAL_TIMER_FRAME_BYTES - 2);
  const frame = encodeNativeTimerFrame(payload);
  assert.equal(frame.length, 4 + LOCAL_TIMER_FRAME_BYTES);
  const messages: unknown[] = [];
  const decoder = new NativeTimerDecoder();
  decoder.push(frame, value => messages.push(value));
  decoder.end();
  assert.deepEqual(messages, [payload]);
});

test('handler errors are preserved and recursive delivery is rejected', () => {
  const decoder = new NativeTimerDecoder();
  const frame = encodeNativeTimerFrame(status);
  const failure = new Error('handler failure');
  assert.throws(() => decoder.push(frame, () => {
    assert.throws(() => decoder.push(frame, () => assert.fail()), /delivering a message/);
    assert.throws(() => decoder.end(), /delivering a message/);
    throw failure;
  }), error => error === failure);
  assert.throws(() => decoder.push(frame, () => assert.fail()), /stream is closed/);
});

test('control allows only the intended Pomodoro state and never projects task metadata', () => {
  const state: TimerState = { ...IDLE_TIMER_STATE, status: 'active', sessionId: session, taskTitle: 'Private task', taskId: id };
  const request = parseLocalTimerRequest({ ...status, op: 'stop', session_id: session, expected_status: 'active' });
  assert.ok(request);
  assert.equal(localTimerCanApply(request, state), true);
  assert.equal(parseLocalTimerRequest({ ...request, session_id: session.toUpperCase() }), null);
  for (const observed of [{ ...state, sessionId: id }, { ...state, mode: 'stopwatch' }, { ...state, status: 'paused' }, { ...state, status: 'break' }] as const) {
    assert.equal(localTimerCanApply(request, observed), false);
  }
  assert.equal(localTimerCanApply({ version: 1, id, op: 'start' }, state), false);
  assert.equal(localTimerCanApply({ version: 1, id, op: 'start' }, IDLE_TIMER_STATE), true);
  assert.deepEqual(localTimerSnapshot(state), { session_id: session, status: 'active', mode: 'pomodoro', started_at_ms: null, planned_seconds: null, paused_at_ms: null });
  for (const invalid of [{ ...status, op: 'eval' }, { ...status, op: 'start', task_id: id }, { ...status, version: 2 }, { ...status, op: 'stop', session_id: session }, Object.assign(Object.create(status), { a: 1, b: 2, c: 3 })]) {
    assert.equal(parseLocalTimerRequest(invalid), null);
  }
});
