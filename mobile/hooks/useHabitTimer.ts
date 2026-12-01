import { commitHabitTimer, fmtHabitTime, habitTimerElapsed, habitTimerGoalAt, habitTimerGoalDue, startHabitTimerState, type HabitTimerState } from '@pomodoso/types';
import { and, eq, sql } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { db } from '@/db/client';
import { habitHistory, habits, settings } from '@/db/schema';
import { cancelScheduledNotification, scheduleSessionEndNotification } from '@/notifications';
import { habitLogId } from '@/utils/id';
import { playSound } from '@/utils/sounds';
import { triggerSync } from '@/utils/sync';

import { useSettings } from './useSettings';

// The clock on timer habits (mobile's side of the extension's habitTimer.ts):
// ▶ runs a stopwatch that adds to the habit's count for the day it started.
//
// The running state is a device-local setting (kept out of backups and never
// synced). The goal moment is a scheduled notification, and the time is
// committed (marking the habit done) by whichever screen is open when it
// comes, or the next time the app is. The clock keeps running after it.

export const HABIT_TIMER_KEY = 'habit_timer';

type Stored = HabitTimerState & { notificationId?: string | null };

/** Read fresh from the database every time: two mounted screens tick
 *  together, and the second must see the first's commit. */
function readState(): Stored | null {
  const raw = db.select().from(settings).where(eq(settings.key, HABIT_TIMER_KEY)).all()[0]?.value;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Stored;
  } catch {
    return null;
  }
}

function writeState(state: Stored | null): void {
  if (!state) {
    db.delete(settings).where(eq(settings.key, HABIT_TIMER_KEY)).run();
    return;
  }
  const value = JSON.stringify(state);
  db.insert(settings).values({ key: HABIT_TIMER_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

function addSeconds(habitId: string, day: string, seconds: number): void {
  if (seconds <= 0) return;
  // A deleted habit gets no more time.
  const habit = db.select().from(habits).where(eq(habits.id, habitId)).all()[0];
  if (!habit || habit.deletedAt) return;
  const now = new Date().toISOString();
  db.insert(habitHistory)
    .values({ id: habitLogId(habitId, day), habitId, date: day, count: seconds, done: false, updatedAt: now })
    .onConflictDoUpdate({
      target: habitHistory.id,
      set: { count: sql`${habitHistory.count} + ${seconds}`, updatedAt: now },
    })
    .run();
}

function todayCount(habitId: string, day: string): number {
  return db.select().from(habitHistory)
    .where(and(eq(habitHistory.habitId, habitId), eq(habitHistory.date, day)))
    .all()[0]?.count ?? 0;
}

function todayStr(): string {
  return new Date().toLocaleDateString('en-CA');
}

/** The habit the clock is running on, or null. */
export function runningHabitClockId(): string | null {
  return readState()?.habitId ?? null;
}

/**
 * Each goal notification asked for gets a number; only the latest may attach
 * its id. Two recalculations in the same second produce identical states, so
 * comparing the state alone let both attach, and the one replaced stayed
 * scheduled after a stop.
 */
let goalSeq = 0;

function scheduleGoal(state: Stored, habitName: string, goal: number | null): void {
  const seq = ++goalSeq;
  if (state.goalAt === null) return;
  void scheduleSessionEndNotification(
    new Date(state.goalAt),
    `${habitName}: ${fmtHabitTime(goal ?? 0)} done ✓`,
    'Goal reached. The clock keeps going; stop it whenever you like.',
  ).then(id => {
    // Only if this run is still the one going: a quick stop, restart or
    // recalculation must not get a stale id attached.
    const current = readState();
    if (id && seq === goalSeq && current && current.startedAt === state.startedAt && current.goalAt === state.goalAt && current.habitId === state.habitId) {
      writeState({ ...current, notificationId: id });
    } else {
      void cancelScheduledNotification(id);
    }
  });
}

/** Stops the clock and saves what it ran; with a habitId, only if it's running on that habit. */
export function stopHabitClock(habitId?: string): void {
  const fresh = readState();
  if (!fresh || (habitId && fresh.habitId !== habitId)) return;
  goalSeq++; // a notification still being scheduled for it cancels itself
  // The time and the cleared clock commit together, or neither does: a
  // failed save leaves the clock there to stop again.
  db.transaction(() => {
    addSeconds(fresh.habitId, fresh.day, commitHabitTimer(fresh, Date.now()).seconds);
    writeState(null);
  });
  void cancelScheduledNotification(fresh.notificationId);
  triggerSync();
}

/**
 * The habit's count or goal changed under a running clock: save what ran and
 * work out the goal moment again from the new numbers. Without it, − after a
 * start left the old moment in place, which announced (and stopped watching
 * for) a goal that wasn't reached.
 */
export function rebaseHabitClock(habitId: string): void {
  const fresh = readState();
  if (!fresh || fresh.habitId !== habitId) return;
  void cancelScheduledNotification(fresh.notificationId);
  const { seconds, next } = commitHabitTimer(fresh, Date.now());
  const habit = db.select().from(habits).where(eq(habits.id, habitId)).all()[0];
  let rebased: Stored = next;
  // Saved time and moved clock commit together (see stopHabitClock).
  db.transaction(() => {
    addSeconds(fresh.habitId, fresh.day, seconds);
    rebased = {
      ...next,
      goalAt: habitTimerGoalAt(next.startedAt, todayCount(habitId, fresh.day), habit?.goal),
      notificationId: null,
    };
    writeState(rebased);
  });
  if (habit) scheduleGoal(rebased, habit.name, habit.goal);
}

/**
 * Forgets the clock without saving: a restore replaced the history it would
 * add to, or its habit was deleted. With a habitId, only if it's on that habit.
 */
export function dropHabitClock(habitId?: string): void {
  const notificationId = forgetHabitClock(habitId);
  void cancelScheduledNotification(notificationId);
}

/**
 * dropHabitClock's database half, for use inside a transaction: clears the
 * stored clock and returns its goal notification's id, for the caller to
 * cancel once the transaction has committed. Cancelled earlier, a rollback
 * would bring the clock back without its alert.
 */
export function forgetHabitClock(habitId?: string): string | null {
  const fresh = readState();
  if (!fresh || (habitId && fresh.habitId !== habitId)) return null;
  goalSeq++; // a notification still being scheduled for it cancels itself
  writeState(null);
  return fresh.notificationId ?? null;
}

export interface HabitTimerView {
  habitId: string | null;
  /** Seconds run and not yet added to the count. */
  running: number;
  start: (habitId: string, day: string) => void;
  stop: () => void;
}

/**
 * `day` is today. A clock still running from an earlier day is stopped as soon
 * as it's seen: its time belongs to the day it started, and counting it into
 * today would show today's habit done with yesterday's minutes.
 */
export function useHabitTimer(day: string): HabitTimerView {
  const { settings: appSettings } = useSettings();
  const { data: rows } = useLiveQuery(db.select().from(settings).where(eq(settings.key, HABIT_TIMER_KEY)));
  const raw = rows?.[0]?.value;
  const state: Stored | null = raw ? (JSON.parse(raw) as Stored) : null;
  const [now, setNow] = useState(() => Date.now());

  // The goal moment: commit so the habit counts as done (and syncs), and keep
  // the clock running. Checked on every tick and whenever the app comes back.
  const reachGoalIfDue = useCallback(() => {
    const fresh = readState();
    if (!fresh) return;
    if (fresh.day !== todayStr()) {
      stopHabitClock();
      return;
    }
    if (!habitTimerGoalDue(fresh, Date.now())) return;
    // Deleted meanwhile (on another device): no time and no alert.
    const habit = db.select().from(habits).where(eq(habits.id, fresh.habitId)).all()[0];
    if (!habit || habit.deletedAt) {
      dropHabitClock();
      return;
    }
    const { seconds, next } = commitHabitTimer(fresh, Date.now());
    // Saved time and moved clock commit together (see stopHabitClock).
    db.transaction(() => {
      addSeconds(fresh.habitId, fresh.day, seconds);
      writeState({ ...next, notificationId: null });
    });
    playSound('task-done', appSettings.soundSettings);
    triggerSync();
  }, [appSettings.soundSettings]);

  useEffect(() => {
    if (!raw) return;
    setNow(Date.now());
    reachGoalIfDue();
    const id = setInterval(() => {
      setNow(Date.now());
      reachGoalIfDue();
    }, 1000);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') reachGoalIfDue(); });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [raw, reachGoalIfDue]);

  const stop = useCallback(() => stopHabitClock(), []);

  const start = useCallback((habitId: string, startDay: string) => {
    stopHabitClock();
    const habit = db.select().from(habits).where(eq(habits.id, habitId)).all()[0];
    if (!habit) return;
    const next: Stored = startHabitTimerState(habitId, startDay, Date.now(), todayCount(habitId, startDay), habit.goal);
    writeState(next);
    scheduleGoal(next, habit.name, habit.goal);
  }, []);

  const current = state && state.day === day ? state : null;
  return {
    habitId: current?.habitId ?? null,
    running: current ? habitTimerElapsed(current, now) : 0,
    start,
    stop,
  };
}

/**
 * What a habit row needs from the clock: its live count (today's plus what's
 * running), whether that makes it done, and the ▶/⏸ for timer habits.
 */
export function habitClockProps(
  habit: { id: string; kind: 'boolean' | 'counter'; count: number; done: boolean; goal: number | null; timeUnit: boolean; timer: boolean },
  timer: HabitTimerView,
  day: string,
): { count: number; done: boolean; clock: { running: boolean; onPress: () => void } | undefined } {
  const running = timer.habitId === habit.id;
  const count = habit.count + (running ? timer.running : 0);
  return {
    count,
    done: habit.kind === 'counter' ? count >= (habit.goal ?? 1) : habit.done,
    clock: habit.timer && habit.timeUnit
      ? { running, onPress: () => (running ? timer.stop() : timer.start(habit.id, day)) }
      : undefined,
  };
}
