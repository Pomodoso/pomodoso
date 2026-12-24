import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTaskPlacement } from './task-placement.ts';

const open = { status: 'todo', prioritiesFull: false };

test('keeps the chosen place for an open task with room', () => {
  for (const chosen of ['backlog', 'today', 'priority'] as const) {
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
});
