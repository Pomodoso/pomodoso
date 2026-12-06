import { lstat, mkdir, rmdir, unlink } from 'node:fs/promises';
import { createConnection, createServer, type Socket, type Server } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { LOCAL_TIMER_PROTOCOL, parseLocalTimerRequest, parseLocalTimerResponse, type LocalTimerRequest, type LocalTimerResponse } from '@pomodoso/types/local-timer-bridge';
import { encodeNativeTimerFrame, NativeTimerDecoder } from './native-timer-framing.ts';

export const NATIVE_TIMER_CHROME_ORIGIN = 'chrome-extension://kloaflkoffpkpldhaipegeabhhkijhbj/';
export const nativeTimerDirectory = () => join(homedir(), '.pomodoso-timer');

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => { server.removeListener('listening', onListening); reject(error); };
    const onListening = () => { server.removeListener('error', onError); resolve(); };
    server.once('error', onError);
    server.listen(path, onListening);
  });
}

/** A refusal is required before removing an abandoned socket. A live or
 * ambiguous endpoint must not be replaced. */
async function probeRefused(path: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection(path);
    const finish = (refused: boolean) => { socket.destroy(); resolve(refused); };
    socket.setTimeout(300, () => finish(false));
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
  });
}

async function listenWithStaleRecovery(server: Server, directory: string, path: string, uid: number) {
  try { await listen(server, path); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error; }
  // Serialize stale repairs across Chromium processes. Normal startup need
  // not take this lock: it can bind an empty path but never replaces one.
  const repair = join(directory, 'repair.lock');
  await mkdir(repair, { mode: 0o700 });
  try {
    const original = await lstat(path);
    if (!original.isSocket() || original.uid !== uid || !await probeRefused(path)) throw new Error('native timer socket is in use');
    const current = await lstat(path);
    if (!current.isSocket() || current.uid !== uid || current.dev !== original.dev || current.ino !== original.ino) {
      throw new Error('native timer socket changed during recovery');
    }
    await unlink(path);
    await listen(server, path);
  } finally {
    try { await rmdir(repair); }
    catch (error) { if (server.listening) server.close(); throw error; }
  }
}

interface HostOptions {
  directory: string;
  input: Readable;
  output: Writable;
  deadlineMs?: number;
}

/** A single local client and a single request at a time. Never reconnect or
 * retransmit. On loss of correlation, tear down the whole Chrome channel. */
export async function startNativeTimerHost({ directory, input, output, deadlineMs = 2000 }: HostOptions) {
  if ((process.platform !== 'darwin' && process.platform !== 'linux') || !isAbsolute(directory) || !process.getuid) {
    throw new Error('native timer host requires a private Unix directory');
  }
  await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) {
    throw new Error('native timer directory must be owned by this user with mode 0700');
  }
  const socketPath = join(directory, 'bridge.sock');
  // Darwin's sockaddr_un is smaller than Linux's. Don't let Node truncate.
  if (Buffer.byteLength(socketPath) > 103) throw new Error('native timer socket path is too long');

  const chromeDecoder = new NativeTimerDecoder();
  interface Client { socket: Socket; deadline: NodeJS.Timeout; request?: LocalTimerRequest; replying?: boolean }
  let connection: Client | undefined;
  let closed = false;
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });

  const server = createServer({ allowHalfOpen: true }, socket => {
    if (closed || connection) { socket.destroy(); return; }
    const decoder = new NativeTimerDecoder();
    const client: Client = { socket, deadline: setTimeout(() => abortClient(socket), deadlineMs) };
    connection = client;
    socket.on('error', () => abortClient(socket));
    socket.on('close', () => {
      if (connection !== client) return;
      clearTimeout(client.deadline);
      connection = undefined;
      if (client.request) close(); // the request might already have reached Chrome
    });
    socket.on('end', () => {
      try { decoder.end(); }
      catch { abortClient(socket); return; }
      if (!client.request && !client.replying) socket.destroy();
    });
    socket.on('data', chunk => {
      try {
        decoder.push(chunk, value => {
          const request = parseLocalTimerRequest(value);
          if (!request || client.request || client.replying) throw new Error('invalid native timer request');
          client.request = request;
          clearTimeout(client.deadline);
          client.deadline = setTimeout(() => abortClient(socket), deadlineMs);
          output.write(encodeNativeTimerFrame(request));
        });
      } catch { abortClient(socket); }
    });
  });

  function close() {
    if (closed) return;
    closed = true;
    input.pause();
    input.removeListener('data', onChromeData);
    if (connection) {
      clearTimeout(connection.deadline);
      connection.socket.destroy();
      connection = undefined;
    }
    server.close(() => finish());
  }

  function abortClient(socket: Socket) {
    const client = connection;
    if (!client || client.socket !== socket) return;
    if (!client.request) { socket.destroy(); return; }
    // Even when the local socket is still usable, report uncertainty rather
    // than trying again: Chrome might have executed the mutation already.
    replyAndClose({ version: LOCAL_TIMER_PROTOCOL, id: client.request.id, ok: false,
      error: client.request.op === 'status' ? 'unavailable' : 'outcome_unknown' });
  }

  function replyAndClose(response: LocalTimerResponse) {
    const client = connection;
    if (!client) { close(); return; }
    if (client.replying) { close(); return; }
    client.replying = true;
    clearTimeout(client.deadline);
    client.deadline = setTimeout(close, deadlineMs);
    client.socket.pause();
    client.socket.end(encodeNativeTimerFrame(response), close);
  }

  function onChromeData(chunk: Buffer) {
    try {
      chromeDecoder.push(chunk, value => {
        const response = parseLocalTimerResponse(value);
        const client = connection;
        if (!response || !client?.request || client.replying || response.id !== client.request.id) throw new Error('uncorrelated native timer response');
        clearTimeout(client.deadline);
        // This one-shot socket can no longer submit a request. Release the
        // slot when its response has been handed off to the kernel.
        client.replying = true;
        client.socket.pause();
        delete client.request;
        client.deadline = setTimeout(() => client.socket.destroy(), deadlineMs);
        client.socket.end(encodeNativeTimerFrame(response), () => {
          clearTimeout(client.deadline);
          if (connection === client) connection = undefined;
          client.socket.destroy();
        });
      });
    } catch { if (connection?.request) abortClient(connection.socket); else close(); }
  }

  await listenWithStaleRecovery(server, directory, socketPath, process.getuid());
  server.on('error', close);
  input.on('error', close);
  input.once('end', close);
  input.once('close', close);
  output.on('error', close);
  output.once('close', close);
  input.on('data', onChromeData);
  return { socketPath, close, done };
}
