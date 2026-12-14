import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskTicketIdChange } from './task-ticket-id.ts';

test('a blur without a Task ID edit never rewrites a synced value', () => {
  assert.equal(taskTicketIdChange(null, 'EMP-3543'), undefined);
  assert.equal(taskTicketIdChange(null, ''), undefined);
  assert.equal(taskTicketIdChange({ original: 'Old', text: ' Old ' }, 'EMP-3543'), undefined);
  assert.equal(taskTicketIdChange({ original: 'Old', text: 'Old' }, ''), undefined);
});

test('a genuine Task ID edit survives sync unless it already matches the saved value', () => {
  assert.equal(taskTicketIdChange({ original: 'Old', text: ' Local edit ' }, 'EMP-3543'), 'Local edit');
  assert.equal(taskTicketIdChange({ original: 'Old', text: ' Local edit ' }, ''), 'Local edit');
  assert.equal(taskTicketIdChange({ original: 'Old', text: ' EMP-3543 ' }, 'EMP-3543'), undefined);
  assert.equal(taskTicketIdChange({ original: 'Old', text: '  ' }, 'EMP-3543'), null);
});
