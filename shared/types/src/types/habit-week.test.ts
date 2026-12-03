import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shiftDay,
  habitDayProgress,
  habitDayState,
  archivedHabitRules,
  habitDueOn,
  perfectDayStreak,
  perfectDayStreakBefore,
  weekOf,
  type HabitDayLog,
  type HabitDayRules,
} from './habit-week.ts';

const water: HabitDayRules = { id: 'w', kind: 'counter', goal: 8, days: [], createdOn: '2026-11-01' };
const read: HabitDayRules = { id: 'r', kind: 'boolean', days: [], createdOn: '2026-11-01' };
// Mon, Wed, Fri.
const gym: HabitDayRules = { id: 'g', kind: 'boolean', days: [0, 2, 4], createdOn: '2026-11-01' };

function logs(entries: Record<string, HabitDayLog>) {
  return (id: string, date: string) => entries[`${id}@${date}`];
}

test('a week starts on the chosen day', () => {
  // 2026-11-25 is a Wednesday.
  assert.deepEqual(weekOf('2026-11-25', 0), ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
  assert.equal(weekOf('2026-11-25', 6)[0], '2026-11-22');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
});

test('due follows the schedule, the creation day and the end date', () => {
  assert.equal(habitDueOn(gym, '2026-11-25'), true); // Wed
  assert.equal(habitDueOn(gym, '2026-11-24'), false); // Tue
  assert.equal(habitDueOn(read, '2026-10-31'), false);
  assert.equal(habitDueOn({ ...read, endDate: '2026-11-20' }, '2026-11-21'), false);
});

test("a day's progress counts what was due and what was met", () => {
  const of = logs({ 'w@2026-11-24': { count: 8 }, 'r@2026-11-24': { done: false } });
  const p = habitDayProgress([water, read, gym], of, '2026-11-24');
  assert.deepEqual(p, { date: '2026-11-24', due: 2, met: 1 });
  assert.equal(habitDayState(p, '2026-11-25'), 'partial');
  assert.equal(habitDayState({ ...p, met: 2 }, '2026-11-25'), 'complete');
  assert.equal(habitDayState({ ...p, met: 0 }, '2026-11-25'), 'empty');
  assert.equal(habitDayState({ date: '2026-11-26', due: 2, met: 0 }, '2026-11-25'), 'future');
  assert.equal(habitDayState({ date: '2026-11-24', due: 0, met: 0 }, '2026-11-25'), 'free');
});

test('the streak counts perfect days, today once complete, and skips days with nothing due', () => {
  const habits = [read, gym];
  const entries: Record<string, HabitDayLog> = {};
  // Mon 23 → Wed 25 all done (gym due Mon and Wed only).
  for (const d of ['2026-11-23', '2026-11-24']) entries[`r@${d}`] = { done: true };
  entries['g@2026-11-23'] = { done: true };
  const of = logs(entries);
  // Today (Wed) not done yet: the streak is up to yesterday.
  assert.equal(perfectDayStreak(habits, of, '2026-11-25'), 2);
  entries['r@2026-11-25'] = { done: true };
  entries['g@2026-11-25'] = { done: true };
  assert.equal(perfectDayStreak(habits, of, '2026-11-25'), 3);
  // A gym-only schedule: Tuesday has nothing due and doesn't break it.
  assert.equal(perfectDayStreak([gym], of, '2026-11-25'), 2);
});

test('no habits, no streak', () => {
  assert.equal(perfectDayStreak([], () => undefined, '2026-11-25'), 0);
});

test('the streak up to yesterday ignores today', () => {
  const of = logs({ 'r@2026-11-24': { done: true }, 'r@2026-11-25': { done: true } });
  assert.equal(perfectDayStreakBefore([read], of, '2026-11-25'), 1);
  assert.equal(perfectDayStreak([read], of, '2026-11-25'), 2);
});

test('an archived habit ends the day before it was archived', () => {
  assert.equal(archivedHabitRules(read, '2026-11-25').endDate, '2026-11-24');
  assert.equal(archivedHabitRules({ ...read, endDate: '2026-11-10' }, '2026-11-25').endDate, '2026-11-10');
  assert.equal(archivedHabitRules(read, null), read);
  // Missed while active: still a missed day after archiving.
  const of = logs({ 'w@2026-11-24': { count: 8 } });
  assert.equal(perfectDayStreakBefore([water, archivedHabitRules(read, '2026-11-25')], of, '2026-11-25'), 0);
});

test('a stretch with no habit at all ends the streak', () => {
  // A ran Nov 1–10, all done; B starts Nov 20.
  const a: HabitDayRules = { id: 'a', kind: 'boolean', days: [], createdOn: '2026-11-01', endDate: '2026-11-10' };
  const b: HabitDayRules = { id: 'b', kind: 'boolean', days: [], createdOn: '2026-11-20' };
  const entries: Record<string, HabitDayLog> = {};
  for (let d = 1; d <= 10; d++) entries[`a@2026-11-${String(d).padStart(2, '0')}`] = { done: true };
  entries['b@2026-11-20'] = { done: true };
  assert.equal(perfectDayStreak([a, b], logs(entries), '2026-11-20'), 1);
  assert.equal(perfectDayStreakBefore([a, b], logs(entries), '2026-11-20'), 0);
});
