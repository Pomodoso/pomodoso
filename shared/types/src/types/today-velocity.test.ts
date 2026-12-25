import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { recurringToday } from '../recurrence.ts';
import { resolveTaskStatus } from './task-status.ts';
import { todayVelocity, todayVelocityLabel } from './today-velocity.ts';

const task = (id: string, status = 'todo') => ({ id, status });

describe('todayVelocity', () => {
  test('counts done over everything planned', () => {
    const v = todayVelocity(
      [task('a', 'done'), task('b', 'done'), task('c', 'done'), task('d', 'done'), task('e'), task('f', 'delayed')],
      [],
    );
    assert.deepEqual(v, { done: 4, total: 6, percent: 67 });
    assert.equal(todayVelocityLabel(v!), '4 of 6 completed');
  });

  test('nothing to count is null', () => {
    assert.equal(todayVelocity([], []), null);
    assert.equal(todayVelocity([task('a', 'cancelled')], [{ id: 'r', occurrence: '2026-05-04', resolved: 'cancelled' }]), null);
  });

  test('cancelled counts on neither side', () => {
    assert.deepEqual(
      todayVelocity([task('a', 'done'), task('b', 'cancelled')], [{ id: 'r', occurrence: '2026-05-04', resolved: 'cancelled' }]),
      { done: 1, total: 1, percent: 100 },
    );
  });

  test('a custom status behaves as its base', () => {
    const config = {
      hidden: [],
      custom: [
        { id: 'shipped', label: 'Shipped', base: 'done' as const },
        { id: 'dropped', label: 'Dropped', base: 'cancelled' as const },
        { id: 'review', label: 'In review', base: 'in_progress' as const },
      ],
    };
    const tasks = [
      task('a', resolveTaskStatus('done', 'shipped', config).base),
      task('b', resolveTaskStatus('cancelled', 'dropped', config).base),
      task('c', resolveTaskStatus('in_progress', 'review', config).base),
    ];
    assert.deepEqual(todayVelocity(tasks, []), { done: 1, total: 2, percent: 50 });
  });

  test('a task listed twice counts once, as under All workspaces', () => {
    assert.deepEqual(todayVelocity([task('a', 'done'), task('b'), task('a', 'done')], []), { done: 1, total: 2, percent: 50 });
  });

  test('occurrences count by their own resolution, not the series status', () => {
    const v = todayVelocity(
      [task('r', 'done'), task('a')],
      [
        { id: 'r', occurrence: '2026-05-04', resolved: 'done' },
        { id: 'r', occurrence: '2026-05-05', resolved: null },
      ],
    );
    assert.deepEqual(v, { done: 1, total: 3, percent: 33 });
  });

  test('a resolved occurrence leaves the count when the day changes', () => {
    const day = '2026-05-04';
    const rule = {
      freq: 'daily' as const,
      startDate: day,
      resolutionDay: { date: day, entries: [{ occurrence: day, status: 'done' as const }] },
    };
    const count = (today: string) =>
      todayVelocity([], recurringToday(rule, [day], today, 600).map(row => ({ ...row, id: 'r' })));
    assert.deepEqual(count(day), { done: 1, total: 1, percent: 100 });
    assert.deepEqual(count('2026-05-05'), { done: 0, total: 1, percent: 0 });
  });

  test('100% only when everything is done', () => {
    const tasks = Array.from({ length: 200 }, (_, i) => task(String(i), i === 0 ? 'todo' : 'done'));
    assert.equal(todayVelocity(tasks, [])!.percent, 99);
    assert.equal(todayVelocityLabel(todayVelocity([task('a', 'done')], [])!), 'All 1 completed');
  });
});
