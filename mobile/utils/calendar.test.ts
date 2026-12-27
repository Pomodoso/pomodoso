import assert from 'node:assert/strict';
import { test } from 'node:test';

import { monthGrid, shiftMonth } from './calendar.ts';

test('shiftMonth crosses years', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-03', -12), '2025-03');
});

test('monthGrid follows the week start', () => {
  // December 2026 starts on a Tuesday.
  assert.deepEqual(monthGrid('2026-12', 0)[0]!.slice(0, 2), [null, '2026-12-01']);
  assert.deepEqual(monthGrid('2026-12', 6)[0]!.slice(0, 3), [null, null, '2026-12-01']);
  assert.equal(monthGrid('2026-12', 1)[0]![0], '2026-12-01');
});

test('monthGrid holds every day once, in full weeks', () => {
  const days = monthGrid('2028-02', 0).flat().filter(Boolean);
  assert.equal(days.length, 29);
  assert.equal(days.at(-1), '2028-02-29');
  assert.ok(monthGrid('2028-02', 0).every(week => week.length === 7));
});
