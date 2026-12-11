import type { TimerState } from '@pomodoso/types';

export interface ActiveTimerBeacon {
  startedAt: string;
  mode: TimerState['mode'];
  taskId: string | null;
  durationSeconds: number | null;
}

/** What other devices should show for this timer state: only a running timer
 *  is announced. A paused Pomodoro is retracted and re-announced on resume
 *  with its shifted start, so remote countdowns don't run during a pause. */
export function activeTimerBeacon(state: TimerState, now: number): ActiveTimerBeacon | null {
  if (state.status !== 'active') return null;
  const pomodoro = state.mode === 'pomodoro';
  return {
    startedAt: new Date(pomodoro && state.pomodoroStartedAt !== null ? state.pomodoroStartedAt : now).toISOString(),
    mode: state.mode,
    taskId: state.taskId,
    durationSeconds: pomodoro ? state.plannedDurationSeconds : null,
  };
}
