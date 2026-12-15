import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeOccurrence, pendingFirst, recurringToday, sameRecurrenceSchedule } from './recurrence.ts';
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
  assert.deepEqual(undoA, { recurrence: weekly, completedDates: history });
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
  assert.deepEqual(readExtra(extra, 'recurrence', a.recurrence), weekly);
  assert.deepEqual(readExtra(extra, 'completedDates', a.completedDates), []);
});
