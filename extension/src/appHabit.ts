// Apps connected to a habit (the file's `habit` block): what a write on this
// device adds to the habit the user picked. Sync, imports, migrations and
// merges write the tables directly and never come through here, so two devices
// can't count the same thing twice.

import {
  APP_HABIT_COUNTED_KEY,
  countedRecords,
  habitFits,
  habitLinkId,
  habitTakesProgress,
  type LinkHabit,
  type PluginManifest,
} from '@pomodoso/types/plugins';

import { recordChallengeCompletionIfFinished } from './challengeCompletion';
import { db, localDate, type HabitRow, type PluginRow } from './db';
import { addHabitCount, setHabitDone } from './habitProgress';
import { rebaseHabitTimer } from './habitTimer';
import { triggerSync } from './syncEngine';

export interface HabitCredit {
  habitId: string;
  day: string;
}

/** Whether `habit` can take progress credited to `day`. */
export async function habitAvailable(habit: HabitRow, day: string, today: string): Promise<boolean> {
  const rows = habit.challengeLengthDays ? await db.habitHistory.where('habitId').equals(habit.id).toArray() : [];
  const byDate = new Map(rows.map((r) => [r.date, r]));
  return habitTakesProgress(habit as LinkHabit, (d) => byDate.get(d), day, today);
}

/** The connected habit, when it's compatible and can take progress. */
async function linkedHabit(plugin: PluginRow, day: string, today: string): Promise<HabitRow | undefined> {
  const id = habitLinkId(plugin.settings);
  const habit = id ? await db.habits.get(id) : undefined;
  if (!habit || !habitFits(plugin.manifest, habit)) return undefined;
  return (await habitAvailable(habit, day, today)) ? habit : undefined;
}

/** The app's clock saved `seconds`. Inside the record's transaction. */
export async function creditHabitTime(plugin: PluginRow, seconds: number, day: string, today: string): Promise<HabitCredit | undefined> {
  // A habit that can't be written never costs the app its own data.
  try {
    if (seconds <= 0 || !plugin.manifest.habit?.time) return undefined;
    const habit = await linkedHabit(plugin, day, today);
    if (!habit?.timeUnit) return undefined;
    await addHabitCount(habit.id, habit.goal, day, seconds);
    return { habitId: habit.id, day };
  } catch (err) {
    console.warn('Could not add the app time to the habit', err);
    return undefined;
  }
}

/** A record started matching `habit.done`. Inside the record's transaction. */
export async function creditHabitDone(plugin: PluginRow, recordId: string, timezone: string): Promise<HabitCredit | undefined> {
  try {
    const today = localDate(timezone);
    const habit = await linkedHabit(plugin, today, today);
    if (!habit || habit.timeUnit) return undefined;
    const counted = countedRecords((await db.settings.get(APP_HABIT_COUNTED_KEY))?.value, today);
    if (counted.includes(recordId)) return undefined;
    if (habit.kind === 'counter') await addHabitCount(habit.id, habit.goal, today, 1);
    else if (!(await db.habitHistory.get([habit.id, today]))?.done) await setHabitDone(habit.id, today, true);
    await db.settings.put({ key: APP_HABIT_COUNTED_KEY, value: { day: today, ids: [...counted, recordId] } });
    return { habitId: habit.id, day: today };
  } catch (err) {
    console.warn('Could not count the app entry toward the habit', err);
    return undefined;
  }
}

/** What follows the commit, as after a mark by hand. */
export async function finishHabitCredit(credit: HabitCredit | undefined): Promise<void> {
  if (!credit) return;
  try {
    // A clock running on it works out its goal moment from the new count.
    await rebaseHabitTimer(credit.habitId);
    await recordChallengeCompletionIfFinished(credit.habitId, credit.day);
  } catch (err) {
    console.warn('Could not finish up after counting toward the habit', err);
  }
  triggerSync();
}

/** The habits the app's settings can offer: live, and of a type it declares. */
export function linkableHabit(manifest: PluginManifest, habit: HabitRow, today: string): boolean {
  return !habit.deletedAt && !habit.archivedAt && !(habit.endDate && today > habit.endDate) && habitFits(manifest, habit);
}
