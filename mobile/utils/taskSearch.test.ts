import assert from 'node:assert/strict';
import { test } from 'node:test';

import { matchesTask } from './taskSearch.ts';

test('matches title, ticket and project, ignoring case and accents', () => {
  const task = { title: 'Revisión del sync', ticketRef: 'POM-89' };
  assert.ok(matchesTask('revision', task));
  assert.ok(matchesTask('pom-89', task));
  assert.ok(matchesTask('back sync', task, 'Backend'));
  assert.ok(!matchesTask('growth', task, 'Backend'));
  assert.ok(!matchesTask('  ', task));
});
