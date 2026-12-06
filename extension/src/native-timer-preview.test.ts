import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_TIMER_STATE } from '../../shared/types/src/types/index.ts';
import { nativeTimerPreviewResponse } from './native-timer-preview.ts';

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
