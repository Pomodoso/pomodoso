// The writes and rules behind a day's habit log that more than a screen needs:
// the list (useHabits), the habit clock, and apps connected to a habit
// (utils/appHabit.ts).

import {
  CHALLENGE_BADGE_KIND,
  challengeAwardId,
  challengeDaysOf,
  challengeEarnsBadge,
  challengeProgress,
  challengeRecordCompletion,
  type ChallengeState,
} from '@pomodoso/types';
import { eq, sql } from 'drizzle-orm';

import { parseDays, toMondayFirstDow } from '@/constants/habitDays';
import { db } from '@/db/client';
import { achievements, habitHistory, habits } from '@/db/schema';
import { habitLogId } from '@/utils/id';
import { triggerSync } from '@/utils/sync';

/** The JSON string[] column, tolerant of anything that isn't one. */
export function parseSkippedDays(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

export function todayStr(): string {
  // Local calendar date, not UTC — habit_history.date is a local date, and a
  // UTC-based key rolls the day over at the wrong local time.
  return new Date().toLocaleDateString('en-CA');
}

export function isDone(kind: 'boolean' | 'counter', goal: number | null, row: { count: number; done: boolean } | undefined): boolean {
  if (!row) return false;
  return kind === 'counter' ? row.count >= (goal ?? 0) : row.done;
}

/** Adds `delta` (seconds on a time habit) to the count on `day`, in one statement. */
export function addHabitCount(habitId: string, day: string, delta: number): void {
  const now = new Date().toISOString();
  db.insert(habitHistory)
    .values({ id: habitLogId(habitId, day), habitId, date: day, count: Math.max(0, delta), done: false, updatedAt: now })
    .onConflictDoUpdate({
      target: habitHistory.id,
      set: { count: sql`max(0, ${habitHistory.count} + ${delta})`, updatedAt: now },
    })
    .run();
}

/** Ticks a checkbox habit on `day`; one already ticked stays as it is. */
export function markHabitDone(habitId: string, day: string): void {
  const now = new Date().toISOString();
  db.insert(habitHistory)
    .values({ id: habitLogId(habitId, day), habitId, date: day, count: 0, done: true, updatedAt: now })
    .onConflictDoUpdate({ target: habitHistory.id, set: { done: true, updatedAt: now }, setWhere: eq(habitHistory.done, false) })
    .run();
}

/**
 * Records a finish, and awards the medal when the run earned one.
 *
 * Reads the habit back out of SQLite rather than trusting `merged`: the
 * toggle that triggered this hasn't reached the live query yet, and that is
 * the very day that decides completion. `day` is the one just written: a clock
 * stopped later credits the day it started, and the run is read as of it.
 */
export function recordCompletionIfFinished(id: string, day = todayStr()): void {
  const row = db.select().from(habits).where(eq(habits.id, id)).all()[0];
  if (!row?.challengeLengthDays || row.challengeCompletedAt) return;
  const state: ChallengeState = {
    lengthDays: row.challengeLengthDays,
    startedAt: row.challengeStartedAt ?? day,
    completedAt: null,
    skippedDays: parseSkippedDays(row.challengeSkippedDays),
  };
  const rows = db.select().from(habitHistory).where(eq(habitHistory.habitId, id)).all();
  const byDate = new Map(rows.map(r => [r.date, { count: r.count, done: r.done }]));
  const days = parseDays(row.days);
  const runDays = challengeDaysOf(
    state.startedAt,
    day,
    date => days.length === 0 || days.includes(toMondayFirstDow(new Date(date + 'T12:00:00'))),
    date => isDone(row.kind, row.goal, byDate.get(date)),
  );
  if (!challengeProgress(state, runDays, day).complete) return;

  // One transaction: the completion marker gates re-entry, so committing it
  // before the award means an interrupted or failed insert leaves the run
  // permanently medal-less — every later attempt returns early because
  // challengeCompletedAt is already set.
  const stamp = new Date().toISOString();
  const next = challengeRecordCompletion(state, day);
  const earnsBadge = challengeEarnsBadge(state);
  db.transaction(tx => {
    tx.update(habits)
      .set({
        challengeStartedAt: next.startedAt,
        challengeCompletedAt: next.completedAt,
        challengeSkippedDays: JSON.stringify(next.skippedDays),
        updatedAt: stamp,
      })
      .where(eq(habits.id, id))
      .run();
    // Append-only: "Go again" clears the run's completion so the habit can
    // start another, which would quietly decrement a badge already earned.
    if (!earnsBadge) return;
    tx.insert(achievements)
      // Derived from the run, not random: this is read-then-write, so two
      // quick taps — or two devices finishing the same run — would otherwise
      // mint two medals for one challenge. A stable id makes the second a
      // no-op.
      .values({
        id: challengeAwardId(id, state.startedAt),
        kind: CHALLENGE_BADGE_KIND,
        earnedOn: day,
        habitId: id,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .onConflictDoNothing()
      .run();
  });
  triggerSync();
}
