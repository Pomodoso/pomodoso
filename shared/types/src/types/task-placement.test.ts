import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placementChanges, resolveTaskPlacement, taskPlacementOf, thisWeekTasks } from './task-placement.ts';

const open = { status: 'todo', prioritiesFull: false };

test('keeps the chosen place for an open task with room', () => {
  for (const chosen of ['backlog', 'week', 'today', 'priority'] as const) {
    assert.equal(resolveTaskPlacement(chosen, open), chosen);
  }
});

test('a full or closed priority falls back to Today', () => {
  assert.equal(resolveTaskPlacement('priority', { ...open, prioritiesFull: true }), 'today');
  assert.equal(resolveTaskPlacement('priority', { ...open, status: 'done' }), 'today');
  assert.equal(resolveTaskPlacement('priority', { ...open, status: 'cancelled' }), 'today');
  assert.equal(resolveTaskPlacement('backlog', { ...open, prioritiesFull: true }), 'backlog');
});

test('scheduled and recurring tasks stay out of Today', () => {
  assert.equal(resolveTaskPlacement('today', { ...open, scheduledFor: '2030-01-01' }), 'backlog');
  assert.equal(resolveTaskPlacement('priority', { ...open, recurring: true }), 'backlog');
  assert.equal(resolveTaskPlacement('week', { ...open, scheduledFor: '2030-01-01' }), 'backlog');
});

const placed = { thisWeekAt: '2030-01-01T10:00:00Z', recurring: false, inPriorities: false, inToday: false };

test('a task is in one place only', () => {
  assert.equal(taskPlacementOf(placed), 'week');
  assert.equal(taskPlacementOf({ ...placed, inPriorities: true, inToday: true }), 'priority');
  assert.equal(taskPlacementOf({ ...placed, inToday: true }), 'today');
  assert.equal(taskPlacementOf({ ...placed, recurring: true }), 'backlog');
  assert.equal(taskPlacementOf({ ...placed, scheduledFor: '2030-02-01' }), 'backlog');
  assert.equal(taskPlacementOf({ ...placed, thisWeekAt: null }), 'backlog');
});

test('moving a task sets or clears its This week mark and date', () => {
  const now = '2030-01-02T00:00:00Z';
  assert.deepEqual(placementChanges('week', { scheduledFor: '2030-02-01' }, now), { thisWeekAt: now, scheduledFor: null });
  assert.deepEqual(placementChanges('week', placed, now), {});
  for (const to of ['today', 'priority', 'backlog'] as const) {
    assert.deepEqual(placementChanges(to, placed, now), { thisWeekAt: null });
  }
  assert.deepEqual(placementChanges('today', { scheduledFor: '2030-02-01' }, now), { scheduledFor: null });
  assert.deepEqual(placementChanges('backlog', { scheduledFor: '2030-02-01' }, now), {});
});

test('This week lists open tasks by when they were added, then those resolved today', () => {
  const rows = [
    { id: 'done-today', status: 'done', updatedToday: true, ...placed, thisWeekAt: '1' },
    { id: 'done-before', status: 'done', updatedToday: false, ...placed, thisWeekAt: '2' },
    { id: 'second', status: 'todo', updatedToday: false, ...placed, thisWeekAt: '4' },
    { id: 'first', status: 'in_progress', updatedToday: false, ...placed, thisWeekAt: '3' },
    { id: 'today', status: 'todo', updatedToday: true, ...placed, inToday: true },
  ];
  assert.deepEqual(thisWeekTasks(rows, row => row).map(row => row.id), ['first', 'second', 'done-today']);
});
