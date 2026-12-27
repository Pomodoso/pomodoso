// What an app update asks before writing: is what other devices wrote here?
import '../test-support/register.ts';

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const { server } = await import('../test-support/native.ts');
const { catchUp } = await import('@/utils/pluginCatchUp');
const { getSyncMode, recordSyncEntitlement } = await import('@/utils/syncChoice');
const { ApiError } = await import('@pomodoso/api');

beforeEach(() => {
  Object.assign(server, { userId: 'a', syncs: 0, asked: 0, onMe: undefined, sync: async () => 'synced', features: { sync: false, agent_sync: false } });
  recordSyncEntitlement('off');
});

test('sync off: nothing to wait for', async () => {
  assert.equal(await catchUp(), true);
  assert.equal(server.syncs, 0);
});

test('a plan not known yet is asked, and syncs if it includes it', async () => {
  server.features = { sync: true, agent_sync: false };
  assert.equal(await catchUp(), true);
  assert.equal(server.asked, 1);
  assert.equal(server.syncs, 1);
  assert.equal(getSyncMode(), 'full');
});

test('the account changing while asking discards the answer', async () => {
  server.features = { sync: true, agent_sync: false };
  server.onMe = () => (server.userId = 'b');
  assert.equal(await catchUp(), false);
  assert.equal(getSyncMode(), 'off');
  assert.equal(server.syncs, 0);
});

test('a pending merge-or-replace question, or a failed sync, holds the update', async () => {
  recordSyncEntitlement('full');
  server.sync = async () => 'waiting';
  assert.equal(await catchUp(), false);
  server.sync = async () => {
    throw new TypeError('offline');
  };
  assert.equal(await catchUp(), false);
});

test('an agent mirror held by another device means this one does not sync', async () => {
  recordSyncEntitlement('agent');
  for (const message of ['device_limit', 'agent_sync_draining']) {
    server.sync = async () => {
      throw new ApiError(403, message);
    };
    assert.equal(await catchUp(), true, message);
  }
  server.sync = async () => {
    throw new ApiError(403, 'forbidden');
  };
  assert.equal(await catchUp(), false);
});
