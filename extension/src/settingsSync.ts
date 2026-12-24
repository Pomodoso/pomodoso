// How synced preferences (SYNCED_SETTING_KEYS) are picked for push, marked and
// applied from a pull. Takes the store so it runs in tests without IndexedDB.
import { acceptsRemoteSetting, isSettingPending, SYNCED_SETTING_KEYS } from '@pomodoso/types/sync-wire';

export interface SettingsStore {
  get(key: string): PromiseLike<{ value: unknown } | undefined>;
  put(row: { key: string; value: unknown }): PromiseLike<unknown>;
}

export interface PendingSetting { key: string; value: unknown; updatedAt: string }

/** Sent for a value stored before edits were dated: it can fill a gap on the
 *  server but never wins over another device's value. */
const UNDATED = '1970-01-01T00:00:00.000Z';

const date = async (store: SettingsStore, key: string) =>
  (await store.get(key))?.value as string | undefined;

export async function pendingSettings(store: SettingsStore): Promise<PendingSetting[]> {
  const pending: PendingSetting[] = [];
  for (const key of SYNCED_SETTING_KEYS) {
    // The dates are read before the value: editors write the value first, so
    // an edit landing in between is sent again rather than marked as sent.
    const stored = await date(store, `${key}_updated_at`);
    const syncedAt = await date(store, `${key}_synced_at`);
    const updatedAt = stored ?? (syncedAt ? undefined : UNDATED);
    if (!updatedAt || !isSettingPending(updatedAt, syncedAt)) continue;
    const row = await store.get(key);
    if (row) pending.push({ key, value: row.value, updatedAt });
  }
  return pending;
}

/** Marks what was uploaded, with the date it was uploaded with: an edit made
 *  while the request was in flight is newer, so it stays pending. */
export async function markSettingsSynced(store: SettingsStore, sent: PendingSetting[]): Promise<void> {
  for (const { key, updatedAt } of sent) await store.put({ key: `${key}_synced_at`, value: updatedAt });
}

export async function applyRemoteSetting(
  store: SettingsStore, key: string, value: unknown, updatedAt: string,
): Promise<void> {
  if (!(SYNCED_SETTING_KEYS as readonly string[]).includes(key)) return;
  if (!acceptsRemoteSetting(updatedAt, await date(store, `${key}_updated_at`), await date(store, `${key}_synced_at`))) return;
  await store.put({ key, value });
  await store.put({ key: `${key}_updated_at`, value: updatedAt });
  await store.put({ key: `${key}_synced_at`, value: updatedAt });
}
