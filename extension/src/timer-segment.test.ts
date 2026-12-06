import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_TIMER_STATE, type TimerState } from '../../shared/types/src/types/index.ts';
import { completedTimerSegmentEnd, timerSegmentId } from './timer-segment.ts';

test('timer segment IDs retry deterministically without conflating different intervals or sessions', async () => {
  const id = await timerSegmentId('task', 'session', 123);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(await timerSegmentId('task', 'session', 123), id);
  assert.notEqual(await timerSegmentId('task', 'session', 124), id);
  assert.notEqual(await timerSegmentId('task', 'other', 123), id);
  assert.notEqual(await timerSegmentId('other', 'session', 123), id);
});

test('completion caps focus at the scheduled end or the pause timestamp', () => {
  const active: TimerState = { ...IDLE_TIMER_STATE, status: 'active', pomodoroStartedAt: 1000, plannedDurationSeconds: 30 };
  assert.equal(completedTimerSegmentEnd(active, 5000), 5000);
  assert.equal(completedTimerSegmentEnd(active, 100000), 31000);
  assert.equal(completedTimerSegmentEnd({ ...active, status: 'paused', pomoPausedAt: 29000 }, 100000), 29000);
  assert.equal(completedTimerSegmentEnd({ ...active, status: 'paused', pomoPausedAt: 40000 }, 100000), 31000);
});
