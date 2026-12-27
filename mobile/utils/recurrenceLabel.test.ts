import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fromDayLabel, shortOccurrenceLabel, shortRecurrenceLabel } from './recurrenceLabel.ts';

const rule = { startDate: '2026-01-01' };

test('short schedule labels', () => {
  assert.equal(shortRecurrenceLabel({ ...rule, freq: 'weekly', weekdays: [5, 1, 2, 3, 4], time: '09:30' }), 'Weekdays · 9:30');
  assert.equal(shortRecurrenceLabel({ ...rule, freq: 'daily' }), 'Every day');
  assert.equal(shortRecurrenceLabel({ ...rule, freq: 'daily', interval: 3, time: '18:00' }), 'Every 3 days · 18:00');
  assert.equal(shortRecurrenceLabel({ ...rule, freq: 'weekly', weekdays: [0, 6] }), 'Weekends');
  assert.equal(shortRecurrenceLabel({ ...rule, freq: 'weekly', weekdays: [1, 3], interval: 2 }), 'Every 2 weeks · Mon, Wed');
  assert.equal(shortRecurrenceLabel({ ...rule, freq: 'monthly', monthDay: 3 }), 'Monthly · 3rd');
  assert.equal(shortRecurrenceLabel({ ...rule, freq: 'yearly', yearMonth: 12, yearDay: 25 }), 'Yearly · Dec 25');
});

test('a late occurrence names its day, not an ISO date', () => {
  assert.equal(fromDayLabel('2026-12-25', '2026-12-26'), 'from yesterday');
  assert.equal(fromDayLabel('2026-12-25', '2026-12-28'), 'from Fri, Dec 25');
  assert.equal(fromDayLabel('2026-12-25', '2027-01-04'), 'from Fri, Dec 25, 2026');
  assert.equal(shortOccurrenceLabel({ ...rule, freq: 'daily' }, '2026-03-01', '2026-03-01'), 'Every day');
});
