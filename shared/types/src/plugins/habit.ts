// An app connected to a habit (the file's `habit` block, Apps 0.6). The file
// only says which of its events can count; the user picks the habit, per
// install, in the app's settings. What both clients share lives here: who fits,
// who can take progress, and what counts as done. Each client writes the
// habit's log itself, the way a mark by hand does.

import { challengeDaysOf, challengeNeedsDecision, challengeProgress } from '../types/challenge.ts';
import { habitDueOn, habitMet, type HabitLogOf } from '../types/habit-week.ts';
import { habitClosed } from '../types/habit-time.ts';
import { createEvaluator, type EvalContext, type PluginRecord } from './compute.ts';
import { localDayOf } from './dates.ts';
import { APP_HABIT_COUNTED_KEY, HABIT_LINK_KEY, habitLinkId, withoutHabitLink } from './habit-link.ts';
import type { PluginManifest } from './manifest.ts';

export { APP_HABIT_COUNTED_KEY, HABIT_LINK_KEY, habitLinkId, withoutHabitLink };

/** What these rules need to know about a habit, whichever client's row it comes from. */
export interface LinkHabit {
  kind: 'boolean' | 'counter';
  timeUnit?: boolean | undefined;
  goal?: number | null | undefined;
  /** Monday-first, [] = every day. */
  days: readonly number[];
  endDate?: string | null | undefined;
  archivedAt?: string | null | undefined;
  deletedAt?: string | null | undefined;
  challengeLengthDays?: number | null | undefined;
  challengeStartedAt?: string | null | undefined;
  challengeCompletedAt?: string | null | undefined;
  challengeSkippedDays?: readonly string[] | null | undefined;
}

/** Whether the app's `habit` block has anything a habit of this type can take. */
export function habitFits(manifest: PluginManifest, habit: Pick<LinkHabit, 'kind' | 'timeUnit'>): boolean {
  const decl = manifest.habit;
  if (!decl) return false;
  return habit.kind === 'counter' && habit.timeUnit ? decl.time !== undefined : decl.done !== undefined;
}

/**
 * Whether the habit can take progress credited to `day`: there, not archived,
 * not ended, and not a challenge run waiting on a day missed before `day`. The
 * run is read as of `day`: a clock that crosses midnight credits the day it
 * started, which isn't missed just because it's over.
 */
export function habitTakesProgress(habit: LinkHabit, logOf: (date: string) => ReturnType<HabitLogOf>, day: string): boolean {
  if (habit.deletedAt || habit.archivedAt || habitClosed(habit.endDate, day)) return false;
  if (!habit.challengeLengthDays) return true;
  const state = {
    lengthDays: habit.challengeLengthDays,
    startedAt: habit.challengeStartedAt ?? day,
    completedAt: habit.challengeCompletedAt ?? null,
    skippedDays: [...(habit.challengeSkippedDays ?? [])],
  };
  const days = challengeDaysOf(
    state.startedAt,
    day,
    (date) => habitDueOn({ id: '', kind: habit.kind, days: habit.days }, date),
    (date) => habitMet(habit, logOf(date)),
  );
  return !challengeNeedsDecision(challengeProgress(state, days, day));
}

/**
 * Whether this write is the moment a record starts matching the file's
 * `habit.done`, the same transition `rules` fire on: a record created already
 * matching counts, one that already matched doesn't. Only today's records: an
 * entry filled in for a past day says nothing about today's habit.
 */
export function habitDoneTransition(
  manifest: PluginManifest,
  prev: PluginRecord | undefined,
  next: PluginRecord,
  ctx: EvalContext,
): boolean {
  const done = manifest.habit?.done;
  if (!done || done.collection !== next.collection) return false;
  const day = next.day ?? (next.occurred_at ? localDayOf(next.occurred_at, ctx.timeZone) : ctx.today);
  if (day !== ctx.today) return false;
  const others = ctx.records.filter((r) => r.id !== next.id);
  const matches = (record: PluginRecord) =>
    createEvaluator(manifest, { ...ctx, records: [...others, record] })
      .records(done.collection, done.when)
      .some((r) => r.id === record.id);
  return matches(next) && !(prev !== undefined && matches(prev));
}

/** The records counted on `day`; anything stored for another day is over. */
export function countedRecords(stored: unknown, day: string): string[] {
  const s = stored as { day?: unknown; ids?: unknown } | null | undefined;
  return s?.day === day && Array.isArray(s.ids) ? s.ids.filter((id): id is string => typeof id === 'string') : [];
}
