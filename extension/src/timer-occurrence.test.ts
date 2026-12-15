import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_TIMER_STATE, type TimerState } from '../../shared/types/src/types/index.ts';
import { bindOccurrence, segmentOccurrence } from './timer-occurrence.ts';

for (const mode of ['pomodoro', 'stopwatch'] as const) {
  test(`${mode}: popup reload retains only an exact task + session + segment match`, () => {
    const state: TimerState = { ...IDLE_TIMER_STATE, mode, status: 'active', sessionId: 's', taskId: 'a', taskSegmentStartedAt: 12 };
    const binding = JSON.parse(JSON.stringify(bindOccurrence(state, 'a', '2026-01-05')));
    assert.equal(segmentOccurrence(state, binding), '2026-01-05');
    assert.equal(segmentOccurrence(state, null), undefined);
    assert.equal(segmentOccurrence({ ...state, sessionId: 'new' }, binding), undefined);
    assert.equal(segmentOccurrence({ ...state, taskId: 'other' }, binding), undefined);
    assert.equal(segmentOccurrence({ ...state, taskSegmentStartedAt: 13 }, binding), undefined);
    assert.equal(bindOccurrence(state, 'other', '2026-01-05'), null);
    assert.equal(bindOccurrence(state, 'a'), null);
  });
}
