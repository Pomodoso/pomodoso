// Updating an installed app to a newer version of its file: the rules every
// client shares. Pure: the client reads the install and its live records,
// writes what planPluginUpdate returns in one transaction, and marks the rows
// for sync.

import { checkUpdate, compareVersions, type UpdateReport } from './diff.ts';
import { settingsAfterManifestChange } from './habit-link.ts';
import type { MigrateStep, PluginManifest } from './manifest.ts';
import { applyMigration } from './migrate.ts';
import { toEngineRecord, type PluginRecordRow, type PluginRow } from './rows.ts';
import { SHOW_ON_TODAY_KEY } from './view.ts';

export interface AvailableUpdate {
  next: PluginManifest;
  report: UpdateReport;
}

/** What `next` would do to an install of `current`, or null when it isn't newer. */
export function updateFor(current: PluginManifest, next: PluginManifest): AvailableUpdate | null {
  if (compareVersions(next.version, current.version) <= 0) return null;
  return { next, report: checkUpdate(current, next) };
}

/** Whether an install applies `update` without asking: it opted in, and the update is a small one that passes the check. */
export function isAutomaticUpdate(autoUpdate: boolean, update: AvailableUpdate): boolean {
  return autoUpdate && update.report.kind !== 'breaking' && update.report.issues.length === 0;
}

/** A migrate step in words, for the confirmation of a breaking update. */
export function describeStep(step: MigrateStep): string {
  if ('rename_collection' in step) return `“${step.rename_collection.from}” entries become “${step.rename_collection.to}”`;
  if ('rename_field' in step) return `“${step.rename_field.from}” is renamed to “${step.rename_field.to}”`;
  if ('map_values' in step) {
    const pairs = Object.entries(step.map_values.map).map(([a, b]) => `${a} → ${b}`);
    return `In “${step.map_values.field}”: ${pairs.join(', ')}`;
  }
  return `“${step.drop_field.field}” is no longer shown (your values are kept)`;
}

export interface PluginUpdatePlan {
  /** The install's settings under the new file; the same object when nothing changes. */
  settings: Record<string, unknown>;
  /** Only the records the migration changed, with their new collection and data. */
  records: PluginRecordRow[];
}

/**
 * What applying `next` to an install changes. The check runs here on the
 * stored manifest (whoever offered the update), and a version that doesn't
 * pass it throws. A breaking update replays the new version's `migrate` steps
 * over the app's live records.
 */
export function planPluginUpdate(plugin: PluginRow, records: readonly PluginRecordRow[], next: PluginManifest): PluginUpdatePlan {
  const report = checkUpdate(plugin.manifest, next);
  if (report.issues.length > 0) {
    throw new Error(`This update can't be applied: ${report.issues.map((i) => i.message).join('; ')}`);
  }
  let migrated: PluginRecordRow[] = [];
  if (report.migrates && next.migrate) {
    const result = applyMigration(records.map(toEngineRecord), next.migrate, plugin.manifest);
    const changed = new Set(result.changedIds);
    const byId = new Map(result.records.map((r) => [r.id, r]));
    migrated = records
      .filter((r) => changed.has(r.id))
      .map((r) => {
        const m = byId.get(r.id)!;
        return { ...r, collection: m.collection, data: m.data };
      });
  }
  // A version that starts suggesting its Today widget (it had none, or it
  // was off by default) turns it on once; after that it's the user's call.
  const suggestsToday = next.today?.default_on === true && plugin.manifest.today?.default_on !== true;
  // A change in what counts toward a habit drops the connection.
  const kept = settingsAfterManifestChange(plugin.settings, plugin.manifest, next);
  const settings = suggestsToday ? { ...kept, [SHOW_ON_TODAY_KEY]: true } : kept;
  return { settings, records: migrated };
}
