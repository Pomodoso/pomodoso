// Updating an installed app, through the app's real write, clock and backup code.
import '../test-support/register.ts';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isAutomaticUpdate, parsePluginFile, updateFor, type PluginManifest } from '@pomodoso/types/plugins';
import { eq } from 'drizzle-orm';

const { db } = await import('@/db/client');
const { habits, plugin, pluginRecord, settings } = await import('@/db/schema');
const { addRecord, applyPluginUpdate, installPlugin, livePlugin, pluginRecords, setAutoUpdate, uninstallPlugin, updateAfterSync, updatePluginSetting } = await import('@/utils/plugins');
const { stopAppClockOnSignOut, useAppTimer } = await import('@/hooks/useAppTimer');
const { exportBackup, importBackup } = await import('@/utils/backup');
const { putPlugins } = await import('@/utils/pluginStore');

const parsed = parsePluginFile(readFileSync(new URL('../../shared/types/src/plugins/examples/reading-list.yaml', import.meta.url), 'utf8'));
assert.ok(parsed.ok);
const clock = { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, weekStart: 0 };
const ts = new Date().toISOString();
db.insert(habits).values({ id: 'check', name: 'check', icon: 'book', kind: 'boolean', sortOrder: 0, createdAt: ts, updatedAt: ts, days: '[]' } as never).run();

const base = parsed.manifest;
const [major] = base.version.split('.').map(Number);
const version = (minor: number) => `${major}.${minor + 100}.0`;
const additive: PluginManifest = { ...base, version: version(0), description: 'New words' };

/** `time_spent` renamed, `kind` no longer shown: breaking, with its migrate block. */
function breaking(): PluginManifest {
  const text = JSON.stringify(base).replaceAll('time_spent', 'minutes');
  const next = JSON.parse(text) as PluginManifest;
  next.version = `${major! + 1}.0.0`;
  next.migrate = { from: `${major}.x`, steps: [{ rename_field: { collection: 'link', from: 'time_spent', to: 'minutes' } }] };
  return next;
}

const installed = installPlugin(base, clock.timeZone, { source: 'directory', showOnToday: false });
assert.ok(installed.ok);
const id = installed.plugin.id;
const app = () => livePlugin(id)!;
const link = addRecord(app(), 'link', { title: 'a', kind: 'article', status: 'to_read', time_spent: 7 }, clock);
const synced = () => {
  db.update(plugin).set({ syncedAt: ts }).run();
  db.update(pluginRecord).set({ syncedAt: ts }).run();
};
const stored = () => db.select().from(pluginRecord).where(eq(pluginRecord.id, link.id)).all()[0]!;

test('an additive update keeps records and settings, and marks only the app for sync', () => {
  updatePluginSetting(id, 'habit:link', 'check');
  synced();
  const before = app();
  const update = updateFor(before.manifest, additive)!;
  assert.equal(update.report.kind, 'additive');
  assert.equal(isAutomaticUpdate(before.autoUpdate, update), false);
  setAutoUpdate(id, true);
  assert.equal(isAutomaticUpdate(app().autoUpdate, update), true);
  applyPluginUpdate(id, additive);
  assert.equal(app().manifest.version, additive.version);
  assert.deepEqual(app().settings, before.settings, 'Today choice and habit connection stay');
  assert.equal(app().syncedAt, undefined);
  assert.equal(stored().syncedAt, ts);
});

test('a version already here, as when sync brought it first, changes nothing', () => {
  synced();
  applyPluginUpdate(id, additive);
  applyPluginUpdate(id, base);
  assert.equal(app().manifest.version, additive.version);
  assert.equal(app().syncedAt, ts);
});

test('a version that starts suggesting its Today widget turns it on once', () => {
  assert.equal(app().settings['today:on'], false);
  const today = { default_on: false, widget: { type: 'count-badge' as const, label: 'x', value: { count: 'link' } } };
  db.update(plugin).set({ manifest: { ...app().manifest, today: today as never } }).run();
  applyPluginUpdate(id, { ...additive, version: version(1), today: { ...today, default_on: true } as never });
  assert.equal(app().settings['today:on'], true);
});

test('a change in what counts toward a habit disconnects it', () => {
  updatePluginSetting(id, 'habit:link', 'check');
  const { habit: _habit, ...rest } = app().manifest;
  applyPluginUpdate(id, { ...rest, version: version(2) } as PluginManifest);
  assert.equal(app().settings['habit:link'], undefined);
});

test('an update that does not pass the check is refused', () => {
  const next = { ...breaking(), migrate: undefined } as PluginManifest;
  assert.throws(() => applyPluginUpdate(id, next), /can't be applied/);
  assert.equal(app().manifest.version, version(2));
});

test('a failure halfway leaves manifest and records as they were', () => {
  synced();
  const before = { app: app(), record: stored() };
  db.$client.execSync("CREATE TRIGGER nope BEFORE UPDATE ON plugin BEGIN SELECT RAISE(ABORT, 'no'); END");
  assert.throws(() => applyPluginUpdate(id, breaking()));
  db.$client.execSync('DROP TRIGGER nope');
  assert.deepEqual(app(), before.app);
  assert.deepEqual(stored(), before.record);
});

test('a breaking update migrates records, and a clock on a gone field is dropped quietly', async () => {
  synced();
  const timer = useAppTimer(0);
  timer.toggle(link.id, 'time_spent');
  applyPluginUpdate(id, breaking());
  assert.equal(stored().data['minutes'], 7);
  assert.equal(stored().data['time_spent'], undefined);
  assert.equal(stored().syncedAt, null);
  assert.equal(app().syncedAt, undefined);
  assert.doesNotThrow(() => stopAppClockOnSignOut());
  assert.equal(db.select().from(settings).where(eq(settings.key, 'app_timer')).all().length, 0);
  assert.equal(stored().data['minutes'], 7);
  assert.equal(pluginRecords(id).length, 1);

  await importBackup(exportBackup());
  assert.equal(app().manifest.version, breaking().version);
  assert.equal(app().autoUpdate, true);
  assert.equal(stored().data['minutes'], 7);
});

test('a sync that fails or waits for the user writes nothing', async () => {
  const next = { ...app().manifest, version: `${major! + 1}.1.0` };
  assert.equal(await updateAfterSync(id, next, async () => false, () => true), 'not-synced');
  assert.equal(app().manifest.version, breaking().version);
});

test('a newer row pulled before updating is kept', async () => {
  const next = { ...app().manifest, version: `${major! + 1}.1.0` };
  const newer = { ...app().manifest, version: `${major! + 1}.2.0` };
  // What sync writes for a remote row that wins: the other device's, already newer.
  const pull = async () => {
    putPlugins([{ ...app(), manifest: newer, settings: { ...app().settings, 'today:on': false }, updatedAt: new Date().toISOString() }]);
    return true;
  };
  assert.equal(await updateAfterSync(id, next, pull, () => true), 'skipped');
  assert.equal(app().manifest.version, newer.version);
  assert.equal(app().settings['today:on'], false);

  // Automatic updates turned off elsewhere.
  const last = { ...newer, version: `${major! + 1}.3.0` };
  const off = async () => {
    putPlugins([{ ...app(), autoUpdate: false, updatedAt: new Date().toISOString() }]);
    return true;
  };
  assert.equal(await updateAfterSync(id, last, off, (p) => p.autoUpdate), 'skipped');
  assert.equal(app().manifest.version, newer.version);
});

test('an uninstall pulled before updating stays an uninstall', async () => {
  const next = { ...app().manifest, version: `${major! + 1}.4.0` };
  const gone = new Date().toISOString();
  const pull = async () => {
    uninstallPlugin(id);
    return true;
  };
  assert.equal(await updateAfterSync(id, next, pull, () => true), 'skipped');
  assert.equal(livePlugin(id), undefined);
  const row = db.select().from(plugin).where(eq(plugin.id, id)).all()[0]!;
  assert.ok(row.deletedAt! >= gone);
  assert.notEqual(row.manifest.version, next.version);
});

test('a sync that never ends gives up and writes nothing', async () => {
  const stored = installPlugin(base, clock.timeZone, { source: 'directory' });
  assert.ok(stored.ok);
  const hung = () => new Promise<boolean>(() => {});
  assert.equal(await updateAfterSync(stored.plugin.id, additive, hung, () => true, 5), 'not-synced');
  assert.equal(livePlugin(stored.plugin.id)!.manifest.version, base.version);
});
