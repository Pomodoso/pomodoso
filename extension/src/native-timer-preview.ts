import {
  LOCAL_TIMER_HOST_NAME, LOCAL_TIMER_PROTOCOL, localTimerSnapshot, parseLocalTimerRequest, type LocalTimerResponse,
} from '@pomodoso/types/local-timer-bridge';
import type { TimerState } from '@pomodoso/types';

const permission: chrome.permissions.Permissions = { permissions: ['nativeMessaging'] };
const relevant = (value: chrome.permissions.Permissions) => value.permissions?.includes('nativeMessaging');

/** Read-only until all timer bookkeeping runs in the background. */
export async function nativeTimerPreviewResponse(value: unknown, read: () => Promise<TimerState>): Promise<LocalTimerResponse | null> {
  const request = parseLocalTimerRequest(value);
  if (!request) return null;
  if (request.op !== 'status') return { version: LOCAL_TIMER_PROTOCOL, id: request.id, ok: false, error: 'unavailable' };
  try { return { version: LOCAL_TIMER_PROTOCOL, id: request.id, ok: true, timer: localTimerSnapshot(await read()) }; }
  catch { return { version: LOCAL_TIMER_PROTOCOL, id: request.id, ok: false, error: 'unavailable' }; }
}

interface NativeTimerPort {
  disconnect(): void;
  postMessage(message: LocalTimerResponse): void;
  onDisconnect: { addListener(listener: () => void): void };
  onMessage: { addListener(listener: (message: unknown) => void): void };
}
interface NativeTimerChrome {
  runtime: { connectNative(name: string): NativeTimerPort; readonly lastError?: unknown };
  permissions: {
    contains(value: chrome.permissions.Permissions): Promise<boolean>;
    onAdded: { addListener(listener: (value: chrome.permissions.Permissions) => void): void };
    onRemoved: { addListener(listener: (value: chrome.permissions.Permissions) => void): void };
  };
}

/** No browser message or web origin can open this port. Permission is the
 * local opt-in and is never placed in Dexie, Chrome storage, sync, or backups. */
export function registerNativeTimerPreview(read: () => Promise<TimerState>, browser: NativeTimerChrome = chrome): void {
  let port: NativeTimerPort | undefined;
  let generation = 0;
  let retries = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stable: ReturnType<typeof setTimeout> | undefined;

  function schedule(expected: number) {
    if (expected !== generation || retries >= 3) return;
    retry = setTimeout(() => { void open(expected); }, 1000 * (2 ** retries++));
  }

  async function open(expected: number) {
    try {
      if (!await browser.permissions.contains(permission) || expected !== generation || port) return;
      const current = browser.runtime.connectNative(LOCAL_TIMER_HOST_NAME);
      port = current;
      stable = setTimeout(() => { if (port === current) retries = 0; }, 10000);
      let pending = false;
      const disconnected = () => {
        if (port !== current) return;
        port = undefined;
        clearTimeout(stable);
        schedule(expected);
      };
      const stopPort = () => { disconnected(); current.disconnect(); };
      current.onDisconnect.addListener(() => {
        void browser.runtime.lastError; // Do not leak host or OS details.
        disconnected();
      });
      current.onMessage.addListener((value: unknown) => {
        if (port !== current || generation !== expected) return;
        // A conforming host has one request in flight. Don't grow the queue
        // when an invalid peer sends another frame before a reply.
        if (pending) { stopPort(); return; }
        pending = true;
        void (async () => {
          if (!await browser.permissions.contains(permission) || port !== current || generation !== expected) return;
          const response = await nativeTimerPreviewResponse(value, read);
          if (!await browser.permissions.contains(permission) || port !== current || generation !== expected) return;
          if (!response) { stopPort(); return; }
          current.postMessage(response);
          retries = 0;
        })().catch(() => { if (port === current) stopPort(); }).finally(() => { pending = false; });
      });
    } catch { schedule(expected); }
  }

  function reset() {
    generation++;
    retries = 0;
    clearTimeout(retry);
    clearTimeout(stable);
    const current = port;
    port = undefined;
    current?.disconnect();
  }
  browser.permissions.onAdded.addListener(value => { if (relevant(value)) { reset(); void open(generation); } });
  browser.permissions.onRemoved.addListener(value => { if (relevant(value)) reset(); });
  void open(generation);
}
