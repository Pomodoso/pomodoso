import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeOccurrence, pendingFirst, recurrenceClock, recurringToday, sameRecurrenceSchedule } from './recurrence.ts';
import type { RecurrenceRule } from './types/index.ts';
import { readExtra, writeExtra, type ExtraBag } from './types/sync-wire.ts';

const monday = '2026-01-05';
const tuesday = '2026-01-06';
const wednesday = '2026-01-07';
const weekly: RecurrenceRule = { freq: 'weekly', startDate: monday, weekdays: [1] };
const daily: RecurrenceRule = { freq: 'daily', startDate: monday, carryOver: false };
const history = ['2025-12-29'];

test('resolve A then cancel B, reload, undo A first and B second without affecting other dates', () => {
  const a = changeOccurrence(weekly, history, tuesday, monday, 'done')!;
  const b = changeOccurrence(daily, [], tuesday, tuesday, 'cancelled')!;
  const reload = (row: typeof a): typeof a => JSON.parse(JSON.stringify(row));
  const rows = (row: typeof a) => recurringToday(row.recurrence, row.completedDates, tuesday);
  assert.deepEqual(rows(reload(a)), [{ occurrence: monday, resolved: 'done' }]);
  assert.deepEqual(rows(reload(b)), [{ occurrence: tuesday, resolved: 'cancelled' }]);
  assert.equal(sameRecurrenceSchedule(a.recurrence, { ...weekly, time: null, interval: 1, carryOver: true }), true);
  assert.equal(sameRecurrenceSchedule(a.recurrence, { ...weekly, weekdays: [3] }), false);
  const undoA = changeOccurrence(a.recurrence, a.completedDates, tuesday, monday, 'undo')!;
  assert.deepEqual(undoA.completedDates, history);
  assert.ok(sameRecurrenceSchedule(undoA.recurrence, weekly));
  assert.deepEqual(undoA.recurrence.resolutionDay?.entries, [{ occurrence: monday, status: 'todo' }]);
  assert.deepEqual([...rows(b), ...rows(undoA)].sort(pendingFirst).map(r => r.resolved), [null, 'cancelled']);
  const undoB = changeOccurrence(b.recurrence, b.completedDates, tuesday, tuesday, 'undo')!;
  assert.deepEqual(undoB, { recurrence: daily, completedDates: [] });
  assert.equal(changeOccurrence(weekly, history, tuesday, monday, 'undo'), null);
});

test('rollover hides Monday resolved Tuesday but retains history and pending carry-over', () => {
  const a = changeOccurrence(weekly, history, tuesday, monday, 'cancelled')!;
  assert.deepEqual(recurringToday(a.recurrence, a.completedDates, wednesday), []);
  assert.equal(changeOccurrence(a.recurrence, a.completedDates, wednesday, monday, 'undo'), null);
  assert.deepEqual(a.completedDates, [...history, monday]);
  assert.deepEqual(recurringToday(weekly, [], wednesday), [{ occurrence: monday, resolved: null }]);
  assert.deepEqual(recurringToday({ ...weekly, carryOver: false }, [], tuesday), []);
  assert.deepEqual(recurringToday({ ...daily, startDate: wednesday }, [], tuesday), []);
  assert.equal(changeOccurrence(daily, [], wednesday, tuesday, 'done'), null);
  assert.deepEqual(recurringToday(daily, [tuesday], wednesday), [{ occurrence: wednesday, resolved: null }]);
  assert.deepEqual(recurringToday(weekly, [monday], tuesday), []);
});

test('a timed series can have two distinct resolutions today; each is reversible', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${tuesday}T08:59:00`).getTime() });
  const rule = { ...daily, time: '09:00', carryOver: true };
  const early = changeOccurrence(rule, [], tuesday, monday, 'done')!;
  assert.deepEqual(recurringToday(early.recurrence, early.completedDates, tuesday), [{ occurrence: monday, resolved: 'done' }]);
  t.mock.timers.tick(60_000);
  const both = changeOccurrence(early.recurrence, early.completedDates, tuesday, tuesday, 'cancelled')!;
  assert.equal(recurringToday(both.recurrence, both.completedDates, tuesday).length, 2);
  const reopened = changeOccurrence(both.recurrence, both.completedDates, tuesday, monday, 'undo')!;
  assert.deepEqual(reopened.completedDates, [tuesday]);
  assert.deepEqual(recurringToday(reopened.recurrence, reopened.completedDates, tuesday).sort(pendingFirst), [
    { occurrence: monday, resolved: null }, { occurrence: tuesday, resolved: 'cancelled' },
  ]);
});

test('same-day Undo persists the active occurrence once across later due times and writes', () => {
  const rule = { ...daily, time: '09:00', carryOver: true };
  const done = changeOccurrence(rule, [], monday, monday, 'done', 600)!;
  const undo = changeOccurrence(done.recurrence, done.completedDates, monday, monday, 'undo', 605)!;
  const pending = { occurrence: monday, resolved: null };
  assert.deepEqual(recurringToday(undo.recurrence, [], monday, 605), [pending]);
  assert.deepEqual(recurringToday(undo.recurrence, [], tuesday, 545), [{ occurrence: tuesday, resolved: null }, pending]);
  const next = changeOccurrence(undo.recurrence, [], tuesday, tuesday, 'done', 545)!;
  assert.deepEqual(recurringToday(JSON.parse(JSON.stringify(next.recurrence)), next.completedDates, wednesday, 545),
    [{ occurrence: wednesday, resolved: null }, pending]);
  const close = changeOccurrence(next.recurrence, next.completedDates, wednesday, monday, 'cancelled', 546)!;
  assert.deepEqual(close.completedDates, [tuesday, monday]);
  assert.deepEqual(close.recurrence.resolutionDay?.entries, [{ occurrence: monday, status: 'cancelled' }]);
});

test('reopened Monday survives midnight, reload and later resolutions of the same series', () => {
  const rule = { ...daily, time: '09:00', carryOver: true };
  const a = changeOccurrence(rule, [], tuesday, monday, 'done', 539)!;
  const b = changeOccurrence(a.recurrence, a.completedDates, tuesday, tuesday, 'cancelled', 540)!;
  const undo = changeOccurrence(b.recurrence, b.completedDates, tuesday, monday, 'undo', 541)!;
  const pending = { occurrence: monday, resolved: null };
  assert.deepEqual(recurringToday(JSON.parse(JSON.stringify(undo.recurrence)), undo.completedDates, wednesday, 480), [pending]);
  const c = changeOccurrence(undo.recurrence, undo.completedDates, wednesday, wednesday, 'done', 540)!;
  assert.deepEqual(recurringToday(c.recurrence, c.completedDates, '2026-01-08', 480), [pending]);
  const done = changeOccurrence(c.recurrence, c.completedDates, '2026-01-08', monday, 'done', 480)!;
  assert.deepEqual(done.completedDates, [tuesday, wednesday, monday]);
  assert.deepEqual(recurringToday(done.recurrence, done.completedDates, '2026-01-08', 480), [{ occurrence: monday, resolved: 'done' }]);
});

test('a pinned segment can finish the carried row after the next due time without targeting the new row', () => {
  const rule = { ...daily, time: '09:00', carryOver: true };
  assert.deepEqual(recurringToday(rule, [], tuesday, 535, monday), [{ occurrence: monday, resolved: null }]);
  assert.equal(changeOccurrence(rule, [], tuesday, monday, 'done', 545), null);
  assert.equal(changeOccurrence({ ...rule, carryOver: false }, [], tuesday, monday, 'done', 545, monday), null);
  const other = changeOccurrence(rule, [], tuesday, tuesday, 'cancelled', 545, monday)!;
  assert.deepEqual(other.recurrence.resolutionDay?.entries, [{ occurrence: tuesday, status: 'cancelled' }]);
  const finished = changeOccurrence(rule, [], tuesday, monday, 'done', 545, monday)!;
  assert.deepEqual(finished.completedDates, [monday]);
  assert.deepEqual(recurringToday(finished.recurrence, finished.completedDates, tuesday, 545), [
    { occurrence: tuesday, resolved: null }, { occurrence: monday, resolved: 'done' },
  ]);
});

test('the same instant uses the Pomodoso zone for both day and due minute', () => {
  const now = new Date('2026-01-06T00:30:00Z');
  const tokyo = recurrenceClock(now, 'Asia/Tokyo');
  const la = recurrenceClock(now, 'America/Los_Angeles');
  assert.deepEqual(tokyo, { today: tuesday, minutes: 570 });
  assert.deepEqual(la, { today: monday, minutes: 990 });
  const rule = { ...daily, time: '10:00' };
  assert.deepEqual(recurringToday(rule, [], tokyo.today, tokyo.minutes), []);
  assert.equal(changeOccurrence(rule, [], tokyo.today, tuesday, 'done', tokyo.minutes), null);
  assert.deepEqual(changeOccurrence(rule, [], la.today, monday, 'done', la.minutes)?.completedDates, [monday]);
});

test('resolution survives sync extra, SQLite JSON columns and backup; undo round-trips empty dates', () => {
  const a = changeOccurrence(weekly, [], tuesday, monday, 'cancelled')!;
  const extra: ExtraBag = {};
  writeExtra(extra, 'recurrence', a.recurrence);
  writeExtra(extra, 'completedDates', a.completedDates);
  const mobile = { recurrence: JSON.stringify(extra.recurrence), completedDates: JSON.stringify(extra.completedDates) };
  const restored = JSON.parse(JSON.stringify(mobile));
  const undo = changeOccurrence(JSON.parse(restored.recurrence), JSON.parse(restored.completedDates), tuesday, monday, 'undo')!;
  writeExtra(extra, 'recurrence', undo.recurrence);
  writeExtra(extra, 'completedDates', undo.completedDates);
  assert.deepEqual(readExtra(extra, 'recurrence', a.recurrence), undo.recurrence);
  assert.deepEqual(undo.recurrence.resolutionDay?.entries, [{ occurrence: monday, status: 'todo' }]);
  assert.deepEqual(readExtra(extra, 'completedDates', a.completedDates), []);
});
