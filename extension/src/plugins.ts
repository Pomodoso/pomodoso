// Plugin storage in the extension: install, records, uninstall, and
// export/import of a single plugin. Validation and every computation live in
// @pomodoso/types/plugins; this module only reads and writes Dexie.
//
// Writes follow the rest of the database: client UUIDs, updatedAt stamped on
// every change, syncedAt cleared so sync picks it up, soft delete only.

import {
  applyMigration,
  applyRules,
  cascadeIds,
  checkUpdate,
  createEvaluator,
  dailyRecordId,
  HABIT_LINK_KEY,
  habitLinkId,
  habitDoneTransition,
  PLUGIN_VALUES_MAX_BYTES,
  parsePluginExport,
  parsePluginFile,
  serializePluginExport,
  settingsAfterManifestChange,
  SHOW_ON_TODAY_KEY,
  TODAY_ORDER_KEY,
  type PluginEvaluator,
  type PluginManifest,
  type PluginIssue,
} from '@pomodoso/types/plugins';

import { creditHabitDone, finishHabitCredit, type HabitCredit } from './appHabit';

import { db, localDate, now, type PluginRecordRow, type PluginRow } from './db';
import { rowsFromExport, toEngineRecord } from '@pomodoso/types/plugins';

export type PluginWriteResult = { ok: true; plugin: PluginRow } | { ok: false; issues: PluginIssue[] };

/** What a write needs to know about the user's clock: `rules` can stamp `$today_date`. */
export interface PluginEnv {
  timezone: string;
  weekStart: number;
}

const live = <T extends { deletedAt?: string | null }>(r: T) => !r.deletedAt;

export async function listPlugins(): Promise<PluginRow[]> {
  return (await db.plugins.toArray()).filter(live);
}

export async function pluginRecords(pluginId: string): Promise<PluginRecordRow[]> {
  return (await db.pluginRecords.where('pluginId').equals(pluginId).toArray()).filter(live);
}

async function liveBySlug(slug: string): Promise<PluginRow | undefined> {
  return (await db.plugins.where('slug').equals(slug).toArray()).find(live);
}

/** The live install of a plugin id, if any: adding its file again updates it. */
export function installedBySlug(slug: string): Promise<PluginRow | undefined> {
  return liveBySlug(slug);
}

// ─── Install / uninstall ─────────────────────────────────────────────────────

export async function installPlugin(
  text: string,
  timezone: string,
  opts: { settings?: Record<string, unknown>; showOnToday?: boolean; source?: PluginRow['source'] } = {},
): Promise<PluginWriteResult> {
  const parsed = parsePluginFile(text);
  if (!parsed.ok) return parsed;
  const ts = now();
  const plugin: PluginRow = {
    id: crypto.randomUUID(),
    slug: parsed.manifest.id,
    source: opts.source ?? 'file',
    manifest: parsed.manifest,
    settings: { ...opts.settings, [SHOW_ON_TODAY_KEY]: Boolean(parsed.manifest.today && (opts.showOnToday ?? parsed.manifest.today.default_on)) },
    enabled: true,
    autoUpdate: false,
    installedOn: localDate(timezone),
    createdAt: ts,
    updatedAt: ts,
  };
  // Check and write in one transaction, so two overlapping installs can't both pass.
  return db.transaction('rw', db.plugins, async (): Promise<PluginWriteResult> => {
    const existing = await liveBySlug(parsed.manifest.id);
    if (existing) {
      return { ok: false, issues: [{ path: 'id', message: `"${existing.manifest.name}" is already installed (${existing.manifest.version})` }] };
    }
    await db.plugins.add(plugin);
    return { ok: true, plugin };
  });
}

/** Soft-deletes the plugin and every record, in one transaction. */
export async function uninstallPlugin(pluginId: string): Promise<void> {
  const ts = now();
  await db.transaction('rw', db.plugins, db.pluginRecords, async () => {
    await db.plugins.update(pluginId, { deletedAt: ts, updatedAt: ts, syncedAt: undefined });
    await db.pluginRecords
      .where('pluginId')
      .equals(pluginId)
      .modify((r) => {
        if (r.deletedAt) return;
        r.deletedAt = ts;
        r.updatedAt = ts;
        r.syncedAt = undefined;
      });
  });
}

/** Sets one setting, merged over the stored ones in a transaction, so overlapping changes all land. */
export async function updatePluginSetting(pluginId: string, key: string, value: unknown): Promise<void> {
  await db.transaction('rw', db.plugins, async () => {
    const plugin = await db.plugins.get(pluginId);
    if (!plugin || plugin.deletedAt) return;
    const settings = withinLimit({ ...plugin.settings, [key]: value }, 'These settings');
    await db.plugins.update(pluginId, { settings, updatedAt: now(), syncedAt: undefined });
  });
}

/**
 * Stores Today positions for several apps at once: all of them or none. Each
 * app's settings are checked against the size limit before anything is
 * written, so a move can't stop halfway and leave an order nobody chose.
 */
export async function setTodayOrder(changes: readonly { id: string; order: number }[]): Promise<void> {
  if (changes.length === 0) return;
  await db.transaction('rw', db.plugins, async () => {
    const ts = now();
    const writes: { id: string; settings: Record<string, unknown> }[] = [];
    for (const { id, order } of changes) {
      const plugin = await db.plugins.get(id);
      if (!plugin || plugin.deletedAt) continue;
      writes.push({ id, settings: withinLimit({ ...plugin.settings, [TODAY_ORDER_KEY]: order }, `${plugin.manifest.name}'s settings`) });
    }
    for (const w of writes) await db.plugins.update(w.id, { settings: w.settings, updatedAt: ts, syncedAt: undefined });
  });
}

/**
 * `values` if it serializes within PLUGIN_VALUES_MAX_BYTES, else throws. The
 * server drops anything larger, so it must never be saved locally either.
 */
function withinLimit<T extends Record<string, unknown>>(values: T, what: string): T {
  if (new TextEncoder().encode(JSON.stringify(values)).length > PLUGIN_VALUES_MAX_BYTES) {
    throw new Error(`${what} are too large to save (limit ${PLUGIN_VALUES_MAX_BYTES / 1024} KB)`);
  }
  return values;
}

// ─── Updates ─────────────────────────────────────────────────────────────────

export async function setAutoUpdate(pluginId: string, on: boolean): Promise<void> {
  await db.plugins.update(pluginId, { autoUpdate: on, updatedAt: now(), syncedAt: undefined });
}

/**
 * Moves an install to a newer version of its file. The check runs again here
 * on the stored manifest (whoever offered the update), and a version that
 * doesn't pass it is refused. A breaking update replays the new version's
 * `migrate` steps over the plugin's records first; changed records are
 * written as edits, so sync carries them. All in one transaction: the
 * manifest never moves ahead of its records, or the other way round.
 */
export async function applyPluginUpdate(pluginId: string, next: PluginManifest): Promise<void> {
  await db.transaction('rw', db.plugins, db.pluginRecords, async () => {
    const plugin = await db.plugins.get(pluginId);
    if (!plugin || plugin.deletedAt) throw new Error('This app is no longer installed');
    const report = checkUpdate(plugin.manifest, next);
    if (report.issues.length > 0) {
      throw new Error(`This update can't be applied: ${report.issues.map((i) => i.message).join('; ')}`);
    }
    const ts = now();
    if (report.migrates && next.migrate) {
      const rows = await pluginRecords(pluginId);
      const { records, changedIds } = applyMigration(rows.map(toEngineRecord), next.migrate, plugin.manifest);
      const changed = new Set(changedIds);
      const byId = new Map(records.map((r) => [r.id, r]));
      await db.pluginRecords.bulkPut(
        rows
          .filter((r) => changed.has(r.id))
          .map((r) => {
            const m = byId.get(r.id)!;
            return { ...r, collection: m.collection, data: m.data, updatedAt: ts, syncedAt: undefined };
          }),
      );
    }
    // A version that starts suggesting its Today widget (it had none, or it
    // was off by default) turns it on once; after that it's the user's call.
    const suggestsToday = next.today?.default_on === true && plugin.manifest.today?.default_on !== true;
    // A change in what counts toward a habit drops the connection.
    const kept = settingsAfterManifestChange(plugin.settings, plugin.manifest, next);
    const settings = suggestsToday ? { ...kept, [SHOW_ON_TODAY_KEY]: true } : kept;
    await db.plugins.update(pluginId, {
      manifest: next,
      ...(settings !== plugin.settings ? { settings } : {}),
      updatedAt: ts,
      syncedAt: undefined,
    });
  });
}

// ─── Records ─────────────────────────────────────────────────────────────────
// Every write goes through the file's `rules`, so a rule behaves the same
// whether the record came from a form, a quick button or (later) a hook.

/** What rules (and the habit block) read: the clock and the plugin's records. */
async function evalContext(plugin: PluginRow, env: PluginEnv) {
  return {
    today: localDate(env.timezone),
    now: now(),
    timeZone: env.timezone,
    weekStart: env.weekStart,
    installedOn: plugin.installedOn,
    settings: plugin.settings,
    records: (await pluginRecords(plugin.id)).map(toEngineRecord),
  };
}

/**
 * `next`'s data after the file's rules. Rules see the record's real dates and
 * the plugin's other records, so a `$count` in `set` counts the collection.
 * Runs inside the caller's transaction.
 */
async function withRules(plugin: PluginRow, env: PluginEnv, prev: PluginRecordRow | undefined, next: PluginRecordRow): Promise<Record<string, unknown>> {
  if (!plugin.manifest.rules?.some((r) => r.collection === next.collection)) return next.data;
  return applyRules(plugin.manifest, prev && toEngineRecord(prev), toEngineRecord(next), await evalContext(plugin, env));
}

/**
 * Counts a write that just started matching the file's `habit.done` toward the
 * connected habit. Call it before the record is stored (the context excludes it
 * by id either way), inside a transaction holding HABIT_TABLES.
 */
async function countDone(plugin: PluginRow, env: PluginEnv, prev: PluginRecordRow | undefined, next: PluginRecordRow): Promise<HabitCredit | undefined> {
  if (plugin.manifest.habit?.done?.collection !== next.collection) return undefined;
  // Never at the cost of the record itself.
  try {
    // The stored install: the connection may have changed since the screen read it.
    const current = await db.plugins.get(plugin.id);
    if (!current || current.deletedAt) return undefined;
    const ctx = await evalContext(current, env);
    if (!habitDoneTransition(current.manifest, prev && toEngineRecord(prev), toEngineRecord(next), ctx)) return undefined;
    return await creditHabitDone(current, next.id, env.timezone);
  } catch (err) {
    console.warn('Could not check the entry against the habit', err);
    return undefined;
  }
}

/** Every table a record write can touch once it counts toward a habit. */
const recordTables = () => [db.plugins, db.pluginRecords, db.habits, db.habitHistory, db.settings];

/**
 * Adds a record to an event or item collection. Events happen now, unless
 * `occurredAt` says otherwise (an answer about yesterday counts yesterday).
 */
export async function addRecord(
  plugin: PluginRow,
  collection: string,
  data: Record<string, unknown>,
  env: PluginEnv,
  opts: { occurredAt?: string } = {},
): Promise<PluginRecordRow> {
  const ts = now();
  const kind = plugin.manifest.collections.find((c) => c.key === collection)?.kind;
  const row: PluginRecordRow = {
    id: crypto.randomUUID(),
    pluginId: plugin.id,
    collection,
    ...(kind === 'event' ? { occurredAt: opts.occurredAt ?? ts } : {}),
    data,
    createdAt: ts,
    updatedAt: ts,
  };
  const credit = await db.transaction('rw', recordTables(), async () => {
    row.data = withinLimit(await withRules(plugin, env, undefined, row), 'These values');
    await db.pluginRecords.add(row);
    return countDone(plugin, env, undefined, row);
  });
  await finishHabitCredit(credit);
  return row;
}

/**
 * Writes a daily collection's record for `day`, merged over what's saved
 * (a null clears a field). Same id on every device, so offline edits
 * converge. Read, merge and write share one transaction: overlapping saves
 * of the same day must both land.
 */
export async function setDaily(plugin: PluginRow, collection: string, day: string, data: Record<string, unknown>, env: PluginEnv): Promise<PluginRecordRow> {
  const ts = now();
  const id = dailyRecordId(plugin.id, collection, day);
  const { row, credit } = await db.transaction('rw', recordTables(), async () => {
    const existing = await db.pluginRecords.get(id);
    const prev = existing && !existing.deletedAt ? existing : undefined;
    const row: PluginRecordRow = {
      id,
      pluginId: plugin.id,
      collection,
      day,
      data: { ...prev?.data, ...data },
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
      deletedAt: null,
    };
    row.data = withinLimit(await withRules(plugin, env, prev, row), 'These values');
    await db.pluginRecords.put(row);
    return { row, credit: await countDone(plugin, env, prev, row) };
  });
  await finishHabitCredit(credit);
  return row;
}

/** `occurredAt` moves an event to another moment (logged at the wrong time). */
export async function updateRecord(plugin: PluginRow, id: string, data: Record<string, unknown>, env: PluginEnv, opts: { occurredAt?: string } = {}): Promise<void> {
  const credit = await db.transaction('rw', recordTables(), () => writeRecordUpdate(plugin, id, data, env, opts));
  await finishHabitCredit(credit);
}

/**
 * updateRecord's writes, for a caller with its own transaction over these
 * tables: it passes the result to finishHabitCredit once that commits.
 */
export async function writeRecordUpdate(plugin: PluginRow, id: string, data: Record<string, unknown>, env: PluginEnv, opts: { occurredAt?: string } = {}): Promise<HabitCredit | undefined> {
  const existing = await db.pluginRecords.get(id);
  if (!existing || existing.deletedAt) return undefined;
  const ts = now();
  const occurredAt = existing.occurredAt !== undefined && opts.occurredAt ? opts.occurredAt : existing.occurredAt;
  const next = withinLimit(await withRules(plugin, env, existing, { ...existing, occurredAt, data, updatedAt: ts }), 'These values');
  await db.pluginRecords.update(id, { data: next, ...(occurredAt !== undefined ? { occurredAt } : {}), updatedAt: ts, syncedAt: undefined });
  return countDone(plugin, env, existing, { ...existing, ...(occurredAt !== undefined ? { occurredAt } : {}), data: next, updatedAt: ts });
}

/**
 * Soft-deletes a record and everything that belongs to it (records whose
 * `ref` fields point at it, transitively): an issue takes its cards along.
 */
export async function deleteRecord(plugin: PluginRow, id: string): Promise<void> {
  const ts = now();
  await db.transaction('rw', db.pluginRecords, async () => {
    const records = (await pluginRecords(plugin.id)).map(toEngineRecord);
    const ids = cascadeIds(plugin.manifest, records, id);
    await Promise.all(ids.map((x) => db.pluginRecords.update(x, { deletedAt: ts, updatedAt: ts, syncedAt: undefined })));
  });
}

// ─── Computing ───────────────────────────────────────────────────────────────

export function evaluatorFor(
  plugin: PluginRow,
  records: readonly PluginRecordRow[],
  opts: { timezone: string; weekStart: number; tab?: { url?: string; title?: string } },
): PluginEvaluator {
  return createEvaluator(plugin.manifest, {
    today: localDate(opts.timezone),
    now: new Date().toISOString(),
    timeZone: opts.timezone,
    weekStart: opts.weekStart,
    installedOn: plugin.installedOn,
    settings: plugin.settings,
    records: records.map(toEngineRecord),
    tab: opts.tab,
  });
}

// ─── Export / import one plugin ──────────────────────────────────────────────

export async function exportPlugin(pluginId: string): Promise<string> {
  // One read transaction: an uninstall can't land between the plugin and its records.
  const { plugin, records } = await db.transaction('r', db.plugins, db.pluginRecords, async () => ({
    plugin: await db.plugins.get(pluginId),
    records: await pluginRecords(pluginId),
  }));
  if (!plugin) throw new Error(`no plugin ${pluginId}`);
  return serializePluginExport({
    exported_at: now(),
    plugin: { id: plugin.id, manifest: plugin.manifest, settings: plugin.settings, installed_on: plugin.installedOn },
    records: records.map(toEngineRecord),
  });
}

/**
 * Restores an exported plugin with its records. Revives the same ids, so an
 * export made before uninstalling brings the install back as it was. Refuses
 * while another install of the same plugin is live — merging two histories
 * of one plugin is a decision for the user, not for an import.
 */
export async function importPlugin(text: string): Promise<PluginWriteResult> {
  const parsed = parsePluginExport(text);
  if (!parsed.ok) return parsed;
  const { plugin, records } = rowsFromExport(parsed.value, now());
  const refuse = (path: string, message: string): PluginWriteResult => ({ ok: false, issues: [{ path, message }] });

  // Every check runs inside the write transaction: an edited export must not
  // overwrite another plugin, or records that belong to one.
  return db.transaction('rw', db.plugins, db.pluginRecords, async (): Promise<PluginWriteResult> => {
    const existing = await liveBySlug(plugin.slug);
    if (existing && existing.id !== plugin.id) {
      return refuse('plugin.manifest.id', `"${existing.manifest.name}" is already installed; uninstall it first to restore this export`);
    }
    const sameId = await db.plugins.get(plugin.id);
    if (sameId && sameId.slug !== plugin.slug) {
      return refuse('plugin.id', `this export's install id belongs to "${sameId.manifest.name}"; it was edited`);
    }
    const stored = await db.pluginRecords.bulkGet(records.map((r) => r.id));
    const taken = stored.findIndex((r) => r !== undefined && r.pluginId !== plugin.id);
    if (taken !== -1) return refuse(`records[${taken}].id`, 'this record id belongs to another plugin; the export was edited');
    // The connection is the user's choice on the live install, never the file's,
    // and only stands while the file declares the same thing to count.
    const link = sameId && !sameId.deletedAt ? habitLinkId(settingsAfterManifestChange(sameId.settings, sameId.manifest, plugin.manifest)) : undefined;
    const restoredPlugin = link ? { ...plugin, settings: { ...plugin.settings, [HABIT_LINK_KEY]: link } } : plugin;
    await db.plugins.put(restoredPlugin);
    await db.pluginRecords.bulkPut(records);
    // The restore is a snapshot: records of this install that the export
    // doesn't have are tombstoned, so old and new data don't mix.
    const restored = new Set(records.map((r) => r.id));
    const ts = now();
    await db.pluginRecords
      .where('pluginId')
      .equals(plugin.id)
      .modify((r) => {
        if (r.deletedAt || restored.has(r.id)) return;
        r.deletedAt = ts;
        r.updatedAt = ts;
        r.syncedAt = undefined;
      });
    return { ok: true, plugin: restoredPlugin };
  });
}
