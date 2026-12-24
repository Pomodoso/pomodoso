import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyRemoteSetting, markSettingsSynced, pendingSettings, type PendingSetting } from './settingsSync.ts';

const KEY = 'task_statuses';
const at = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, '0')}:00.000Z`;

function device(seed: Record<string, unknown> = {}) {
  const rows = new Map(Object.entries(seed));
  return {
    rows,
    get: async (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
    put: async (row: { key: string; value: unknown }) => { rows.set(row.key, row.value); },
    edit(value: string, time: string) {
      rows.set(KEY, value);
      rows.set(`${KEY}_updated_at`, time);
    },
  };
}

/** The server's LWW upsert: `EXCLUDED.updated_at >= user_setting.updated_at`. */
function server() {
  const rows = new Map<string, PendingSetting>();
  return {
    rows,
    upsert(sent: PendingSetting[]) {
      for (const s of sent) {
        const current = rows.get(s.key);
        if (!current || Date.parse(s.updatedAt) >= Date.parse(current.updatedAt)) rows.set(s.key, s);
      }
    },
  };
}

/** One push + pull, as syncCycle does it. Returns what was pushed. */
async function sync(d: ReturnType<typeof device>, s: ReturnType<typeof server>, duringPush?: () => void) {
  const sent = await pendingSettings(d);
  s.upsert(sent);
  duringPush?.();
  await markSettingsSynced(d, sent);
  for (const r of s.rows.values()) await applyRemoteSetting(d, r.key, r.value, r.updatedAt);
  return sent;
}

test('a status added on A reaches B, which pushes before it pulls', async () => {
  const [a, b, s] = [device(), device(), server()];
  a.edit('in-review', at(1));
  await sync(a, s);
  await sync(b, s);
  assert.equal(b.rows.get(KEY), 'in-review');
});

test('a sync with nothing to send does not mark settings as synced', async () => {
  const b = device();
  await sync(b, server());
  assert.equal(b.rows.size, 0);
});

test('a pulled value is not pushed back', async () => {
  const [a, b, s] = [device(), device(), server()];
  a.edit('in-review', at(1));
  await sync(a, s);
  await sync(b, s);
  assert.deepEqual(await sync(b, s), []);
});

test('an edit made during the push stays pending', async () => {
  const [a, s] = [device(), server()];
  a.edit('one', at(1));
  await sync(a, s, () => a.edit('two', at(2)));
  assert.equal(a.rows.get(KEY), 'two');
  assert.deepEqual((await pendingSettings(a)).map(p => p.value), ['two']);
});

test('a newer pending local edit is not overwritten', async () => {
  const a = device();
  a.edit('local', at(5));
  await applyRemoteSetting(a, KEY, 'remote', at(3));
  assert.equal(a.rows.get(KEY), 'local');
  assert.equal((await pendingSettings(a)).length, 1);
});

test('an undated legacy value never wins, but fills a gap', async () => {
  const s = server();
  s.upsert([{ key: KEY, value: 'real', updatedAt: at(1) }]);
  const old = device({ [KEY]: 'legacy' });
  await sync(old, s);
  assert.equal(s.rows.get(KEY)?.value, 'real');
  assert.equal(old.rows.get(KEY), 'real');

  const empty = server();
  await sync(device({ [KEY]: 'legacy' }), empty);
  assert.equal(empty.rows.get(KEY)?.value, 'legacy');
});

test('a synced value with no edit date is not pending', async () => {
  assert.deepEqual(await pendingSettings(device({ [KEY]: 'x', [`${KEY}_synced_at`]: at(1) })), []);
});

test('the server serialising another precision is the same instant', async () => {
  const a = device({ [KEY]: 'mine', [`${KEY}_updated_at`]: at(1), [`${KEY}_synced_at`]: at(1) });
  await applyRemoteSetting(a, KEY, 'echo', '2026-01-01T10:01:00+00:00');
  assert.equal(a.rows.get(KEY), 'mine');
});

test('two devices converge and stop pushing', async () => {
  const [a, b, s] = [device(), device(), server()];
  a.edit('from-a', at(1));
  b.edit('from-b', at(2));
  await sync(a, s);
  await sync(b, s);
  await sync(a, s);
  assert.equal(a.rows.get(KEY), 'from-b');
  assert.equal(b.rows.get(KEY), 'from-b');
  assert.deepEqual([...await sync(a, s), ...await sync(b, s)], []);
});
