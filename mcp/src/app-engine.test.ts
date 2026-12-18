import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { dailyRecordId, validatePluginData } from '@pomodoso/types/plugins';
import { APP_ENGINE_INPUT_BYTES, runAppEngine } from './app-engine.ts';

const app_id = '1199985f-08cf-4e8d-aec2-d7c8ccb0531a';
const today = '2028-02-29';
const now = `${today}T10:00:00Z`;
const id = dailyRecordId(app_id, 'checks', today);
const child = 'ac721479-6d3e-4d01-a8e3-d94b20ab5641';
const parent = 'a0bc17bd-0dcf-4d86-b1ea-0a0a9c302ce1';
const item = { id, collection: 'checks', day: today, created_at: now };
const token = { status: true };
const snapshot = { app_id, slug: 'daily-check', manifest: { schema_version: 1, id: 'daily-check', name: 'Daily Check', version: '1.0.0',
  collections: [
    { key: 'checks', kind: 'daily', fields: [{ key: 'status', type: 'boolean' }] },
    { key: 'folders', kind: 'item', fields: [{ key: 'name', type: 'text' }] },
    { key: 'notes', kind: 'item', fields: [{ key: 'folder', type: 'ref', collection: 'folders' }] },
  ],
  computed: { check_count: { count: 'checks' } },
  views: [{ id: 'main', blocks: [{ type: 'text', text: 'Does not render' }] }],
}, context: { today, now, timeZone: 'UTC', weekStart: 0, installedOn: today,
  records: [{ ...item, data: token }, { id: parent, collection: 'folders', created_at: now, data: { name: 'Folder' } },
    { id: child, collection: 'notes', created_at: now, data: { folder: parent } }] } };

test('standalone app engine validates record identity and uses shared data rules', () => {
  const parsed = validatePluginData(snapshot.manifest);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const op = { type: 'write', identity: item, patch: token };
  assert.deepEqual(runAppEngine({ ...snapshot, operation: op }), { ok: true, data: token, links: [] });
  assert.deepEqual(runAppEngine({ ...snapshot, operation: { ...op, identity: { ...item, id: child } } }),
    { ok: false, code: 'invalid_record_identity' });
  assert.deepEqual(runAppEngine({ ...snapshot, manifest: {}, operation: op }), { ok: false, code: 'unsupported_manifest' });
});

test('computes selected values and resolves delete cascades from the stored context', () => {
  assert.deepEqual(runAppEngine({ ...snapshot, operation: { type: 'values', keys: ['check_count'] } }),
    { ok: true, values: { check_count: 1 } });
  assert.deepEqual(runAppEngine({ ...snapshot, operation: { type: 'delete', id: parent } }), { ok: true, ids: [parent, child] });
});

test('bundled process takes only a bounded JSON input and emits structured output', () => {
  const invoke = (input: string) => {
    const child = spawnSync(process.execPath, ['dist/app-engine.cjs'], { encoding: 'utf8', input, timeout: 5000 });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stderr, '');
    return JSON.parse(child.stdout) as unknown;
  };
  assert.deepEqual(invoke(JSON.stringify({ ...snapshot, operation: { type: 'values', keys: ['check_count'] } })),
    { ok: true, values: { check_count: 1 } });
  assert.deepEqual(invoke('{invalid'), { ok: false, code: 'invalid_snapshot' });
  assert.deepEqual(invoke(' '.repeat(APP_ENGINE_INPUT_BYTES + 1)), { ok: false, code: 'snapshot_too_large' });
});

// ─── label-to-value resolution in write operations ───────────────────────────

const kanbanAppId = '550e8400-e29b-41d4-a716-446655440001';
const cardId = crypto.randomUUID();
const kanbanToday = '2028-01-15';
const kanbanNow = `${kanbanToday}T10:00:00Z`;
// User renamed labels: todo→Backlog, doing→To do, done→In progress, backlog→Done
const kanbanSettings = { 'options:card.status': [
  { value: 'todo',    label: 'Backlog' },
  { value: 'doing',   label: 'To do' },
  { value: 'done',    label: 'In progress' },
  { value: 'backlog', label: 'Done' },
] };
const kanbanSnapshot = {
  app_id: kanbanAppId,
  slug: 'kanban',
  manifest: {
    schema_version: 1, id: 'kanban', name: 'Kanban', version: '1.1.0',
    collections: [
      { key: 'board', kind: 'item', fields: [{ key: 'title', type: 'text' }] },
      { key: 'card', kind: 'item', fields: [
        { key: 'title', type: 'text' },
        { key: 'status', type: 'select', options: [
          { value: 'todo', label: 'To do' }, { value: 'doing', label: 'In progress' },
          { value: 'done', label: 'Done' },
        ], user_editable: true, default: 'todo' },
      ] },
    ],
    views: [{ id: 'main', blocks: [{ type: 'text', text: 'x' }] }],
  },
  context: {
    today: kanbanToday, now: kanbanNow, timeZone: 'UTC', weekStart: 0,
    installedOn: kanbanToday, settings: kanbanSettings, records: [],
  },
};

test('app engine write: accepts label as select value and stores canonical value', () => {
  const op = { type: 'write', identity: { id: cardId, collection: 'card', created_at: kanbanNow }, patch: { title: 'Fix bug', status: 'Backlog' } };
  const result = runAppEngine({ ...kanbanSnapshot, operation: op }) as Record<string, unknown>;
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual((result.data as Record<string, unknown>).status, 'todo');
});

test('app engine write: accepts exact value regardless of label mismatch', () => {
  const op = { type: 'write', identity: { id: cardId, collection: 'card', created_at: kanbanNow }, patch: { title: 'Task', status: 'todo' } };
  const result = runAppEngine({ ...kanbanSnapshot, operation: op }) as Record<string, unknown>;
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual((result.data as Record<string, unknown>).status, 'todo');
});

test('app engine write: rejects unrecognised label with structured error (unknown_select_option)', () => {
  const op = { type: 'write', identity: { id: cardId, collection: 'card', created_at: kanbanNow }, patch: { title: 'Task', status: 'wip' } };
  const result = runAppEngine({ ...kanbanSnapshot, operation: op }) as Record<string, unknown>;
  assert.ok(!result.ok);
  assert.equal(result.code, 'unknown_select_option');
  assert.equal(result.field, 'status');
  assert.equal(result.input, 'wip');
  const opts = result.options as Array<{ value: string; label: string }>;
  assert.ok(opts.some(o => o.value === 'todo' && o.label === 'Backlog'));
});

test('app engine write: exact values win even when another option has that label', () => {
  for (const status of ['done', 'backlog']) {
    const operation = { type: 'write', identity: { id: cardId, collection: 'card', created_at: kanbanNow }, patch: { title: 'Task', status } };
    const result = runAppEngine({ ...kanbanSnapshot, operation }) as Record<string, unknown>;
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal((result.data as Record<string, unknown>).status, status);
  }
});

test('app engine write: duplicate labels without an exact id are ambiguous', () => {
  const options = [{ value: 'todo', label: 'Next' }, { value: 'doing', label: 'NEXT' }];
  const context = { ...kanbanSnapshot.context, settings: { 'options:card.status': options } };
  const operation = { type: 'write', identity: { id: cardId, collection: 'card', created_at: kanbanNow }, patch: { title: 'Task', status: 'next' } };
  assert.deepEqual(runAppEngine({ ...kanbanSnapshot, context, operation }), {
    ok: false, code: 'ambiguous_select_option', field: 'status', input: 'next', options,
  });
});

test('app engine write: move one card around corrected columns by value and label', () => {
  const options = [
    { value: 'backlog', label: 'Backlog' }, { value: 'todo', label: 'To do' },
    { value: 'doing', label: 'In progress' }, { value: 'done', label: 'Done' },
  ];
  const identity = { id: cardId, collection: 'card', created_at: kanbanNow };
  let previous = { ...identity, data: { title: 'Task', status: 'todo' } };
  for (const key of ['value', 'label'] as const) {
    for (const option of [...options.slice(2), ...options.slice(0, 2)]) {
      const context = { ...kanbanSnapshot.context, settings: { 'options:card.status': options }, records: [previous] };
      const operation = { type: 'write', identity, previous, patch: { status: option[key] } };
      const result = runAppEngine({ ...kanbanSnapshot, context, operation }) as Record<string, unknown>;
      assert.ok(result.ok, JSON.stringify(result));
      assert.deepEqual(result.data, { title: 'Task', status: option.value });
      previous = { ...identity, data: result.data };
    }
  }
});

test('app engine write: "Done" (capitalised) resolves unambiguously to value backlog', () => {
  // "Done" does not match any value (case-sensitive), only the label of 'backlog' → OK.
  const op = { type: 'write', identity: { id: cardId, collection: 'card', created_at: kanbanNow }, patch: { title: 'Task', status: 'Done' } };
  const result = runAppEngine({ ...kanbanSnapshot, operation: op }) as Record<string, unknown>;
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal((result.data as Record<string, unknown>).status, 'backlog');
});
