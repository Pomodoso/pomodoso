import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admitAgentSync, hasReplaceableSyncContent, pullEntities, pushEntities } from './sync.ts';

const DEVICE = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const RECEIPT = '00000000-0000-4000-8000-000000000003';

function fixture(phase, device = DEVICE) {
  const calls = [];
  return {
    calls,
    client: {
      async get(path) {
        calls.push(['GET', path]);
        return { phase, device_id: device, sync_epoch: 0 };
      },
      async post(path, body) { calls.push(['POST', path, body]); },
      async fetch(path, options) { calls.push([options.method, path, options.headers]); },
    },
  };
}

test('adds a device header to limited sync without changing the existing Pro requests', async () => {
  const { calls, client } = fixture('active');
  await pullEntities(client, undefined, DEVICE);
  await pushEntities(client, { entities: [] }, DEVICE);
  await pullEntities(client);
  await pushEntities(client, { entities: [] });
  assert.deepEqual(calls, [
    ['GET', '/sync/pull', { 'x-pomodoso-device': DEVICE }],
    ['POST', '/sync/push', { 'x-pomodoso-device': DEVICE }],
    ['GET', '/sync/pull'],
    ['POST', '/sync/push', { entities: [] }],
  ]);
});

test('never acknowledges a failed final pull, then acknowledges only after a successful retry', async () => {
  const { calls, client } = fixture('draining');
  await assert.rejects(admitAgentSync(client, DEVICE, async () => { throw new Error('device storage unavailable'); }));
  assert.deepEqual(calls, [['GET', '/agents/sync']]);
  const proceed = await admitAgentSync(client, DEVICE, async () => {
    calls.push(['persist']);
    return { entities: [], drain_receipt: RECEIPT };
  });
  assert.equal(proceed, false);
  assert.deepEqual(calls.slice(1), [
    ['GET', '/agents/sync'], ['persist'],
    ['POST', '/agents/sync/drain', { device_id: DEVICE, receipt: RECEIPT }],
  ]);
});

test('returns no replacement for empty accounts, metadata, tombstones, or a drain', () => {
  const server_time = '2026-12-03T00:00:00Z';
  const workspace = { table: 'workspace', id: 'ws', deleted_at: null, data: {} };
  const setting = { table: 'user_setting', id: 'pref', deleted_at: null, data: {} };
  const task = { table: 'task', id: 'task', deleted_at: null, data: { workspace_id: 'ws', title: 'Focus' } };
  for (const entities of [[], [workspace], [workspace, setting], [task], [workspace, { ...task, deleted_at: server_time }]]) {
    assert.equal(hasReplaceableSyncContent({ entities, server_time }), false);
  }
  assert.equal(hasReplaceableSyncContent({ entities: [workspace, task], server_time }), true);
  assert.equal(hasReplaceableSyncContent({ entities: [workspace, task], server_time, drain_receipt: RECEIPT }), false);
  assert.equal(hasReplaceableSyncContent({ entities: [workspace, task], server_time: 'unknown' }), false);
});

test('never writes or pulls from a closed grant or another device’s slot', async () => {
  const noPull = async () => assert.fail('unexpected pull');
  assert.equal(await admitAgentSync(fixture('off').client, DEVICE, noPull), false);
  assert.equal(await admitAgentSync(fixture('active').client, DEVICE, noPull), true);
  await assert.rejects(admitAgentSync(fixture('active', OTHER).client, DEVICE, noPull), { status: 403, message: 'device_limit' });
  await assert.rejects(admitAgentSync(fixture('draining', OTHER).client, DEVICE, noPull), { status: 403, message: 'agent_sync_draining' });
});
