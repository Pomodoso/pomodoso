import assert from 'node:assert/strict';
import { test } from 'node:test';

import { restoreOrder } from './restoreOrder.ts';

test('puts a row back where it was', () => {
  assert.deepEqual(restoreOrder(['a', 'b', 'c'], ['b', 'c', 'a']), ['a', 'b', 'c']);
});

test('keeps what was added or removed since', () => {
  assert.deepEqual(restoreOrder(['a', 'b', 'c'], ['c', 'new', 'a']), ['a', 'c', 'new']);
  assert.deepEqual(restoreOrder(['a', 'b'], ['new', 'b', 'a']), ['new', 'a', 'b']);
});
