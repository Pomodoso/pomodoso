import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  LOCAL_TIMER_PROTOCOL, parseLocalTimerResponse, type LocalTimerError, type LocalTimerRequest, type LocalTimerSnapshot,
} from '@pomodoso/types/local-timer-bridge';
import { nativeTimerDirectory } from './native-timer-host.ts';
import { encodeNativeTimerFrame, NativeTimerDecoder } from './native-timer-framing.ts';

type Operation = LocalTimerRequest extends infer R ? R extends { id: string; version: 1 } ? Omit<R, 'id' | 'version'> : never : never;
type Outcome = { ok: true; timer: LocalTimerSnapshot } | { ok: false; error: LocalTimerError };

async function socketPath(): Promise<string> {
  if ((process.platform !== 'darwin' && process.platform !== 'linux') || !process.getuid) throw new Error('unsupported platform');
  const directory = nativeTimerDirectory();
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) throw new Error('private directory required');
  const path = join(directory, 'bridge.sock');
  if (Buffer.byteLength(path) > 103) throw new Error('socket path too long');
  const sock = await lstat(path);
  if (!sock.isSocket() || sock.uid !== process.getuid()) throw new Error('native socket required');
  return path;
}

/** One request per connection, never retried. Once a frame has been handed
 * to the socket, a missing or invalid reply is `outcome_unknown`. */
async function sendNativeTimer(operation: Operation): Promise<Outcome> {
  let path: string;
  try { path = await socketPath(); } catch { return { ok: false, error: 'unavailable' }; }
  return new Promise(resolve => {
    const requestId = randomUUID();
    const decoder = new NativeTimerDecoder();
    let sent = false;
    let outcome: Outcome | undefined;
    const settle = (value: Outcome) => { if (!outcome) { outcome = value; resolve(value); } };
    const lost = () => settle({ ok: false, error: sent ? 'outcome_unknown' : 'unavailable' });
    const socket = createConnection(path, () => {
      sent = true;
      socket.end(encodeNativeTimerFrame({ version: LOCAL_TIMER_PROTOCOL, id: requestId, ...operation }));
    });
    const deadline = setTimeout(() => socket.destroy(), 4500);
    socket.on('error', lost);
    socket.once('close', () => { clearTimeout(deadline); lost(); });
    socket.on('data', chunk => {
      try {
        decoder.push(chunk, value => {
          const parsed = parseLocalTimerResponse(value);
          if (outcome || !parsed || parsed.id !== requestId) throw new Error('invalid native timer response');
          settle(parsed.ok ? { ok: true, timer: parsed.timer } : { ok: false, error: parsed.error });
        });
      } catch { lost(); socket.destroy(); }
    });
    socket.once('end', () => {
      try { decoder.end(); } catch { lost(); }
    });
  });
}

const explain: Record<LocalTimerError, string> = {
  state_changed: 'The timer changed since your last read (a person, an alarm or another client). Call timer_status and decide again.',
  task_attached: 'A task is attached to this Pomodoro. Cancelling would discard its focus time, so ask the person to stop it in Chrome.',
  unavailable: 'The local timer is unavailable, or changes are not allowed. Nothing was changed. Check Chrome, the installed timer host, and the local timer settings in Settings → Agents.',
  outcome_unknown: 'The connection was lost after the request was sent; it may or may not have been applied. Call timer_status before trying again. Do not repeat it blindly.',
};

function result(outcome: Outcome) {
  if (outcome.ok) return { content: [{ type: 'text' as const, text: JSON.stringify(outcome.timer) }], structuredContent: { ...outcome.timer } };
  return { isError: true, content: [{ type: 'text' as const, text: explain[outcome.error] }] };
}

/** Registered by the explicitly opted-in local stdio entry, never by HTTP. */
export function registerLocalTimerStatus(server: McpServer): void {
  server.registerTool('timer_status', {
    description: 'Read the real timer on this computer’s Chrome extension (local only). Does not read task details. Not the cloud work-span API; unmetered.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => result(await sendNativeTimer({ op: 'status' })));
}

const sessionId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  // The bridge rejects the nil UUID; refuse it here so it is never sent.
  .refine(id => id !== '00000000-0000-0000-0000-000000000000')
  .describe('session_id from the most recent timer_status or control result');
const local = { openWorldHint: false } as const;

/** The person's real Chrome timer, on explicit `--local-timer-control`. Every
 * change requires the session and status you observed; nothing is replayed. */
export function registerLocalTimerControl(server: McpServer): void {
  server.registerTool('start_pomodoro', {
    description: 'Start a Pomodoro on this computer’s Chrome timer with the person’s configured focus length, only when the timer is idle. No task is attached. This is the person’s timer, not start_work; do not also log the same time. Only when the person asks. Cloud views (get_today live timer, other devices) may not show agent-started timers.',
    annotations: { ...local, readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async () => result(await sendNativeTimer({ op: 'start' })));
  server.registerTool('pause_pomodoro', {
    description: 'Pause the running Pomodoro you observed in timer_status.',
    inputSchema: { session_id: sessionId },
    annotations: { ...local, readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async ({ session_id }) => result(await sendNativeTimer({ op: 'pause', session_id })));
  server.registerTool('resume_pomodoro', {
    description: 'Resume the paused Pomodoro you observed in timer_status.',
    inputSchema: { session_id: sessionId },
    annotations: { ...local, readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async ({ session_id }) => result(await sendNativeTimer({ op: 'resume', session_id })));
  server.registerTool('stop_pomodoro', {
    description: 'Cancel the Pomodoro you observed, like the popup’s Cancel: no focus time is logged. Refused when a task is attached. Pass the status you observed (active or paused).',
    inputSchema: { session_id: sessionId, expected_status: z.enum(['active', 'paused']) },
    annotations: { ...local, readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  }, async ({ session_id, expected_status }) => result(await sendNativeTimer({ op: 'stop', session_id, expected_status })));
}
