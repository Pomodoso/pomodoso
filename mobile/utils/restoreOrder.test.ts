import assert from 'node:assert/strict';
import { test } from 'node:test';

import { restorePosition } from './restoreOrder.ts';

// Completing "a" sent it from the top to the end.
const before = ['a', 'b', 'c', 'd'];

test('puts the row back where it was', () => {
  assert.deepEqual(restorePosition(before, ['b', 'c', 'd', 'a'], 'a'), before);
  assert.deepEqual(restorePosition(before, ['a', 'c', 'd', 'b'], 'b'), before);
});

test('keeps a manual drag made meanwhile', () => {
  assert.deepEqual(restorePosition(before, ['d', 'b', 'c', 'a'], 'a'), ['d', 'a', 'b', 'c']);
  assert.deepEqual(restorePosition(before, ['c', 'd', 'a', 'b'], 'b'), ['c', 'd', 'a', 'b']);
});

test('keeps a task added meanwhile where it is', () => {
  assert.deepEqual(restorePosition(before, ['b', 'new', 'c', 'd', 'a'], 'a'), ['a', 'b', 'new', 'c', 'd']);
  assert.deepEqual(restorePosition(before, ['a', 'new', 'c', 'd', 'b'], 'b'), ['a', 'b', 'new', 'c', 'd']);
});

test('keeps an order that arrived by sync', () => {
  assert.deepEqual(restorePosition(before, ['d', 'c', 'a', 'b'], 'b'), ['d', 'c', 'a', 'b']);
  assert.deepEqual(restorePosition(before, ['d', 'c', 'b', 'a'], 'b'), ['d', 'c', 'a', 'b']);
});

test('skips neighbours that are gone', () => {
  assert.deepEqual(restorePosition(before, ['c', 'd', 'b'], 'b'), ['b', 'c', 'd']);
  assert.deepEqual(restorePosition(before, ['d', 'a', 'c'], 'c'), ['d', 'a', 'c']);
});

test('hands back the same list when there is nothing to write', () => {
  const now = ['a', 'b', 'c'];
  assert.equal(restorePosition(['a', 'b', 'c'], now, 'b'), now);
  assert.equal(restorePosition(['b'], now, 'b'), now);
  assert.equal(restorePosition(['x', 'a'], now, 'x'), now);
});
