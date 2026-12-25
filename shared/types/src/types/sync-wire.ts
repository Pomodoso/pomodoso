// The wire contract for sync's `extra` bag, shared by every client.
//
// Push/pull themselves stay per-client: the extension is async over Dexie
// with native JS objects in IndexedDB, mobile is synchronous over drizzle
// with JSON in TEXT columns, and the two carry different local columns
// entirely. Abstracting that would be a leaky interface over genuinely
// different storage. What *must* agree is the wire format — when the two
// disagree there, records quietly corrupt each other across devices, with
// nothing failing loudly enough to notice.
//
// They already had disagreed. The extension wrote a field when it was
// `!== undefined` and read it back with `?? existing`; mobile wrote when
// `!= null` and read with `'key' in extra`. Because mobile stores a cleared
// description as null, `!= null` dropped the key, so clearing a description
// on mobile never reached any other device. Encoding and decoding now live
// here, once.

/** The `extra` payload carried alongside a synced entity's columns. */
export type ExtraBag = Record<string, unknown>;

/**
 * Writes a field into an outgoing `extra` bag.
 *
 * Three states have to stay distinguishable, and conflating any two of them
 * is what caused the original divergence:
 *
 * - `undefined` — this client has no such field. Omitted, so a client that
 *   *does* carry it keeps its own value. Mobile has no `preferredMode`
 *   column, for instance, and must not blank the extension's.
 * - `null` or an empty collection — the field exists here and the user
 *   emptied it. Sent explicitly, because that is the only way a clear
 *   travels.
 * - anything else — sent as-is.
 */
export function writeExtra(extra: ExtraBag, key: string, value: unknown): void {
  if (value === undefined) return;
  extra[key] = value;
}

/**
 * Reads a field from an incoming `extra` bag, given whatever the local row
 * already holds.
 *
 * Presence is the whole signal: a key that is there wins even when it is
 * null or empty (that is a clear, and the record already won LWW to get
 * here), and a key that is absent leaves the local value untouched (the
 * sender simply may not carry that field).
 *
 * Note this is deliberately not `extra[key] ?? existing`, which is what the
 * extension used to do — that silently resurrects a value the sender had
 * cleared.
 */
export function readExtra<T>(extra: ExtraBag, key: string, existing: T): T {
  return key in extra ? (extra[key] as T) : existing;
}

// ─── Habit frequency ──────────────────────────────────────────────────────────

/** Local weekday numbers → the backend's frequency pair. */
export function habitFrequency(days: number[]): { frequency: string; frequency_days: string | null } {
  if (!days || days.length === 0 || days.length === 7) {
    return { frequency: 'daily', frequency_days: null };
  }
  if (days.length === 5 && days.every((d, i) => d === i)) {
    return { frequency: 'weekdays', frequency_days: null };
  }
  return { frequency: 'custom', frequency_days: JSON.stringify(days) };
}

/** The inverse of `habitFrequency`. Unparseable input degrades to "every day"
 *  rather than throwing mid-sync. */
export function habitDaysFromServer(frequency: string, frequencyDays?: string | null): number[] {
  if (frequency === 'daily') return [];
  if (frequency === 'weekdays') return [0, 1, 2, 3, 4];
  if (frequencyDays) {
    try {
      return JSON.parse(frequencyDays) as number[];
    } catch {
      return [];
    }
  }
  return [];
}

// ─── Setting ids ──────────────────────────────────────────────────────────────

/**
 * Derives a stable UUID for a user_setting key.
 *
 * The key is hex-encoded so the result only contains valid hex digits: keys
 * like "timer_settings" have characters ('t', 'i', '_') that the backend's
 * `uuid::Uuid` deserializer rejects with a 422 if used directly.
 *
 * Every client must derive this identically or the same setting arrives at
 * the backend under two different ids and stops converging.
 */
export function settingId(key: string): string {
  const hex = Array.from(key)
    .map(c => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('')
    .padEnd(32, '0')
    .substring(0, 32);
  return `${hex.substring(0, 8)}-${hex.substring(8, 12)}-5${hex.substring(13, 16)}-8${hex.substring(17, 20)}-${hex.substring(20, 32)}`;
}

// ─── Pull cursor ──────────────────────────────────────────────────────────────

/**
 * A stored pull cursor: the `server_time` from the last successful pull,
 * tagged with the (account, backend) pair that issued it.
 *
 * Pull is incremental — the backend answers `WHERE updated_at > $since` — so
 * the cursor is only meaningful against the exact server that produced it,
 * for the exact account it was produced under. Both clients used to store a
 * bare timestamp, which silently outlived both:
 *
 * - Repointing a build at a different backend (a dev tunnel to production)
 *   left the device asking production for "everything since <a timestamp
 *   another server invented>". Production answered with an almost empty
 *   delta and the client treated that as up to date. The account's real
 *   data, all of it older, was never requested again.
 * - Signing out and into a second account reused the first account's
 *   cursor, so the new account only ever received rows edited after that
 *   moment.
 *
 * Neither fails loudly: an empty delta and a genuinely-nothing-changed delta
 * look identical.
 */
export interface PullCursor {
  scope: string;
  since: string;
  version: 2;
}

/**
 * Identifies the (account, backend) pair a cursor belongs to.
 *
 * Both clients must build this identically — a device that computes the
 * scope differently from the one that wrote the cursor discards it and does
 * a full pull. That is the safe direction to fail, but it means a mismatch
 * shows up as a permanent performance bug rather than an error.
 */
export function pullScope(userId: string, apiUrl: string): string {
  return `${userId}@${apiUrl}`;
}

/**
 * Reads a stored cursor, returning `undefined` — meaning "pull everything" —
 * whenever it can't be proven to belong to `scope`.
 *
 * Unparseable and foreign cursors are both discarded rather than repaired.
 * A full pull costs one large response; honouring a wrong cursor costs the
 * user data they can see on another device and not this one.
 *
 * A bare-string cursor is what every install written before this existed
 * has stored. There is no way to learn which account or backend issued it,
 * so it is discarded too, and the resulting one-time full pull is also what
 * repairs a device already holding a stale one.
 */
export function readPullCursor(raw: string | undefined, scope: string): string | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const cursor = parsed as Partial<PullCursor>;
  // Cursors from builds that didn't request time tombstones must pull
  // once from the start to pick up any deletions they skipped.
  if (cursor.scope !== scope || cursor.version !== 2) return undefined;
  return typeof cursor.since === 'string' ? cursor.since : undefined;
}

/** Serialises a cursor for storage. Always paired with `readPullCursor`. */
export function writePullCursor(scope: string, since: string): string {
  return JSON.stringify({ scope, since, version: 2 } satisfies PullCursor);
}

export const SYNC_EPOCH_KEY = 'sync_epoch';

export function readSyncEpoch(raw: unknown, scope: string): number {
  if (typeof raw !== 'string') return 0;
  try {
    const stored = JSON.parse(raw) as { scope?: string; epoch?: number } | null;
    if (stored?.scope === scope && typeof stored.epoch === 'number'
      && Number.isInteger(stored.epoch) && stored.epoch >= 0 && stored.epoch <= 0x7fff_ffff) return stored.epoch;
  } catch { /* malformed or from another client */ }
  return 0;
}

export function writeSyncEpoch(scope: string, epoch: number): string {
  return JSON.stringify({ scope, epoch });
}

// ─── First-sign-in choice ─────────────────────────────────────────────────────

/**
 * What to do with a device's existing data when an account first signs in on
 * it.
 *
 * Sync is LWW at the record level, so the default without asking is a union:
 * local rows go up, account rows come down. That's right when the device was
 * already yours and wrong for a borrowed one, a shared profile, or a device
 * carrying test data signing into a real account — and it is close to
 * irreversible, because afterwards both sides look identical and nothing
 * records which rows came from where.
 */
export type SyncChoice =
  /** Union both sides by LWW. What sync has always done. */
  | 'merge'
  /** Discard everything local, then pull the account fresh. */
  | 'cloud';

export type SyncMode = 'off' | 'full' | 'agent';

/** Full sync wins so a paid device never gets bound to the single-device slot. */
export function syncModeFor(features: { sync: boolean; agent_sync?: boolean }): SyncMode {
  return features.sync ? 'full' : features.agent_sync ? 'agent' : 'off';
}

export interface PendingSyncChoice {
  scope: string;
  canReplace: boolean;
}

export interface StoredSyncChoice {
  scope: string;
  choice: SyncChoice;
}

/**
 * Reads a stored choice, returning `undefined` — meaning "ask" — unless it
 * can be proven to belong to `scope`.
 *
 * Scoped to the same (account, backend) pair as the pull cursor, so a device
 * cannot end up holding an answer about one account while syncing another.
 *
 * Takes an already-parsed value rather than a string: the extension keeps
 * native objects in IndexedDB while mobile keeps JSON in a TEXT column, so
 * deserialisation is the clients' business and only the shape is shared.
 */
export function readSyncChoice(value: unknown, scope: string): SyncChoice | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const stored = value as Partial<StoredSyncChoice>;
  if (stored.scope !== scope) return undefined;
  return stored.choice === 'merge' || stored.choice === 'cloud' ? stored.choice : undefined;
}

/** Builds the value to store. Always paired with `readSyncChoice`. */
export function writeSyncChoice(scope: string, choice: SyncChoice): StoredSyncChoice {
  return { scope, choice };
}

// ─── Synced preferences ───────────────────────────────────────────────────────

/**
 * Every preference that travels on the wire.
 *
 * This list is the contract, and both clients derive from it rather than
 * keeping their own copy. They had their own copies, and they drifted: a
 * setting added to the extension's list but not mobile's meant mobile neither
 * sent its value nor accepted the extension's, so two devices on one account
 * silently disagreed about how the app behaved.
 *
 * A client that genuinely has nothing to say about a key still has to say so —
 * see mobile's WIRE_MEMBERS, which maps every key here to its local storage or
 * to an explicit null. That turns "forgot to add it" into a compile error
 * instead of a preference that quietly stops syncing.
 */
export const SYNCED_SETTING_KEYS = [
  'timer_settings',
  'sound_settings',
  'timezone',
  'max_priorities',
  'auto_sort_by_status',
  'week_start',
  'work_days',
  // A TaskStatusConfig (see task-status.ts).
  'task_statuses',
] as const;

export type SyncedSettingKey = (typeof SYNCED_SETTING_KEYS)[number];

// A setting carries two local dates: `updatedAt`, the edit that produced the
// stored value, and `syncedAt`, the last version exchanged with the server.
// Compared as instants: the server may serialise with another precision.

/** Whether the stored value is a local edit the server hasn't got yet. */
export function isSettingPending(updatedAt: string | undefined, syncedAt: string | undefined): boolean {
  if (!updatedAt) return false;
  return !syncedAt || Date.parse(updatedAt) > Date.parse(syncedAt);
}

/**
 * The `updated_at` to push a stored value with, or undefined when there is
 * nothing to send. A value with neither date (stored before edits were dated)
 * goes out as the epoch: it can fill a gap on the server but never wins over a
 * dated value, and once marked synced it isn't sent again.
 */
export function settingPushDate(updatedAt: string | undefined, syncedAt: string | undefined): string | undefined {
  const date = updatedAt ?? (syncedAt ? undefined : '1970-01-01T00:00:00.000Z');
  return isSettingPending(date, syncedAt) ? date : undefined;
}

/** Whether a pulled value replaces the local one: it has to be newer than
 *  both what was last synced and any local edit still waiting to be pushed. */
export function acceptsRemoteSetting(
  remoteUpdatedAt: string, updatedAt: string | undefined, syncedAt: string | undefined,
): boolean {
  const remote = Date.parse(remoteUpdatedAt);
  if (syncedAt && remote <= Date.parse(syncedAt)) return false;
  return !updatedAt || !isSettingPending(updatedAt, syncedAt) || remote > Date.parse(updatedAt);
}

// ─── Challenge start date ─────────────────────────────────────────────────────
//
// A challenge's start date decides which days count toward it, so a stale one
// counts days from before the challenge existed. Two rules keep it from going
// stale across devices, and both clients have to apply the same ones.

/**
 * The `challengeStartedAt` to send for a habit.
 *
 * Null once the challenge is off, so the clear travels: left out, a client
 * that keeps absent keys held on to the old run's start, and a challenge
 * switched back on later was counted from it. While a challenge is on but not
 * stamped yet it stays undefined (omitted), so it can't wipe a start date
 * another device already set.
 */
export function challengeStartedAtForPush(
  lengthDays: number | null | undefined,
  startedAt: string | null | undefined,
): string | null | undefined {
  if (!lengthDays) return null;
  return startedAt ?? undefined;
}

/**
 * The `challengeStartedAt` to keep from an incoming habit.
 *
 * No challenge, no run: older builds leave the key out when a challenge is
 * turned off, and keeping the local value then revived the old start date
 * the next time the challenge was switched on.
 */
export function challengeStartedAtFromPull(
  extra: ExtraBag,
  lengthDays: number | null | undefined,
  existing: string | null | undefined,
): string | null {
  if (!lengthDays) return null;
  return readExtra<string | null | undefined>(extra, 'challengeStartedAt', existing) ?? null;
}
