// Apps connected to a habit, through the extension's real write, clock and
// update code.
import '../test-support/register.ts';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePluginFile } from '@pomodoso/types/plugins';

// The clock's state lives in chrome.storage.local; `failRemove` stands for the
// worker dying before it can clear it.
const storage = new Map<string, unknown>();
let failRemove = false;
Object.assign(globalThis, {
  chrome: {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: storage.get(key) }),
        set: async (values: Record<string, unknown>) => Object.entries(values).forEach(([k, v]) => storage.set(k, v)),
        remove: async (key: string) => {
          if (failRemove) throw new Error('worker died');
          storage.delete(key);
        },
      },
    },
    alarms: { clear: async () => true, create: () => {} },
  },
});

const { db } = await import('./db');
const { addRecord, applyPluginUpdate, exportPlugin, importPlugin, installPlugin, setDaily, updatePluginSetting, updateRecord } = await import('./plugins');
const { runAppTimerOp } = await import('./appTimerBackground');

const file = readFileSync(new URL('../../shared/types/src/plugins/examples/reading-list.yaml', import.meta.url), 'utf8');
const parsed = parsePluginFile(file);
assert.ok(parsed.ok);
const manifest = parsed.manifest;
const env = { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, weekStart: 0 };
const ts = new Date().toISOString();
const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-CA');
const habit = (id: string, extra: object = {}) =>
  db.habits.put({ id, name: id, icon: 'book', kind: 'boolean', streakLabel: '', days: [], createdAt: ts, updatedAt: ts, ...extra });
await habit('check');
await habit('count', { kind: 'counter', goal: 2 });
await habit('time', { kind: 'counter', timeUnit: true, goal: 600 });
await habit('archived', { archivedAt: ts });

const installed = await installPlugin(file, env.timezone);
assert.ok(installed.ok);
const id = installed.plugin.id;
const app = async () => (await db.plugins.get(id))!;
const connect = (h: string) => updatePluginSetting(id, 'habit:link', h);
const connected = async () => (await app()).settings['habit:link'];
const log = async (h: string) => (await db.habitHistory.toArray()).filter((r) => r.habitId === h);
const link = async (title: string, status = 'to_read') => addRecord(await app(), 'link', { title, kind: 'article', status }, env);
const mark = async (record: string, status: string) =>
  updateRecord(await app(), record, { ...(await db.pluginRecords.get(record))!.data, status }, env);

test('nothing counts until a habit is connected', async () => {
  await link('before', 'done');
  assert.equal((await db.habitHistory.toArray()).length, 0);
});

test('done: once per record per day, only on the transition', async () => {
  await connect('count');
  const b = await link('b');
  await mark(b.id, 'done');
  await mark(b.id, 'to_read');
  await mark(b.id, 'done');
  assert.equal((await log('count'))[0]!.count, 1);
  await link('c', 'done');
  assert.equal((await log('count'))[0]!.count, 2, 'created already done');
  await connect('check');
  await link('d', 'done');
  await link('e', 'done');
  assert.equal((await log('check'))[0]!.done, true);
  await connect('archived');
  await link('f', 'done');
  assert.equal((await log('archived')).length, 0);
  await connect('time');
  await link('g', 'done');
  assert.equal((await log('time')).length, 0, 'done does not apply to time habits');
});

test('a past day filled in does not count toward today', async () => {
  await habit('past');
  await connect('past');
  const daily = { ...manifest, collections: [...manifest.collections, { key: 'day', kind: 'daily' as const, fields: [{ key: 'read', type: 'boolean' as const }] }], habit: { label: 'x', done: { collection: 'day', when: { read: true } } } };
  await db.plugins.update(id, { manifest: daily });
  await setDaily(await app(), 'day', dayOf(Date.now() - 48 * 3600_000), { read: true }, env);
  assert.equal((await log('past')).length, 0);
  await setDaily(await app(), 'day', dayOf(Date.now()), { read: true }, env);
  assert.equal((await log('past')).length, 1);
  await db.plugins.update(id, { manifest });
  await db.pluginRecords.filter((r) => r.collection === 'day').modify((r) => {
    r.collection = 'link';
    r.data = { title: 'old day', status: 'to_read' };
    delete r.day;
  });
});

test('the app clock saves a run once, even if the worker dies before clearing it', async (t) => {
  await connect('time');
  const record = await link('t');
  const start = Date.now() - 36 * 3600_000;
  storage.set('app_timer', { recordId: record.id, field: 'time_spent', startedAt: start });
  failRemove = true;
  await assert.rejects(runAppTimerOp({ op: 'stop' }));
  failRemove = false;
  await runAppTimerOp({ op: 'stop' });
  assert.equal(storage.has('app_timer'), false);
  const [credited] = await log('time');
  assert.equal(credited!.date, dayOf(start), 'the day the clock started');
  assert.equal(credited!.count, 12 * 3600);
  assert.equal((await db.pluginRecords.get(record.id))!.data.time_spent, 720);
  t.diagnostic('saved once');
});

test('a habit that cannot be written never loses the record', async (t) => {
  t.mock.method(console, 'warn', () => {});
  await habit('broken');
  await connect('broken');
  const history = db.habitHistory as unknown as { broken: boolean };
  history.broken = true;
  const k = await link('k', 'done');
  history.broken = false;
  assert.ok(await db.pluginRecords.get(k.id));
  assert.equal((await log('broken')).length, 0);
});

test('an update or restore that changes what counts drops the connection', async () => {
  await connect('check');
  const backup = await exportPlugin(id);
  assert.ok((await importPlugin(backup)).ok);
  assert.equal(await connected(), 'check', 'the same declaration keeps it');

  await applyPluginUpdate(id, { ...manifest, version: '1.6.0', habit: { ...manifest.habit!, label: 'Other words' } });
  assert.equal(await connected(), 'check');
  await applyPluginUpdate(id, { ...manifest, version: '1.7.0', habit: { label: 'x', done: manifest.habit!.done! } });
  assert.equal(await connected(), undefined);

  // The older file declares more than the install does now.
  await connect('check');
  assert.ok((await importPlugin(backup)).ok);
  assert.equal(await connected(), undefined);
});
