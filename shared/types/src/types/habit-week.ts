// The day card at the top of Habits (and Today's habit section): today's
// "2 of 4 done", the week as a row of circles that fill as habits are met, and
// the streak of days where every habit due was met. Every client draws the same
// numbers, so the rules live here once.

/** What a habit needs for these rules. `days` is Monday-first (0=Mon), [] = every day. */
export interface HabitDayRules {
  id: string;
  kind: 'boolean' | 'counter';
  goal?: number | null | undefined;
  days: readonly number[];
  /** Local day (YYYY-MM-DD) it was created: not due before. */
  createdOn?: string | null | undefined;
  /** Last active day, inclusive (habitClosed). */
  endDate?: string | null | undefined;
}

/** One habit's log for one day. */
export interface HabitDayLog {
  count?: number | null | undefined;
  done?: boolean | null | undefined;
}

export type HabitLogOf = (habitId: string, date: string) => HabitDayLog | undefined;

/** YYYY-MM-DD plus `n` days, on the calendar (no time zones involved). */
export function shiftDay(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0=Mon … 6=Sun, the convention of habit.days. */
export function mondayFirstDow(date: string): number {
  return (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
}

/** Whether the habit exists and hasn't ended on `date`, whatever its schedule. */
export function habitActiveOn(h: HabitDayRules, date: string): boolean {
  return !(h.createdOn && date < h.createdOn) && !(h.endDate && date > h.endDate);
}

/** Whether the habit asks for anything on `date`. */
export function habitDueOn(h: HabitDayRules, date: string): boolean {
  if (!habitActiveOn(h, date)) return false;
  return h.days.length === 0 || h.days.includes(mondayFirstDow(date));
}

/** Done for the day: ticked, or the counter reached its goal. */
export function habitMet(h: Pick<HabitDayRules, 'kind' | 'goal'>, log: HabitDayLog | undefined): boolean {
  if (!log) return false;
  return h.kind === 'counter' ? (log.count ?? 0) >= (h.goal ?? 1) : Boolean(log.done);
}

export interface HabitDayProgress {
  date: string;
  /** Habits due that day. */
  due: number;
  /** Of those, how many were met. */
  met: number;
}

export function habitDayProgress(habits: readonly HabitDayRules[], logOf: HabitLogOf, date: string): HabitDayProgress {
  let due = 0;
  let met = 0;
  for (const h of habits) {
    if (!habitDueOn(h, date)) continue;
    due++;
    if (habitMet(h, logOf(h.id, date))) met++;
  }
  return { date, due, met };
}

/** The seven days of `today`'s week, starting on `weekStart` (0=Mon … 6=Sun). */
export function weekOf(today: string, weekStart: number): string[] {
  const back = (mondayFirstDow(today) - weekStart + 7) % 7;
  return Array.from({ length: 7 }, (_, i) => shiftDay(today, i - back));
}

export type HabitDayState =
  /** After today. */
  | 'future'
  /** Nothing was due. */
  | 'free'
  /** Every habit due was met. */
  | 'complete'
  /** Some, not all. */
  | 'partial'
  /** None met (today: none yet). */
  | 'empty';

export function habitDayState(p: HabitDayProgress, today: string): HabitDayState {
  if (p.date > today) return 'future';
  if (p.due === 0) return 'free';
  if (p.met >= p.due) return 'complete';
  return p.met > 0 ? 'partial' : 'empty';
}

/**
 * Days in a row where every habit due was met, up to yesterday. Days with
 * nothing due neither break it nor add to it, like a Mon/Wed/Fri habit's
 * Tuesday. Only reads past days, so a client can keep it while today changes
 * (a running clock re-renders every second) and add today on top.
 */
export function perfectDayStreakBefore(habits: readonly HabitDayRules[], logOf: HabitLogOf, today: string, maxDays = 3650): number {
  if (habits.length === 0) return 0;
  // Nothing is due before the first habit existed: stop there instead of walking ten years.
  const known = habits.map((h) => h.createdOn).filter((d): d is string => Boolean(d));
  const earliest = known.length === habits.length ? known.reduce((a, b) => (a < b ? a : b)) : null;
  let streak = 0;
  for (let i = 1; i < maxDays; i++) {
    const date = shiftDay(today, -i);
    if (earliest && date < earliest) break;
    const p = habitDayProgress(habits, logOf, date);
    if (p.due === 0) {
      // A schedule gap (a Mon/Wed/Fri habit's Tuesday) carries the streak; a
      // stretch with no habit at all (between one that ended and a new one) ends it.
      if (habits.some((h) => habitActiveOn(h, date))) continue;
      break;
    }
    if (p.met < p.due) break;
    streak++;
  }
  return streak;
}

/** Whether every habit due today is met (and something was). */
export function dayComplete(p: HabitDayProgress): boolean {
  return p.due > 0 && p.met >= p.due;
}

/**
 * Days in a row where every habit due was met, back from today. Today counts
 * once it's complete; until then the streak is the one up to yesterday, so it
 * doesn't read as broken all morning.
 */
export function perfectDayStreak(habits: readonly HabitDayRules[], logOf: HabitLogOf, today: string, maxDays = 3650): number {
  return perfectDayStreakBefore(habits, logOf, today, maxDays) + (dayComplete(habitDayProgress(habits, logOf, today)) ? 1 : 0);
}

/**
 * The rules of an archived habit: archiving ends it the day before, so past
 * days keep counting it (archiving a habit you missed doesn't turn those days
 * green) and the day it was put away doesn't ask for it.
 *
 * Only the latest archive time is stored, so a habit brought back counts as
 * due through the time it was put away: those days read as missed. Keeping
 * them would need the archived periods recorded, which the data doesn't have.
 */
export function archivedHabitRules(h: HabitDayRules, archivedOn: string | null | undefined): HabitDayRules {
  if (!archivedOn) return h;
  const last = shiftDay(archivedOn, -1);
  return { ...h, endDate: h.endDate && h.endDate < last ? h.endDate : last };
}
