import assert from 'node:assert/strict';
import { it } from 'node:test';
import { habitLogId } from './habit-log-id.ts';

it('matches the backend wire format and encodes the date in the key', () => {
  const habit = '12345678-9abc-4def-b012-3456789abcde';
  assert.equal(habitLogId(habit, '2026-06-19'), '12345678-9abc-5def-8012-345620260619');
  assert.equal(habitLogId(habit, '2026-06-20'), '12345678-9abc-5def-8012-345620260620');
});
