// The clock on timer habits.
//
// The running state lives in chrome.storage.local, device-local like an
// unsynced pomodoro, so it survives the popup closing. Every change to it
// (start, stop, the goal alarm, a recalculation after the count changes) runs
// in the background, one at a time: the popup sends a message rather than
// touching it. Stop pressed while the goal alarm fires would otherwise read
// the same state twice, save overlapping seconds, or write a stopped clock
// back. See habit-timer.ts in @pomodoso/types for the math.

import {
  commitHabitTimer,
  fmtHabitTime,
  habitTimerGoalAt,
  startHabitTimerState,
  type HabitTimerState,
} from '@pomodoso/types';

import { recordChallengeCompletionIfFinished } from './challengeCompletion';
import { db, now } from './db';

export const HABIT_TIMER_KEY = 'habit_timer';
export const HABIT_TIMER_ALARM = 'habit-timer-goal';
export const HABIT_TIMER_MESSAGE = 'habitTimer.op';

export type HabitTimerOp =
  | { op: 'start'; habitId: string; day: string }
  /** Stops the clock; with a habitId, only if it's running on that habit. */
  | { op: 'stop'; habitId?: string }
  /** The habit's count or goal changed under a running clock: save what ran
   *  and work out the goal moment again from the new numbers. */
  | { op: 'rebase'; habitId: string }
  /** Forgets the clock without saving its time: a restore replaced the
   *  history it would have been added to, or its habit was deleted. With a
   *  habitId, only if it's running on that habit. */
  | { op: 'drop'; habitId?: string };

export async function readHabitTimer(): Promise<HabitTimerState | null> {
  const r = await chrome.storage.local.get(HABIT_TIMER_KEY);
  return (r[HABIT_TIMER_KEY] as HabitTimerState | undefined) ?? null;
}

async function writeHabitTimer(state: HabitTimerState | null): Promise<void> {
  if (state) await chrome.storage.local.set({ [HABIT_TIMER_KEY]: state });
  else await chrome.storage.local.remove(HABIT_TIMER_KEY);
}

/** Adds seconds to a habit's count on `day`, stamping completion when it crosses the goal. */
async function addHabitSeconds(habitId: string, day: string, seconds: number): Promise<void> {
  if (seconds <= 0) return;
  await saveHabitSeconds(habitId, day, seconds);
  // The time may finish a challenge. Recorded here, not left to the popup:
  // with it closed, a missed day before it next opened would hide the finish.
  // Its failures are caught: the seconds are already saved, and a rejection
  // here would leave the clock unmoved, so a retried Stop would save them
  // twice. An unrecorded finish is picked up by the popup's reconciliation.
  try {
    await recordChallengeCompletionIfFinished(habitId, day);
  } catch (err) {
    console.warn('Could not check the challenge after saving clock time', err);
  }
}

async function saveHabitSeconds(habitId: string, day: string, seconds: number): Promise<void> {
  if (seconds <= 0) return;
  // Read and write in one transaction: the popup's +/− changes the same row
  // (also in a transaction), and IndexedDB runs the two one after the other,
  // so neither can overwrite the other's change.
  await db.transaction('rw', db.habits, db.habitHistory, async () => {
    const habit = await db.habits.get(habitId);
    // A deleted habit gets no more time.
    if (!habit || habit.deletedAt) return;
    const goal = habit?.goal;
    const existing = await db.habitHistory.get([habitId, day]);
    const before = existing?.count ?? 0;
    const count = before + seconds;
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
  });
}

async function scheduleGoal(state: HabitTimerState): Promise<void> {
  await chrome.alarms.clear(HABIT_TIMER_ALARM);
  if (state.goalAt !== null) chrome.alarms.create(HABIT_TIMER_ALARM, { when: state.goalAt });
}

// ─── Background side: the one place the clock changes ────────────────────────

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function stopNow(habitId?: string): Promise<void> {
  const state = await readHabitTimer();
  if (!state || (habitId && state.habitId !== habitId)) return;
  // The time is saved first and the clock cleared after: if the save fails,
  // the clock is still there and stopping again saves it.
  await addHabitSeconds(state.habitId, state.day, commitHabitTimer(state, Date.now()).seconds);
  await chrome.alarms.clear(HABIT_TIMER_ALARM);
  await writeHabitTimer(null);
}

async function applyOp(op: HabitTimerOp): Promise<void> {
  if (op.op === 'stop') return stopNow(op.habitId);
  if (op.op === 'drop') {
    const state = await readHabitTimer();
    if (!state || (op.habitId && state.habitId !== op.habitId)) return;
    await chrome.alarms.clear(HABIT_TIMER_ALARM);
    await writeHabitTimer(null);
    return;
  }
  if (op.op === 'start') {
    await stopNow();
    const habit = await db.habits.get(op.habitId);
    const count = (await db.habitHistory.get([op.habitId, op.day]))?.count ?? 0;
    const state = startHabitTimerState(op.habitId, op.day, Date.now(), count, habit?.goal);
    await writeHabitTimer(state);
    await scheduleGoal(state);
    return;
  }
  // rebase
  const state = await readHabitTimer();
  if (!state || state.habitId !== op.habitId) return;
  const { seconds, next } = commitHabitTimer(state, Date.now());
  await addHabitSeconds(state.habitId, state.day, seconds);
  const habit = await db.habits.get(state.habitId);
  const count = (await db.habitHistory.get([state.habitId, state.day]))?.count ?? 0;
  const rebased: HabitTimerState = { ...next, goalAt: habitTimerGoalAt(next.startedAt, count, habit?.goal) };
  await writeHabitTimer(rebased);
  await scheduleGoal(rebased);
}

/** Background only: runs an operation after any already in flight. */
export function runHabitTimerOpInBackground(op: HabitTimerOp): Promise<void> {
  return serial(() => applyOp(op));
}

/**
 * Background only, from the goal alarm: saves what ran, so the habit is done
 * (and syncs as done), and keeps the clock running. Returns the habit's name
 * and goal for the notification, or null when there's nothing to announce
 * (stopped meanwhile, or the goal moved and this alarm is stale).
 */
export function reachHabitTimerGoal(): Promise<{ name: string; goal: string } | null> {
  return serial(async () => {
    const state = await readHabitTimer();
    if (!state || state.goalAt === null || Date.now() < state.goalAt) return null;
    const { seconds, next } = commitHabitTimer(state, Date.now());
    // Saved before the clock moves on, for the same reason as in stopNow.
    await addHabitSeconds(state.habitId, state.day, seconds);
    await writeHabitTimer(next);
    const habit = await db.habits.get(state.habitId);
    // Deleted meanwhile: nothing to announce.
    return habit && !habit.deletedAt ? { name: habit.name, goal: fmtHabitTime(habit.goal ?? 0) } : null;
  });
}

// ─── Anywhere: popup, or sync running in either context ──────────────────────

/** In a service worker there's no window: that's the background. */
const IN_BACKGROUND = typeof window === 'undefined';

function run(op: HabitTimerOp): Promise<void> {
  if (IN_BACKGROUND) return runHabitTimerOpInBackground(op);
  return chrome.runtime.sendMessage({ type: HABIT_TIMER_MESSAGE, op }).then(() => undefined);
}

export const startHabitTimer = (habitId: string, day: string) => run({ op: 'start', habitId, day });
export const stopHabitTimer = (habitId?: string) => run(habitId ? { op: 'stop', habitId } : { op: 'stop' });
export const rebaseHabitTimer = (habitId: string) => run({ op: 'rebase', habitId });
export const dropHabitTimer = (habitId?: string) => run(habitId ? { op: 'drop', habitId } : { op: 'drop' });
