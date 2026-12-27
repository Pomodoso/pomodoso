import { applyOnceSynced, disconnectsHabit, isAutomaticUpdate, type AvailableUpdate, type SyncedUpdateOutcome } from '@pomodoso/types/plugins';

import { db, type PluginRow } from '../../db';
import { applyPluginUpdate } from '../../plugins';
import { catchUpSync } from '../../syncEngine';

// Updates that sync first (applyOnceSynced): the automatic ones, and the
// breaking ones the user confirms.

function afterSync(pluginId: string, update: AvailableUpdate, allowed: (p: PluginRow, u: AvailableUpdate) => boolean): Promise<SyncedUpdateOutcome> {
  return applyOnceSynced(
    update.next,
    { catchUp: catchUpSync, read: () => db.plugins.get(pluginId), apply: () => applyPluginUpdate(pluginId, update.next) },
    allowed,
  );
}

export function autoApplyUpdate(pluginId: string, update: AvailableUpdate): Promise<SyncedUpdateOutcome> {
  return afterSync(pluginId, update, (p, u) => isAutomaticUpdate(p.autoUpdate, u));
}

/** The user's own "Update". Throws with what to show when nothing was applied. */
export async function confirmUpdate(plugin: PluginRow, update: AvailableUpdate): Promise<void> {
  if (update.report.kind !== 'breaking') return applyPluginUpdate(plugin.id, update.next);
  // What the screen said about the habit has to still be true after syncing.
  const unlinks = disconnectsHabit(plugin, update.next);
  const outcome = await afterSync(plugin.id, update, (p) => disconnectsHabit(p, update.next) === unlinks);
  if (outcome === 'not-synced') throw new Error("Couldn't sync first, so nothing changed. Check your connection, or answer the sync question, and try again.");
  if (outcome === 'skipped') throw new Error('This app changed on another device, so nothing was applied. Check it again.');
}
