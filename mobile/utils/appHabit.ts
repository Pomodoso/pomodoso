// Apps connected to a habit (the file's `habit` block): what a write on this
// device adds to the habit the user picked (mobile's side of the extension's
// appHabit.ts). Sync, restores, migrations and merges write the tables directly
// and never come through here, so two devices can't count the same thing twice.

import {
  APP_HABIT_COUNTED_KEY,
  countedRecords,
  habitFits,
  habitLinkId,
  habitTakesProgress,
  type LinkHabit,
} from '@pomodoso/types/plugins';
import type { PluginRow } from '@pomodoso/types/plugins/rows';
import { and, eq, isNull } from 'drizzle-orm';

import { parseDays } from '@/constants/habitDays';
import { db } from '@/db/client';
import { habitHistory, habits, settings } from '@/db/schema';
import { rebaseHabitClock } from '@/hooks/useHabitTimer';
import { addHabitCount, markHabitDone, parseSkippedDays, recordCompletionIfFinished } from '@/utils/habitProgress';
import { triggerSync } from '@/utils/sync';

/** A habit that took progress, and the day it was credited to. */
export interface HabitCredit {
  habitId: string;
  day: string;
}

/** The connected habit, when it's compatible and can take progress credited to `day`. */
function linkedHabit(plugin: PluginRow, day: string): typeof habits.$inferSelect | undefined {
  const id = habitLinkId(plugin.settings);
  const habit = id ? db.select().from(habits).where(eq(habits.id, id)).all()[0] : undefined;
  if (!habit || !habitFits(plugin.manifest, habit)) return undefined;
  const rows = habit.challengeLengthDays
    ? db.select().from(habitHistory).where(and(eq(habitHistory.habitId, habit.id), isNull(habitHistory.deletedAt))).all()
    : [];
  const byDate = new Map(rows.map(r => [r.date, r]));
  const rules: LinkHabit = { ...habit, days: parseDays(habit.days), challengeSkippedDays: parseSkippedDays(habit.challengeSkippedDays) };
  return habitTakesProgress(rules, d => byDate.get(d), day) ? habit : undefined;
}

/**
 * Runs `write` as one unit, inside a transaction or not (a savepoint does both,
 * where db.transaction can't nest).
 */
export function atomically<T>(write: () => T): T {
  db.$client.execSync('SAVEPOINT app_habit');
  try {
    const out = write();
    db.$client.execSync('RELEASE app_habit');
    return out;
  } catch (e) {
    db.$client.execSync('ROLLBACK TO app_habit');
    db.$client.execSync('RELEASE app_habit');
    throw e;
  }
}

/** The app's clock saved `seconds`. Returns the habit credited, for finishHabitCredit. */
export function creditHabitTime(plugin: PluginRow, seconds: number, day: string): HabitCredit | undefined {
  if (seconds <= 0 || !plugin.manifest.habit?.time) return undefined;
  const habit = linkedHabit(plugin, day);
  if (!habit?.timeUnit) return undefined;
  addHabitCount(habit.id, day, seconds);
  return { habitId: habit.id, day };
}

/** A record started matching `habit.done`. Returns the habit credited. */
export function creditHabitDone(plugin: PluginRow, recordId: string, today: string): HabitCredit | undefined {
  const habit = linkedHabit(plugin, today);
  if (!habit || habit.timeUnit) return undefined;
  const raw = db.select().from(settings).where(eq(settings.key, APP_HABIT_COUNTED_KEY)).all()[0]?.value;
  let stored: unknown;
  try {
    stored = raw ? JSON.parse(raw) : undefined;
  } catch {
    stored = undefined;
  }
  const counted = countedRecords(stored, today);
  if (counted.includes(recordId)) return undefined;
  if (habit.kind === 'counter') addHabitCount(habit.id, today, 1);
  else markHabitDone(habit.id, today);
  const value = JSON.stringify({ day: today, ids: [...counted, recordId] });
  db.insert(settings).values({ key: APP_HABIT_COUNTED_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
  return { habitId: habit.id, day: today };
}

/** What follows the commit, as after a mark by hand. Never inside a transaction. */
export function finishHabitCredit(credit: HabitCredit | undefined): void {
  if (!credit) return;
  try {
    recordCompletionIfFinished(credit.habitId, credit.day);
    // A clock running on it works out its goal moment from the new count.
    rebaseHabitClock(credit.habitId);
  } catch (e) {
    console.warn('Could not finish up after counting toward the habit', e);
  }
  triggerSync();
}
