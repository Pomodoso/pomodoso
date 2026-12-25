// Background side of the app clock (appTimer.ts): the one place it changes.

import { APP_TIMER_KEY, appTimerData } from '@pomodoso/types/plugins';

import { readAppTimer, type AppTimerOp } from './appTimer';
import { db } from './db';
import { updateRecord } from './plugins';

let chain: Promise<unknown> = Promise.resolve();

/** Saves what ran and clears the clock. A failed save keeps it, to stop again. */
async function stopNow(): Promise<void> {
  const state = await readAppTimer();
  if (!state) return;
  const [timeZone, weekStart] = await db.settings.bulkGet(['timezone', 'week_start']);
  const env = {
    timezone: (timeZone?.value as string | undefined) ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    weekStart: (weekStart?.value as number | undefined) ?? 0,
  };
  // Read and written in one transaction, so the time goes on top of the
  // current value. A deleted record, a deleted or disabled app, or a version
  // of it without the field: the time is discarded.
  await db.transaction('rw', db.plugins, db.pluginRecords, async () => {
    const record = await db.pluginRecords.get(state.recordId);
    if (!record || record.deletedAt) return;
    const plugin = await db.plugins.get(record.pluginId);
    if (!plugin || plugin.deletedAt || !plugin.enabled) return;
    const data = appTimerData(plugin.manifest, record, state, Date.now());
    if (data && data !== record.data) await updateRecord(plugin, record.id, data, env);
  });
  await chrome.storage.local.remove(APP_TIMER_KEY);
}

async function applyOp(op: AppTimerOp): Promise<void> {
  if (op.op === 'stop') return stopNow();
  if (op.op === 'drop') {
    if (op.pluginId) {
      const state = await readAppTimer();
      if (!state || (await db.pluginRecords.get(state.recordId))?.pluginId !== op.pluginId) return;
    }
    await chrome.storage.local.remove(APP_TIMER_KEY);
    return;
  }
  await stopNow();
  await chrome.storage.local.set({ [APP_TIMER_KEY]: { recordId: op.recordId, field: op.field, startedAt: Date.now() } });
}

/** Runs an operation after any already in flight. */
export function runAppTimerOp(op: AppTimerOp): Promise<void> {
  const run = chain.then(() => applyOp(op));
  chain = run.catch(() => undefined);
  return run;
}
