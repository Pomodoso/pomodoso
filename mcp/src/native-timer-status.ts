import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { LOCAL_TIMER_PROTOCOL, parseLocalTimerResponse, type LocalTimerSnapshot } from '@pomodoso/types/local-timer-bridge';
import { nativeTimerDirectory } from './native-timer-host.ts';
import { encodeNativeTimerFrame, NativeTimerDecoder } from './native-timer-framing.ts';

async function readNativeTimer(): Promise<LocalTimerSnapshot> {
  if ((process.platform !== 'darwin' && process.platform !== 'linux') || !process.getuid) throw new Error('unsupported platform');
  const directory = nativeTimerDirectory();
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) throw new Error('private directory required');
  const path = join(directory, 'bridge.sock');
  if (Buffer.byteLength(path) > 103) throw new Error('socket path too long');
  const sock = await lstat(path);
  if (!sock.isSocket() || sock.uid !== process.getuid()) throw new Error('native socket required');
  return new Promise((resolve, reject) => {
    const requestId = randomUUID();
    const decoder = new NativeTimerDecoder();
    let timer: LocalTimerSnapshot | undefined;
    const socket = createConnection(path, () => socket.end(encodeNativeTimerFrame({ version: LOCAL_TIMER_PROTOCOL, id: requestId, op: 'status' })));
    const deadline = setTimeout(() => socket.destroy(new Error('native timer deadline')), 4500);
    socket.on('error', reject);
    socket.once('close', () => { clearTimeout(deadline); reject(new Error('native timer disconnected')); });
    socket.on('data', chunk => {
      try {
        decoder.push(chunk, value => {
          const parsed = parseLocalTimerResponse(value);
          if (timer || !parsed || parsed.id !== requestId || !parsed.ok) throw new Error('invalid native timer response');
          timer = parsed.timer;
        });
      } catch (error) { socket.destroy(error as Error); }
    });
    socket.once('end', () => {
      try {
        decoder.end();
        if (!timer) throw new Error('native timer disconnected');
        resolve(timer);
      } catch (error) { reject(error); }
    });
  });
}

/** Registered by the explicitly opted-in local stdio entry, never by HTTP. */
export function registerLocalTimerStatus(server: McpServer): void {
  server.registerTool('timer_status', {
    description: 'Read the real timer on this computer’s Chrome extension (local preview only). Does not control it or read task details. Not the cloud work-span API; unmetered.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => {
    try {
      const timer = await readNativeTimer();
      return { content: [{ type: 'text', text: JSON.stringify(timer) }], structuredContent: { ...timer } };
    } catch {
      return { isError: true, content: [{ type: 'text', text: 'Local timer status is unavailable. Check Chrome, the installed timer host, and the preview permission.' }] };
    }
  });
}
