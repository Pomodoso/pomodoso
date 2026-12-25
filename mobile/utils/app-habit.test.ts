// Apps connected to a habit, through the app's real write, clock and backup code.
import '../test-support/register.ts';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePluginFile } from '@pomodoso/types/plugins';
import { eq } from 'drizzle-orm';

const { db } = await import('@/db/client');
const { achievements, habits, habitHistory, plugin, settings } = await import('@/db/schema');
const { addRecord, installPlugin, livePlugin, pluginRecords, setDaily, updatePluginSetting, updateRecord } = await import('@/utils/plugins');
const { useAppTimer } = await import('@/hooks/useAppTimer');
const { exportBackup, importBackup } = await import('@/utils/backup');

const parsed = parsePluginFile(readFileSync(new URL('../../shared/types/src/plugins/examples/reading-list.yaml', import.meta.url), 'utf8'));
assert.ok(parsed.ok);
const clock = { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, weekStart: 0 };
const ts = new Date().toISOString();
const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-CA');
const habit = (id: string, extra: object = {}) =>
  db.insert(habits).values({ id, name: id, icon: 'book', kind: 'boolean', sortOrder: 0, createdAt: ts, updatedAt: ts, days: '[]', ...extra } as never).run();
habit('check');
habit('count', { kind: 'counter', goal: 2 });
habit('time', { kind: 'counter', timeUnit: true, goal: 600 });
habit('archived', { archivedAt: ts });
habit('run', { challengeLengthDays: 1 });

const installed = installPlugin(parsed.manifest, clock.timeZone);
assert.ok(installed.ok);
const id = installed.plugin.id;
const app = () => livePlugin(id)!;
const connect = (h: string | null) => updatePluginSetting(id, 'habit:link', h);
const log = (h: string) => db.select().from(habitHistory).where(eq(habitHistory.habitId, h)).all();
const link = (title: string, status = 'to_read') => addRecord(app(), 'link', { title, kind: 'article', status }, clock);
const mark = (record: string, status: string) => updateRecord(app(), record, { ...pluginRecords(id).find((r) => r.id === record)!.data, status }, clock);

test('nothing counts until a habit is connected', () => {
  link('before', 'done');
  assert.equal(db.select().from(habitHistory).all().length, 0);
});

test('done: once per record per day, only on the transition', () => {
  connect('count');
  const b = link('b');
  mark(b.id, 'done');
  mark(b.id, 'to_read');
  mark(b.id, 'done');
  assert.equal(log('count')[0]!.count, 1);
  link('c', 'done');
  assert.equal(log('count')[0]!.count, 2, 'created already done');
  connect('check');
  link('d', 'done');
  link('e', 'done');
  assert.equal(log('check')[0]!.done, true, 'ticked, not toggled back');
});

test('habits that take nothing, and a challenge that records its finish', () => {
  connect('archived');
  link('f', 'done');
  assert.equal(log('archived').length, 0);
  connect('time');
  link('g', 'done');
  assert.equal(log('time').length, 0, 'done does not apply to time habits');
  connect('run');
  link('h', 'done');
  assert.ok(db.select().from(habits).where(eq(habits.id, 'run')).all()[0]!.challengeCompletedAt);
});

test('a past day filled in does not count toward today', () => {
  habit('past');
  connect('past');
  const manifest = { ...app().manifest, collections: [...app().manifest.collections, { key: 'day', kind: 'daily' as const, fields: [{ key: 'read', type: 'boolean' as const }] }], habit: { label: 'x', done: { collection: 'day', when: { read: true } } } };
  const daily = { ...app(), manifest };
  db.update(plugin).set({ manifest }).where(eq(plugin.id, id)).run();
  setDaily(daily, 'day', dayOf(Date.now() - 48 * 3600_000), { read: true }, clock);
  assert.equal(log('past').length, 0);
  setDaily(daily, 'day', dayOf(Date.now()), { read: true }, clock);
  assert.equal(log('past').length, 1);
  db.update(plugin).set({ manifest: parsed.manifest }).where(eq(plugin.id, id)).run();
});

test('the app clock credits the day it started, on top of a running habit clock', () => {
  connect('time');
  const record = link('t');
  const timer = useAppTimer(0);
  timer.toggle(record.id, 'time_spent');
  const start = Date.now() - 36 * 3600_000;
  db.update(settings).set({ value: JSON.stringify({ recordId: record.id, field: 'time_spent', startedAt: start }) }).where(eq(settings.key, 'app_timer')).run();
  db.insert(settings).values({ key: 'habit_timer', value: JSON.stringify({ habitId: 'time', day: dayOf(start), startedAt: Date.now() - 5000, goalAt: null }) }).run();
  // Starting a clock stops the running one.
  timer.toggle(record.id, 'time_spent');
  const [credited] = log('time');
  assert.equal(credited!.date, dayOf(start));
  assert.ok(credited!.count >= 12 * 3600 + 5 && credited!.count < 12 * 3600 + 30, `12 h cap plus the habit clock: ${credited!.count}`);
  assert.equal(pluginRecords(id).find((r) => r.id === record.id)!.data.time_spent, 720);
});

test('a clock stopped days later still finishes the run on the day it started', () => {
  const start = Date.now() - 72 * 3600_000;
  const before = (n: number) => {
    const d = new Date(start);
    d.setDate(d.getDate() - n);
    return d.toLocaleDateString('en-CA');
  };
  habit('medal', { kind: 'counter', timeUnit: true, goal: 60, challengeLengthDays: 21, challengeStartedAt: before(20) });
  for (let n = 1; n <= 20; n++) {
    db.insert(habitHistory).values({ id: `medal-${n}`, habitId: 'medal', date: before(n), count: 60, done: false, updatedAt: ts }).run();
  }
  connect('medal');
  const record = link('m');
  const timer = useAppTimer(0);
  timer.toggle(record.id, 'time_spent');
  db.update(settings).set({ value: JSON.stringify({ recordId: record.id, field: 'time_spent', startedAt: start }) }).where(eq(settings.key, 'app_timer')).run();
  timer.toggle(record.id, 'time_spent');
  assert.equal(db.select().from(habits).where(eq(habits.id, 'medal')).all()[0]!.challengeCompletedAt, dayOf(start));
  assert.equal(db.select().from(achievements).where(eq(achievements.habitId, 'medal')).all().length, 1);
});

test('a habit that cannot be written never loses the record', (t) => {
  t.mock.method(console, 'warn', () => {});
  habit('broken');
  connect('broken');
  db.$client.execSync("CREATE TRIGGER nope BEFORE INSERT ON habit_history BEGIN SELECT RAISE(ABORT, 'no'); END");
  const k = link('k', 'done');
  db.$client.execSync('DROP TRIGGER nope');
  assert.ok(pluginRecords(id).some((r) => r.id === k.id));
  assert.equal(log('broken').length, 0);
});

test('a backup keeps the connection, not the marker, and drops it with the habit', async () => {
  connect('check');
  const backup = exportBackup();
  assert.ok(!backup.includes('app_habit_counted'));
  await importBackup(backup);
  assert.equal(app().settings['habit:link'], 'check');
  const edited = JSON.parse(backup);
  edited.data.habits = edited.data.habits.filter((h: { id: string }) => h.id !== 'check');
  await importBackup(JSON.stringify(edited));
  assert.equal(app().settings['habit:link'], undefined);
});
