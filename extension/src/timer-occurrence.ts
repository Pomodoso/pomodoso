import type { TimerState } from '@pomodoso/types';

// Popup-only companion to chrome.storage.local.timerState. Never in Dexie,
// the timer protocol, the active-timer beacon or a backup. A task may be
// reattached to the same Pomodoro, so session + task alone isn't sufficient.
export type TimerOccurrence = {
  sessionId: string;
  taskId: string;
  startedAt: number;
  occurrence: string;
};

export function bindOccurrence(state: TimerState, taskId: string | null, occurrence?: string): TimerOccurrence | null {
  if (!occurrence || !taskId || state.taskId !== taskId || state.status !== 'active'
    || !state.sessionId || state.taskSegmentStartedAt == null) return null;
  return { sessionId: state.sessionId, taskId, startedAt: state.taskSegmentStartedAt, occurrence };
}

export function segmentOccurrence(state: TimerState, binding?: TimerOccurrence | null): string | undefined {
  if (!binding || state.sessionId !== binding.sessionId || state.taskId !== binding.taskId
    || state.taskSegmentStartedAt !== binding.startedAt) return undefined;
  return binding.occurrence;
}
