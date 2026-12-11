import type { TimerState } from '@pomodoso/types';

/** A late alarm or a pause is not extra focus. */
export function completedTimerSegmentEnd(state: TimerState, now: number): number {
  const pausedEnd = state.status === 'paused' && state.pomoPausedAt !== null ? Math.min(now, state.pomoPausedAt) : now;
  if (state.mode !== 'pomodoro' || state.pomodoroStartedAt === null || state.plannedDurationSeconds === null) return pausedEnd;
  return Math.min(pausedEnd, state.pomodoroStartedAt + state.plannedDurationSeconds * 1000);
}

/** Stable across a worker restart between committing a time entry in Dexie
 * and storing the next timer state. Do not include elapsed time: a retry can
 * observe a later wall clock for the same segment. */
export async function timerSegmentId(taskId: string, sessionId: string | null, startedAtMs: number): Promise<string> {
  const key = new TextEncoder().encode(JSON.stringify(['pomodoso-extension-timer-segment', taskId, sessionId, startedAtMs]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', key));
  bytes[6] = (bytes[6]! & 0x0f) | 0x80; // UUIDv8 (application-defined)
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const h = Array.from(bytes.subarray(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
