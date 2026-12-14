import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EvalContext, PluginRecord } from './compute.ts';
import { validatePluginData } from './parse.ts';
import { prepareRecordData } from './record-write.ts';

const today = '2028-02-29';
const now = `${today}T12:00:00Z`;
const ctx: EvalContext = { today, now, timeZone: 'UTC', weekStart: 0, installedOn: today, records: [],
  settings: { 'options:books.status': [{ value: 'ready', label: 'Ready' }, { value: 'read', label: 'Read' }] } };
const identity = { collection: 'books', id: '36a5bf01-f337-4023-97cf-d20c4b9546bd', created_at: now };
const taskId = 'a0bc17bd-0dcf-4d86-b1ea-0a0a9c302ce1';
const source = { schema_version: 1, id: 'test-books', name: 'Books', version: '1.0.0',
  collections: [{ key: 'books', kind: 'item', fields: [
    { key: 'name', type: 'text' }, { key: 'status', type: 'select', options: ['ready', 'read', 'old'], user_editable: true, default: 'ready' },
    { key: 'finished_on', type: 'date', optional: true }, { key: 'pages', type: 'number', min: 1, max: 10000, optional: true },
    { key: 'task', type: 'task', optional: true }, { key: 'cover', type: 'image_url', optional: true },
  ] }],
  rules: [{ collection: 'books', when: { status: 'read' }, set: { finished_on: '$today_date' }, only_if_empty: true }],
  views: [{ id: 'main', blocks: [{ type: 'text', text: 'Books' }] }],
};
const parsed = validatePluginData(source);
assert.ok(parsed.ok, JSON.stringify(parsed));
const manifest = parsed.manifest;

test('prepares defaults, validates options, applies rules, and returns links for owner validation', () => {
  const result = prepareRecordData(manifest, ctx, identity, { name: 'Dune', status: 'read', task: taskId });
  assert.deepEqual(result, { ok: true, data: { name: 'Dune', status: 'read', task: taskId, finished_on: today },
    links: [{ field: 'task', id: taskId }] });
  assert.deepEqual(prepareRecordData(manifest, ctx, identity, { name: 'Dune' }), {
    ok: true, data: { name: 'Dune', status: 'ready' }, links: [],
  });
});

test('does not re-run a stamped transition or discard retired keys on a patch', () => {
  const previous: PluginRecord = { ...identity, data: { name: 'Dune', status: 'read', finished_on: '2028-02-28', _position: 5, retired: true } };
  const result = prepareRecordData(manifest, { ...ctx, records: [previous] }, identity, { pages: 500, finished_on: '2028-02-28' }, previous);
  assert.deepEqual(result, { ok: true, data: { ...previous.data, pages: 500 }, links: [] });
  const cleared = prepareRecordData(manifest, ctx, identity, { finished_on: null }, previous);
  assert.ok(cleared.ok);
  assert.equal(cleared.data.finished_on, undefined);
});

test('rejects invalid values, unknown bookkeeping keys, and missing required data', () => {
  const bad = prepareRecordData(manifest, ctx, identity, {
    name: 'Dune', status: 'old', cover: 'http://example.test/cover.png', finished_on: '2027-02-29', pages: Infinity, _position: 0,
  });
  assert.ok(!bad.ok);
  assert.deepEqual(bad.issues.map(i => i.path), ['status', 'cover', 'finished_on', 'pages', '_position']);
  const missing = prepareRecordData(manifest, ctx, identity, { name: ' ' });
  assert.ok(!missing.ok);
  assert.deepEqual(missing.issues.map(i => i.path), ['name']);
});

// ─── resolveSelectInputs ─────────────────────────────────────────────────────

import { resolveSelectInputs } from './record-write.ts';

// Kanban-like scenario: values and labels don't match (the real production case).
// values: todo/doing/done/backlog  labels: Backlog/To do/In progress/Done
const kanbanCtx: EvalContext = { today, now, timeZone: 'UTC', weekStart: 0, installedOn: today, records: [],
  settings: { 'options:card.status': [
    { value: 'todo',    label: 'Backlog' },
    { value: 'doing',   label: 'To do' },
    { value: 'done',    label: 'In progress' },
    { value: 'backlog', label: 'Done' },
  ] } };
const kanbanSource = { schema_version: 1, id: 'kanban', name: 'Kanban', version: '1.0.0',
  collections: [{ key: 'card', kind: 'item', fields: [
    { key: 'title', type: 'text' },
    { key: 'status', type: 'select', options: [
      { value: 'todo', label: 'To do' }, { value: 'doing', label: 'In progress' },
      { value: 'done', label: 'Done' },
    ], user_editable: true, default: 'todo' },
  ] }],
  views: [{ id: 'main', blocks: [{ type: 'text', text: 'x' }] }],
};
const kanbanParsed = validatePluginData(kanbanSource);
assert.ok(kanbanParsed.ok, JSON.stringify(kanbanParsed));
const kanbanManifest = kanbanParsed.manifest;

test('resolveSelectInputs: exact value match passes through unchanged', () => {
  const r = resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: 'todo' });
  assert.deepEqual(r, { ok: true, patch: { status: 'todo' } });
});

test('resolveSelectInputs: unambiguous label is translated to its value (Kanban real-world case)', () => {
  // "Backlog" is the label for value "todo"; no other option shares this label or value.
  assert.deepEqual(resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: 'Backlog' }),
    { ok: true, patch: { status: 'todo' } });
  // case-insensitive, trimmed
  assert.deepEqual(resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: '  to do  ' }),
    { ok: true, patch: { status: 'doing' } });
  // "In progress" is the label for value "done" — unambiguous (no value is "In progress").
  assert.deepEqual(resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: 'In progress' }),
    { ok: true, patch: { status: 'done' } });
});

test('resolveSelectInputs: value-and-label cross-match is rejected (Kanban real case)', () => {
  // values: todo/doing/done/backlog  labels: Backlog/To do/In progress/Done
  //
  // "done" (lowercase) hits value 'done' (In progress) AND the normalised label
  // of 'backlog' (Done→done). Two different options → error ambiguous.
  const r = resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: 'done' });
  assert.ok(!r.ok, 'expected error for cross-match, got ok');
  assert.equal(r.errors[0]!.kind, 'ambiguous');
  assert.equal(r.errors[0]!.field, 'status');
  assert.equal(r.errors[0]!.input, 'done');
  assert.ok(r.errors[0]!.options.some(o => o.value === 'todo' && o.label === 'Backlog'));

  // "Done" (capitalised) does NOT match any value (case-sensitive),
  // only the label of 'backlog' → unambiguous, resolves to 'backlog'.
  assert.deepEqual(resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: 'Done' }),
    { ok: true, patch: { status: 'backlog' } });

  // "in progress" matches label of 'done' only → unambiguous, resolves to 'done'.
  assert.deepEqual(resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: 'in progress' }),
    { ok: true, patch: { status: 'done' } });
});

test('resolveSelectInputs: unrecognised input returns structured error with options', () => {
  const r = resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { status: 'wip' });
  assert.ok(!r.ok);
  assert.equal(r.errors[0]!.kind, 'unknown');
  assert.equal(r.errors[0]!.field, 'status');
  assert.ok(r.errors[0]!.options.some(o => o.value === 'todo' && o.label === 'Backlog'));
});

test('resolveSelectInputs: non-select fields are passed through', () => {
  const r = resolveSelectInputs(kanbanManifest, kanbanCtx, 'card', { title: 'Some task', status: 'Backlog' });
  assert.deepEqual(r, { ok: true, patch: { title: 'Some task', status: 'todo' } });
});
