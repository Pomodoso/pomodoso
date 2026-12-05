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
