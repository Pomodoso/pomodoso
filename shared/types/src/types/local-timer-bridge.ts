import type { TimerState, UUID } from './index.ts';

export const LOCAL_TIMER_PROTOCOL = 1;
export const LOCAL_TIMER_FRAME_BYTES = 16 * 1024;

export type LocalTimerRequest =
  | { version: 1; id: UUID; op: 'status' | 'start' }
  | { version: 1; id: UUID; op: 'pause' | 'resume'; session_id: UUID }
  | { version: 1; id: UUID; op: 'stop'; session_id: UUID; expected_status: 'active' | 'paused' };

export interface LocalTimerSnapshot {
  session_id: UUID | null;
  mode: TimerState['mode'];
  status: TimerState['status'];
  started_at_ms: number | null;
  planned_seconds: number | null;
  paused_at_ms: number | null;
}

// Use the canonical lowercase form emitted by crypto.randomUUID().
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isId = (id: unknown): id is UUID => typeof id === 'string' && uuid.test(id)
  && id !== '00000000-0000-0000-0000-000000000000';

/** No generic timer payloads, commands, task IDs, access tokens or path inputs. */
export function parseLocalTimerRequest(value: unknown): LocalTimerRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  const { version, id, op, session_id, expected_status } = request;
  if (version !== LOCAL_TIMER_PROTOCOL || !isId(id)) return null;
  const exact = (...extras: string[]) => Object.keys(request).length === 3 + extras.length
    && ['version', 'id', 'op', ...extras].every(key => Object.hasOwn(request, key));
  if ((op === 'status' || op === 'start') && exact()) return { version, id, op };
  if ((op === 'pause' || op === 'resume') && exact('session_id') && isId(session_id)) {
    return { version, id, op, session_id };
  }
  if (op === 'stop' && exact('session_id', 'expected_status') && isId(session_id)
    && (expected_status === 'active' || expected_status === 'paused')) {
    return { version, id, op, session_id, expected_status };
  }
  return null;
}

/** Explicit projection for an opt-in peer. In particular no task, ticket, user or device metadata. */
export function localTimerSnapshot(state: TimerState): LocalTimerSnapshot {
  return {
    session_id: state.sessionId, mode: state.mode, status: state.status,
    started_at_ms: state.status === 'break' ? state.breakStartedAt : state.pomodoroStartedAt,
    planned_seconds: state.status === 'break' ? state.breakDurationSeconds : state.plannedDurationSeconds,
    paused_at_ms: state.pomoPausedAt,
  };
}

/** Check under the same extension serialization boundary as a mutation. */
export function localTimerCanApply(request: LocalTimerRequest, state: TimerState): boolean {
  if (request.op === 'status') return true;
  if (request.op === 'start') return state.status === 'idle';
  // Only the Pomodoro controls are wired. Never interrupt a stopwatch,
  // meeting, break, or a replacement session using a previous read.
  if (!('session_id' in request) || state.mode !== 'pomodoro' || state.sessionId !== request.session_id) return false;
  return request.op === 'pause' ? state.status === 'active'
    : request.op === 'resume' ? state.status === 'paused'
    : request.op === 'stop' && state.status === request.expected_status;
}
