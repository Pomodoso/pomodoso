import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_TIMER_STATE, type TimerState } from '../../shared/types/src/types/index.ts';
import { activeTimerBeacon } from './active-timer-beacon.ts';

const task = 'a0bc17bd-0dcf-4d86-b1ea-0a0a9c302ce1';

test('only a running timer is announced, with the Pomodoro start and planned length', () => {
  const pomodoro: TimerState = { ...IDLE_TIMER_STATE, status: 'active', mode: 'pomodoro', pomodoroStartedAt: 1_000, plannedDurationSeconds: 1500, taskId: task };
  assert.deepEqual(activeTimerBeacon(pomodoro, 9_000), { startedAt: new Date(1_000).toISOString(), mode: 'pomodoro', taskId: task, durationSeconds: 1500 });
  // A resumed Pomodoro carries its shifted start, so remote time-left is right.
  assert.equal(activeTimerBeacon({ ...pomodoro, pomodoroStartedAt: 5_000 }, 9_000)?.startedAt, new Date(5_000).toISOString());
  for (const status of ['idle', 'paused', 'break', 'pomo-done', 'break-done'] as const) {
    assert.equal(activeTimerBeacon({ ...pomodoro, status }, 9_000), null, status);
  }
});

test('a stopwatch counts up from now and has no planned length', () => {
  const stopwatch: TimerState = { ...IDLE_TIMER_STATE, status: 'active', mode: 'stopwatch', taskId: task };
  assert.deepEqual(activeTimerBeacon(stopwatch, 9_000), { startedAt: new Date(9_000).toISOString(), mode: 'stopwatch', taskId: task, durationSeconds: null });
});
