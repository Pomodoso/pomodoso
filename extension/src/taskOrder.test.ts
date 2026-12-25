import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ordersWithout } from './taskOrder.ts';

const orders = [
  { wsId: 'a', priorityIds: ['p'], todayIds: ['t'] },
  { wsId: 'b', priorityIds: [], todayIds: ['other'] },
];

test('moving a task between Backlog and This week writes no order', () => {
  assert.deepEqual(ordersWithout(orders, 'waiting'), []);
});

test('only the order holding the task is rewritten', () => {
  assert.deepEqual(ordersWithout(orders, 't'), [{ wsId: 'a', priorityIds: ['p'], todayIds: [] }]);
  assert.deepEqual(ordersWithout(orders, 'p'), [{ wsId: 'a', priorityIds: [], todayIds: ['t'] }]);
});
