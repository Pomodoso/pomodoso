// Recording a finished challenge: the completion date and, for a badge run,
// the award. Shared by the popup (a tick or a step) and the background (a
// habit clock reaching its goal with the popup closed), so a finish is never
// left unrecorded until the popup next opens. By then a missed day may have
// broken the run, and the finish could no longer be recognised at all.

import {
  CHALLENGE_BADGE_KIND,
  challengeAwardId,
  challengeDaysOf,
  challengeEarnsBadge,
  challengeProgress,
  challengeRecordCompletion,
  type ChallengeState,
} from '@pomodoso/types';

import { db, now } from './db';

/** Records the run's finish if `today` completed it. True when something was written. */
export async function recordChallengeCompletionIfFinished(id: string, today: string): Promise<boolean> {
  try {
    return await recordIfFinished(id, today);
  } catch (err) {
    // A read or write failing leaves the run complete and unrecorded; the
    // next tick, clock save or popup open tries again.
    console.warn('Could not record challenge completion; will retry', err);
    return false;
  }
}

async function recordIfFinished(id: string, today: string): Promise<boolean> {
  // Reads straight from Dexie rather than from challengeViews: the toggle
  // that triggered this hasn't reached the live query yet, so the rendered
  // view is one day stale — exactly the day that decides completion.
  const habit = await db.habits.get(id);
  if (!habit?.challengeLengthDays || habit.challengeCompletedAt) return false;
  const state: ChallengeState = {
    lengthDays: habit.challengeLengthDays,
    startedAt: habit.challengeStartedAt ?? today,
    completedAt: null,
    skippedDays: habit.challengeSkippedDays ?? [],
  };
  const rows = await db.habitHistory.filter(r => r.habitId === id).toArray();
  const byDate = new Map(rows.map(r => [r.date, r]));
  const isDone = (date: string): boolean => {
    const row = byDate.get(date);
    if (!row) return false;
    return habit.kind === 'counter' ? (row.count ?? 0) >= (habit.goal ?? 1) : (row.done ?? false);
  };
  const isScheduled = (date: string): boolean =>
    habit.days.length === 0 || habit.days.includes((new Date(date + 'T12:00:00').getDay() + 6) % 7);
  const days = challengeDaysOf(state.startedAt, today, isScheduled, isDone);
  // `complete`, not `daysDone >= lengthDays`: the rule also requires every
  // miss to have been answered. Checking the raw count here would let a run
  // that broke on day 8 and kept being logged record a finish, skip the
  // decision, and stay badge-eligible with skippedDays still empty — which
  // is the whole thing the rule was tightened to prevent.
  if (!challengeProgress(state, days, today).complete) return false;

  // One transaction. The completion marker is what makes later attempts
  // return early, so committing it before the award means a failed or
  // interrupted insert leaves the run permanently medal-less — not a medal
  // lost once, but every retry turned into a no-op.
  const next = challengeRecordCompletion(state, today);
  const ts = now();
  // Caught here rather than at each call site: the reconciling effect
  // discards its promise, and the toggle handlers await it before
  // triggerSync, so an IndexedDB failure would either surface as an
  // unhandled rejection or swallow the sync that follows. Nothing is lost by
  // returning — the run is still complete and unrecorded, so the next render
  // or popup open reconciles it again.
  try {
    await db.transaction('rw', [db.habits, db.achievements], async () => {
      await db.habits.update(id, {
        challengeStartedAt: next.startedAt,
        challengeSkippedDays: next.skippedDays,
        challengeCompletedAt: next.completedAt ?? undefined,
        updatedAt: ts,
      });
      // The award is a separate, append-only row rather than a count derived
      // from completed runs: "Go again" clears this run's completion so the
      // habit can start another, which would quietly decrement a badge already
      // earned.
      if (!challengeEarnsBadge(state)) return;
      await db.achievements.put({
        // Derived from the run, not random: this whole function is
        // read-then-write and two quick taps can both see "not completed yet"
        // before either write lands. With a random id that races into two
        // medals for one challenge; with this one the second write is an
        // idempotent upsert.
        id: challengeAwardId(id, state.startedAt),
        kind: CHALLENGE_BADGE_KIND,
        earnedOn: today,
        habitId: id,
        createdAt: ts,
        updatedAt: ts,
      });
    });
  } catch (err) {
    console.warn('Could not record challenge completion; will retry', err);
    return false;
  }
  return true;
}
