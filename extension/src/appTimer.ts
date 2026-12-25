// The clock on apps' `timer: true` fields, as any context asks for it. Like the
// habit clock (habitTimer.ts), the running state lives in chrome.storage.local
// and only the background changes it, one operation at a time
// (appTimerBackground.ts). Kept apart from it so this file doesn't pull the
// app engine into the popup bundle.

import { APP_TIMER_KEY, type AppTimerState } from '@pomodoso/types/plugins/timer-state';

export const APP_TIMER_MESSAGE = 'appTimer.op';

export type AppTimerOp =
  | { op: 'start'; recordId: string; field: string }
  | { op: 'stop' }
  /** Forgets the clock without saving: a restore replaced the records it would
   *  add to. With a pluginId, only if it's running on that app's record. */
  | { op: 'drop'; pluginId?: string };

export async function readAppTimer(): Promise<AppTimerState | null> {
  const r = await chrome.storage.local.get(APP_TIMER_KEY);
  return (r[APP_TIMER_KEY] as AppTimerState | undefined) ?? null;
}

async function run(op: AppTimerOp): Promise<void> {
  const res = (await chrome.runtime.sendMessage({ type: APP_TIMER_MESSAGE, op })) as { ok: boolean; error?: string } | undefined;
  if (res && !res.ok) throw new Error(res.error);
}

export const startAppTimer = (recordId: string, field: string) => run({ op: 'start', recordId, field });
export const stopAppTimer = () => run({ op: 'stop' });
export const dropAppTimer = (pluginId?: string) => run(pluginId ? { op: 'drop', pluginId } : { op: 'drop' });
