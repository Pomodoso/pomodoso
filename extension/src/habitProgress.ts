// The one way a day's habit log takes progress in the extension: the popup's
// tick and +/−, the habit clock, and apps connected to a habit (appHabit.ts).

import Dexie from 'dexie';

import { db, now } from './db';

/**
 * Adds `delta` (seconds on a time habit) to the count on `day`, stamping
 * completion when it crosses the goal. One transaction: the popup, the
 * background clock and apps change the same row, and IndexedDB runs them one
 * after the other, so none overwrites another.
 */
export async function addHabitCount(habitId: string, goal: number | null | undefined, day: string, delta: number): Promise<void> {
  const write = async () => {
    const existing = await db.habitHistory.get([habitId, day]);
    const before = existing?.count ?? 0;
    const count = Math.max(0, before + delta);
    const justCompleted = goal != null && count >= goal && before < goal;
    await db.habitHistory.put({
      habitId,
      date: day,
      ...(existing ?? {}),
      count,
      ...(goal != null ? { goal } : {}),
      ...(justCompleted ? { completedAt: now() } : {}),
      updatedAt: now(),
    });
  };
  // Inside a caller's transaction, write in it rather than opening a nested
  // one: a nested failure would abort the caller's (an app's record) too.
  if (Dexie.currentTransaction) await write();
  else await db.transaction('rw', db.habitHistory, write);
}

/** Ticks or unticks a checkbox habit on `day`. */
export async function setHabitDone(habitId: string, day: string, done: boolean): Promise<void> {
  const existing = await db.habitHistory.get([habitId, day]);
  await db.habitHistory.put({
    habitId,
    date: day,
    ...(existing ?? {}),
    done,
    ...(done ? { completedAt: now() } : {}),
    updatedAt: now(),
  });
}
