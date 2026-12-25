import { APP_TIMER_KEY, appTimerData, appTimerSeconds, type AppTimerState } from '@pomodoso/types/plugins';
import { eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';

import type { PluginTimer } from '@/components/apps/TimerButton';
import { db } from '@/db/client';
import { pluginRecord, settings } from '@/db/schema';
import { atomically, creditHabitTime, finishHabitCredit } from '@/utils/appHabit';
import { deviceTimeZone, livePlugin, localToday, writeRecordUpdate, type PluginClock } from '@/utils/plugins';
import { recordFromColumns } from '@/utils/pluginStore';

// The clock on apps' `timer: true` fields (mobile's side of the extension's
// appTimer.ts). The running state is a device-local setting, kept out of
// backups and never synced, so it survives the app closing.

function readState(): AppTimerState | null {
  const raw = db.select().from(settings).where(eq(settings.key, APP_TIMER_KEY)).all()[0]?.value;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AppTimerState;
  } catch {
    return null;
  }
}

/** Forgets the clock without saving: a restore replaced the records it would add to. */
export function forgetAppClock(): void {
  db.delete(settings).where(eq(settings.key, APP_TIMER_KEY)).run();
}

/**
 * Saves what ran on top of the field's current value and clears the clock,
 * both or neither. A deleted record, a deleted or disabled app, or a version
 * of it without the field: the time is discarded.
 */
function stopAppClock(clock: PluginClock): void {
  const state = readState();
  if (!state) return;
  const credits: (string | undefined)[] = [];
  db.transaction(() => {
    const stored = db.select().from(pluginRecord).where(eq(pluginRecord.id, state.recordId)).all()[0];
    const record = stored && !stored.deletedAt ? recordFromColumns(stored) : undefined;
    const plugin = record ? livePlugin(record.pluginId) : undefined;
    if (record && plugin?.enabled) {
      const at = Date.now();
      const data = appTimerData(plugin.manifest, record, state, at);
      if (data && data !== record.data) {
        credits.push(writeRecordUpdate(plugin, record.id, data, clock));
        // The same seconds go to the connected habit, on the day the clock started.
        const time = plugin.manifest.habit?.time;
        if (time?.collection === record.collection && time.field === state.field) {
          try {
            const day = new Date(state.startedAt).toLocaleDateString('en-CA');
            credits.push(atomically(() => creditHabitTime(plugin, appTimerSeconds(state, at), day, localToday(clock.timeZone))));
          } catch (e) {
            console.warn('Could not add the app time to the habit', e);
          }
        }
      }
    }
    forgetAppClock();
  });
  for (const credit of credits) finishHabitCredit(credit);
}

/** Signed out: nothing can be edited, so the clock is saved rather than left counting. */
export function stopAppClockOnSignOut(): void {
  const raw = db.select().from(settings).where(eq(settings.key, 'week_start')).all()[0]?.value;
  try {
    stopAppClock({ timeZone: deviceTimeZone(), weekStart: raw ? Number(JSON.parse(raw)) : 0 });
  } catch (e) {
    console.warn('Could not stop the app clock', e);
  }
}

function startAppClock(recordId: string, field: string, clock: PluginClock): void {
  stopAppClock(clock);
  const value = JSON.stringify({ recordId, field, startedAt: Date.now() } satisfies AppTimerState);
  db.insert(settings).values({ key: APP_TIMER_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

export function useAppTimer(weekStart: number): PluginTimer {
  const { data: rows } = useLiveQuery(db.select().from(settings).where(eq(settings.key, APP_TIMER_KEY)));
  const raw = rows?.[0]?.value;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!raw) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [raw]);

  return useMemo(() => {
    const state = raw ? readState() : null;
    const clock = { timeZone: deviceTimeZone(), weekStart };
    return {
      running: state,
      seconds: state ? appTimerSeconds(state, now) : 0,
      toggle: (recordId, field) => {
        try {
          if (state?.recordId === recordId && state.field === field) stopAppClock(clock);
          else startAppClock(recordId, field, clock);
        } catch (e) {
          Alert.alert("Couldn't save the time", e instanceof Error ? e.message : 'Unknown error');
        }
      },
    };
  }, [raw, now, weekStart]);
}
