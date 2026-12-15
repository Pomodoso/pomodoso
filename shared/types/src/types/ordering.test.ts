import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applySavedOrder,
  applySavedTodayOrder,
  applyStatusPlacement,
  insertSavedTodayTask,
  insertTodayTask,
  reorderSubset,
  statusPlacement,
} from './ordering.ts';

// ─── applySavedOrder ──────────────────────────────────────────────────────────

test('applySavedOrder follows the saved order', () => {
  assert.deepEqual(applySavedOrder(['a', 'b', 'c'], ['c', 'a', 'b']), ['c', 'a', 'b']);
});

test('applySavedOrder drops saved ids that no longer exist', () => {
  // 'gone' was deleted on another device — it must not hold a slot.
  assert.deepEqual(applySavedOrder(['a', 'b'], ['gone', 'b', 'a']), ['b', 'a']);
});

test('applySavedOrder appends ids the saved order has never seen', () => {
  // 'new' arrived from another device. Filtering it out would make a real
  // task look deleted, which is the bug this half exists to prevent.
  assert.deepEqual(applySavedOrder(['a', 'new', 'b'], ['b', 'a']), ['b', 'a', 'new']);
});

test('applySavedOrder keeps the natural order among unseen ids', () => {
  assert.deepEqual(applySavedOrder(['x', 'y', 'a'], ['a']), ['a', 'x', 'y']);
});

test('applySavedOrder with no saved order is the identity', () => {
  assert.deepEqual(applySavedOrder(['a', 'b', 'c'], []), ['a', 'b', 'c']);
});

// ─── reorderSubset ────────────────────────────────────────────────────────────

test('reorderSubset leaves hidden items where they were', () => {
  // Only a, c and e are on screen; b and d are filtered out. Swapping a and e
  // must not move b or d off their own indexes.
  const full = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(reorderSubset(full, ['e', 'c', 'a']), ['e', 'b', 'c', 'd', 'a']);
});

test('reorderSubset over the whole list is a plain reorder', () => {
  assert.deepEqual(reorderSubset(['a', 'b', 'c'], ['c', 'b', 'a']), ['c', 'b', 'a']);
});

test('reorderSubset ignores ids that are not in the full list', () => {
  assert.deepEqual(reorderSubset(['a', 'b'], ['b', 'ghost', 'a']), ['b', 'a']);
});

test('reorderSubset always returns a permutation of the full list', () => {
  const full = ['a', 'b', 'c', 'd'];
  const out = reorderSubset(full, ['d', 'b']);
  assert.deepEqual([...out].sort(), [...full].sort());
  assert.equal(out.length, full.length);
});

test('reorderSubset with an empty subset changes nothing', () => {
  assert.deepEqual(reorderSubset(['a', 'b'], []), ['a', 'b']);
});

test('Today inserts after open tasks and before Done and Cancelled, even after reload', () => {
  const add = (ids: string[], id: string) => insertTodayTask(ids, id, key => key);
  assert.deepEqual(add([], 'a'), ['a']);
  assert.deepEqual(add(['b', 'a'], 'c'), ['b', 'a', 'c']);
  assert.deepEqual(add(['done', 'cancelled'], 'a'), ['a', 'done', 'cancelled']);
  const ids = ['delayed', 'todo', 'in_progress', 'cancelled', 'done'];
  const saved = JSON.stringify(add(ids, 'a'));
  assert.deepEqual(add(JSON.parse(saved), 'b'),
    ['delayed', 'todo', 'in_progress', 'a', 'b', 'cancelled', 'done']);
});

test('All without an applicable Today order preserves interleaved manual positions', () => {
  const ids = ['a', 'done', 'b'];
  for (const saved of [[], ['gone']]) {
    assert.deepEqual(applySavedTodayOrder(ids, saved, key => key), ['a', 'done', 'b']);
    assert.equal(insertSavedTodayTask(ids, saved, 'x', key => key), saved);
  }
});

test('re-adding a task forgets only its old All position across reloads', () => {
  const saved = ['a', 'b', 'done'];
  const workspace = insertTodayTask(['b', 'done'], 'a', key => key);
  const updated = insertSavedTodayTask(['b', 'done'], saved, 'a', key => key);
  assert.deepEqual(updated, ['b', 'a', 'done']);
  assert.deepEqual(insertSavedTodayTask(['b'], ['a'], 'a', key => key), []);
  assert.deepEqual(applySavedTodayOrder(workspace, JSON.parse(JSON.stringify(updated)), key => key),
    ['b', 'a', 'done']);
});

test('All persists consecutive W2 then W1 additions in arrival order across reloads', () => {
  const statusOf = (key: string) => key;
  const w1 = ['a', 'done'];
  const afterX = insertSavedTodayTask(w1, ['a', 'done'], 'x', statusOf);
  const w2 = ['x'];
  const afterY = insertSavedTodayTask([...w1, ...w2], afterX, 'y', statusOf);
  const union = [...insertTodayTask(w1, 'y', statusOf), ...w2];
  assert.deepEqual(union, ['a', 'y', 'done', 'x']);
  assert.deepEqual(applySavedTodayOrder(union, JSON.parse(JSON.stringify(afterY)), statusOf),
    ['a', 'x', 'y', 'done']);
});

test('All respects its manual order when another device adds tasks', () => {
  const ids = ['a', 'x', 'b', 'y', 'done', 'cancelled'];
  assert.deepEqual(applySavedTodayOrder(ids, ['b', 'gone', 'a', 'done'], key => key),
    ['b', 'a', 'x', 'y', 'done', 'cancelled']);
});

test('Today keeps manually interleaved rows in place and does not duplicate a stale id', () => {
  const ids = ['b', 'done', 'a', 'new', 'cancelled'];
  assert.deepEqual(insertTodayTask(ids, 'new', key => key), ['b', 'new', 'done', 'a', 'cancelled']);
  assert.deepEqual(ids, ['b', 'done', 'a', 'new', 'cancelled']);
});

// ─── statusPlacement / applyStatusPlacement ───────────────────────────────────

test('resolved statuses sink, active rises, the rest hold', () => {
  assert.equal(statusPlacement('done'), 'end');
  assert.equal(statusPlacement('cancelled'), 'end');
  assert.equal(statusPlacement('in_progress'), 'start');
  assert.equal(statusPlacement('todo'), 'keep');
  // "not right now" is the one state where the hand-chosen position still wins.
  assert.equal(statusPlacement('delayed'), 'keep');
});

test('completing a task sends it to the end', () => {
  assert.deepEqual(applyStatusPlacement(['a', 'b', 'c'], 'a', 'done'), ['b', 'c', 'a']);
});

test('cancelling a task sends it to the end', () => {
  assert.deepEqual(applyStatusPlacement(['a', 'b', 'c'], 'b', 'cancelled'), ['a', 'c', 'b']);
});

test('starting a task brings it to the front', () => {
  assert.deepEqual(applyStatusPlacement(['a', 'b', 'c'], 'c', 'in_progress'), ['c', 'a', 'b']);
});

test('todo and delayed leave the order untouched', () => {
  const ids = ['a', 'b', 'c'];
  assert.equal(applyStatusPlacement(ids, 'a', 'todo'), ids);
  assert.equal(applyStatusPlacement(ids, 'a', 'delayed'), ids);
});

test('a task already in position returns the same array, so no write happens', () => {
  const ids = ['a', 'b', 'c'];
  assert.equal(applyStatusPlacement(ids, 'c', 'done'), ids);
  assert.equal(applyStatusPlacement(ids, 'a', 'in_progress'), ids);
});

test('a task outside the section is left alone', () => {
  const ids = ['a', 'b'];
  assert.equal(applyStatusPlacement(ids, 'elsewhere', 'done'), ids);
});

test('reopening is not an undo — the task keeps its new place', () => {
  const done = applyStatusPlacement(['a', 'b', 'c'], 'a', 'done');
  assert.deepEqual(done, ['b', 'c', 'a']);
  assert.deepEqual(applyStatusPlacement(done, 'a', 'todo'), ['b', 'c', 'a']);
});
