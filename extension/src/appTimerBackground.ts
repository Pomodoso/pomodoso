// Background side of the app clock (appTimer.ts): the one place it changes.

import { APP_TIMER_KEY, APP_TIMER_SAVED_KEY, appTimerData, appTimerSeconds, localDayOf } from '@pomodoso/types/plugins';

import { readAppTimer, type AppTimerOp } from './appTimer';
import { creditHabitTime, finishHabitCredit, type HabitCredit } from './appHabit';
import { db } from './db';
import { writeRecordUpdate } from './plugins';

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
  const credits = await db.transaction('rw', [db.plugins, db.pluginRecords, db.habits, db.habitHistory, db.settings], async () => {
    const out: (HabitCredit | undefined)[] = [];
    // The worker can die between this transaction and the clock being cleared:
    // a run already saved is only cleared, never added twice.
    const saved = (await db.settings.get(APP_TIMER_SAVED_KEY))?.value as typeof state | undefined;
    if (saved?.recordId === state.recordId && saved.field === state.field && saved.startedAt === state.startedAt) return out;
    const record = await db.pluginRecords.get(state.recordId);
    if (!record || record.deletedAt) return out;
    const plugin = await db.plugins.get(record.pluginId);
    if (!plugin || plugin.deletedAt || !plugin.enabled) return out;
    const at = Date.now();
    const data = appTimerData(plugin.manifest, record, state, at);
    if (!data || data === record.data) return out;
    out.push(await writeRecordUpdate(plugin, record.id, data, env));
    await db.settings.put({ key: APP_TIMER_SAVED_KEY, value: { recordId: state.recordId, field: state.field, startedAt: state.startedAt } });
    // The same seconds go to the connected habit, on the day the clock started.
    const time = plugin.manifest.habit?.time;
    if (time?.collection === record.collection && time.field === state.field) {
      const day = localDayOf(new Date(state.startedAt).toISOString(), env.timezone);
      out.push(await creditHabitTime(plugin, appTimerSeconds(state, at), day));
    }
    return out;
  });
  await chrome.storage.local.remove(APP_TIMER_KEY);
  for (const credit of credits) await finishHabitCredit(credit);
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
