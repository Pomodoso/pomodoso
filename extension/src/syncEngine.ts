import { ApiError, TokenApiClient, admitAgentSync, getMe, hasReplaceableSyncContent, pushEntities, pullEntities as pullSyncEntities, pullFinalEntities, switchAgentSyncDevice, syncWithEpochRecovery, withSyncEpoch } from '@pomodoso/api';
import type { IApiClient, PullResponse, SyncEntity } from '@pomodoso/api';
import { db, now, setApplyingRemote, getDeviceId, normalizeWorkspaces, normalizeHabits, habitLogId } from './db';
import { iso, planDuplicateMerge, pluginFromSync, pluginRecordFromSync, pluginRecordSyncData, pluginSyncData } from '@pomodoso/types/plugins/rows';
import { readHabitTimer, rebaseHabitTimer, stopHabitTimer } from './habitTimer';
import { ensureFreshSession, getExtensionSupabase } from './supabaseClient';
import {
  clearPendingSyncChoice, CONTENT_TABLES, getPendingSyncChoice, getSyncChoice, hasLocalData, replaceLocalData, needsSyncChoice, recordSyncChoice, requestSyncChoice,
  type SyncChoice,
} from './syncChoice';
import { applyRemoteSetting, markSettingsSynced, pendingSettings } from './settingsSync';
import type {
  TaskRow, ProjectRow, WorkspaceRow,
  HabitRow, HabitHistoryRow, TaskOrderRow, TimeLogEntry, DetectionRuleRow, MeetingRow,
} from './db';
import { challengeStartedAtForPush, habitDaysFromServer, habitFrequency, pullScope, readPullCursor, settingId, writeExtra, readExtra, writePullCursor, type SyncedSettingKey } from '@pomodoso/types';
import { readSyncEpoch, syncModeFor, SYNC_EPOCH_KEY, writeSyncEpoch, type SyncMode, type TimerMode } from '@pomodoso/types';

const SYNC_LAST_PULL_KEY = 'sync_last_pull';
const pullEntities = (client: IApiClient, since?: string, deviceId?: string) =>
  pullSyncEntities(client, since, deviceId, true);

export type SyncStatus = 'disconnected' | 'connected' | 'syncing' | 'offline' | 'error' | 'device_limit' | 'agent_sync_draining';

// ─── Module-level sync config (set by initSync) ────────────────────────────────
let _config: { token: string; apiUrl: string; userId: string; mode: SyncMode } | null = null;
let _onStatus: ((s: SyncStatus) => void) | null = null;
let _debounceTimer: ReturnType<typeof setTimeout> | null = null;

export function initSync(
  token: string,
  apiUrl: string,
  userId: string,
  mode: SyncMode,
  onStatus: (s: SyncStatus) => void,
) {
  _config = { token, apiUrl, userId, mode };
  _onStatus = onStatus;
}

export function clearSync() {
  _config = null;
  _onStatus = null;
  if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
}

/** Debounced — batches rapid changes (1.5s window).
 *
 *  Also hands the request to the background service worker: the popup dies the
 *  moment the user clicks away, killing this debounce timer — the background
 *  copy survives and guarantees the push happens. */
export function triggerSync(debounceMs = 1500) {
  if (!_config) return;
  notifyBackgroundSync();
  if (_debounceTimer) clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => {
    _debounceTimer = null;
    runSync();
  }, debounceMs);
}

function notifyBackgroundSync() {
  try {
    chrome.runtime.sendMessage({ type: 'sync.request' }).catch(() => {});
  } catch { /* not in an extension context (tests) */ }
}

/** Immediate sync — for Sync Now button. */
export function syncNow() {
  if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
  runSync();
}

/** Network failures (no internet / server unreachable) are not errors the user
 *  should worry about — data stays local and sync retries later. */
function classifyError(err: unknown): SyncStatus {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
  if (err instanceof ApiError && err.status === 403) {
    if (err.message === 'device_limit' || err.message === 'agent_sync_draining') return err.message;
  }
  if (err instanceof TypeError) return 'offline'; // fetch network failure
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) return 'offline';
  return 'error';
}

function runSync() {
  const config = _config;
  const onStatus = _onStatus;
  if (!config || !onStatus) return;
  const { token, apiUrl, userId, mode } = config;
  onStatus('syncing');
  void syncAll(token, apiUrl, userId, mode)
    .then(() => { if (_config === config) onStatus('connected'); })
    .catch((err) => {
      const status = classifyError(err);
      if (status === 'error') console.warn('[sync]', err);
      if (_config === config) onStatus(status);
    });
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** `synced`: this profile now has what the account had. `off`: it doesn't
 *  sync. `waiting`: the merge-or-replace question is still unanswered. */
export type SyncOutcome = 'synced' | 'off' | 'waiting';

/**
 * Whether what other devices wrote is here, or this profile doesn't sync.
 * False when a sync failed or waits for the user's answer, and without a
 * session: a token refresh that fails for a moment also gives none. An app
 * update shouldn't write over rows that may be behind.
 */
export async function catchUpSync(): Promise<boolean> {
  const apiUrl = import.meta.env.VITE_API_URL as string | undefined;
  if (!apiUrl) return true;
  try {
    const session = await ensureFreshSession();
    if (!session) return false;
    let features = ((await db.settings.get('entitlements'))?.value as { features?: { sync: boolean; agent_sync?: boolean } } | undefined)?.features;
    // Nothing cached right after signing in: the plan isn't known yet.
    features ??= (await getMe(new TokenApiClient(apiUrl, session.access_token))).entitlements.features;
    const mode = syncModeFor(features);
    if (mode === 'off') return true;
    const outcome = await syncAll(session.access_token, apiUrl, session.user.id, mode);
    const current = (await getExtensionSupabase().auth.getSession()).data.session;
    return outcome !== 'waiting' && current?.user.id === session.user.id;
  } catch (e) {
    // Another device holds the account's agent mirror: this one doesn't sync.
    return e instanceof ApiError && e.status === 403 && (e.message === 'device_limit' || e.message === 'agent_sync_draining');
  }
}

export async function syncAll(
  accessToken: string,
  apiUrl: string,
  userId: string,
  mode: SyncMode,
): Promise<SyncOutcome> {
  if (mode === 'off') return 'off';
  const client = new TokenApiClient(apiUrl, accessToken);
  // Scoped so the cursor can't outlive the account or the backend it was
  // issued by — switching either invalidates it into a full pull.
  const scope = pullScope(userId, apiUrl);
  const epoch = await localSyncEpoch(scope);
  let outcome: SyncOutcome = 'waiting';
  await syncWithEpochRecovery(client, epoch, async next => {
    const { data: { session } } = await getExtensionSupabase().auth.getSession();
    if (session?.user.id !== userId) throw new Error('The active sync account changed.');
    await resetSyncMetadata(scope, next);
    if (getPendingSyncChoice()?.scope === scope) clearPendingSyncChoice();
  }, async (current, activeEpoch) => {
    outcome = await syncCycle(current, scope, apiUrl, mode, activeEpoch);
  });
  return outcome;
}

async function localSyncEpoch(scope: string): Promise<number> {
  return readSyncEpoch((await db.settings.get(SYNC_EPOCH_KEY))?.value, scope);
}

async function resetSyncMetadata(scope: string, epoch: number): Promise<void> {
  await db.transaction('rw', [...CONTENT_TABLES.map(t => db.table(t)), db.settings], async () => {
    if (await localSyncEpoch(scope) >= epoch) return;
    for (const name of CONTENT_TABLES) {
      if (name !== 'tasks') await db.table(name).toCollection().modify({ syncedAt: undefined });
    }
    await db.tasks.toCollection().modify(task => {
      delete task.syncedAt;
      for (const log of task.deletedTimeLogs ?? []) delete log.syncedAt;
    });
    const keys = (await db.settings.toCollection().primaryKeys()) as string[];
    await db.settings.bulkDelete(keys.filter(key => key === SYNC_LAST_PULL_KEY || key.endsWith('_synced_at')));
    await db.settings.put({ key: SYNC_EPOCH_KEY, value: writeSyncEpoch(scope, epoch) });
  });
}

async function syncCycle(client: IApiClient, scope: string, apiUrl: string, mode: SyncMode, epoch: number): Promise<SyncOutcome> {
  const deviceId = mode === 'agent' ? await getDeviceId() : undefined;
  if (deviceId && !await admitAgentSync(client, deviceId, () => pull(client, scope, epoch, { deviceId, apiUrl, full: true }))) return 'off';

  // A profile with local data signing into an account for the first time has
  // to say whether to combine the two or take the account's copy. Gating
  // here rather than at the call sites is the point: every trigger (the ~25
  // mutation sites' debounce, popup open, the background alarm) funnels
  // through this one function, and any of them merging while the dialog is
  // still open would decide the question for the user.
  let asked = false;
  async function ask(): Promise<SyncOutcome> {
    asked = true;
    // Only a sync that's still live asks: the popup's open-sync can be
    // cancelled (clearSync: signed out, or fresh entitlements without sync)
    // while this await runs, and a question opened after that has no sync to
    // answer it. The service worker has no dialog and never sets _config.
    const config = _config;
    if (config && pullScope(config.userId, config.apiUrl) === scope && getPendingSyncChoice()?.scope !== scope) {
      const available = hasReplaceableSyncContent(await pullEntities(client, undefined, deviceId));
      if (await needsSyncChoice(scope) && _config === config) requestSyncChoice(scope, available);
    }
    return 'waiting';
  }

  const choice = await getSyncChoice(scope);
  if (!choice && await hasLocalData()) return ask();
  // An empty profile has no workspace to push. Don't let a seed arriving
  // after the check above slip into either push of this unconfirmed cycle.
  if (choice) await push(client, scope, epoch, deviceId);
  await pull(client, scope, epoch, deviceId ? { deviceId, apiUrl } : undefined, choice ? undefined : async () => { await ask(); });
  if (!choice) return asked ? 'waiting' : 'synced';
  // Same-named workspaces/habits from other installs / imports converge into
  // one canonical id; if either moved anything, push the result right away.
  const workspacesChanged = await normalizeWorkspaces();
  const habitsChanged = await normalizeHabits();
  if (workspacesChanged || habitsChanged) {
    await push(client, scope, epoch, deviceId);
  }
  return 'synced';
}

/** Records the first-sign-in choice. Replacement never starts with a wipe:
 *  fetch and recheck the complete snapshot, then install it atomically. */
export async function resolveSyncChoiceAndSync(scope: string, choice: SyncChoice): Promise<void> {
  // Credentials come from _config rather than the caller: the dialog can sit
  // open for as long as the user wants to think, and initSync refreshes
  // _config on every session change. A token captured when the dialog opened
  // could have expired by the time they answer.
  const config = _config;
  if (!config) throw new Error('Sync is not configured');
  const { token, apiUrl, userId, mode } = config;
  if (mode === 'off' || pullScope(userId, apiUrl) !== scope) throw new Error('The active sync account changed.');
  if (choice === 'cloud') {
    const epoch = await localSyncEpoch(scope);
    const client = withSyncEpoch(new TokenApiClient(apiUrl, token), epoch);
    const device = mode === 'agent' ? await getDeviceId() : undefined;
    const snapshot = await pullEntities(client, undefined, device);
    const { data: { session } } = await getExtensionSupabase().auth.getSession();
    if (_config !== config || session?.user.id !== userId) throw new Error('The active sync account changed.');
    if (!hasReplaceableSyncContent(snapshot)) {
      requestSyncChoice(scope, false);
      throw new Error('There is no account data to replace this browser’s copy. Nothing was deleted.');
    }
    await replaceLocalData(async () => {
      if (await localSyncEpoch(scope) !== epoch) throw new Error('The sync mirror changed. Try again.');
      await applyPullRows(snapshot, new Set<string>());
      await db.settings.put({ key: SYNC_LAST_PULL_KEY, value: writePullCursor(scope, snapshot.server_time) });
      await recordSyncChoice(scope, choice);
    });
  } else {
    await recordSyncChoice(scope, choice);
  }
  clearPendingSyncChoice();
  await syncAll(token, apiUrl, userId, mode);
}

/** Self-configuring sync for the background service worker. Refreshes the
 *  session if it's near expiry (keeping the extension signed in even with the
 *  popup closed) and reads entitlements from IndexedDB. Returns false when sync
 *  isn't possible (signed out, no entitlement) — the token is still refreshed in
 *  that case, which is what keeps Free users logged in. */
export async function performBackgroundSync(): Promise<boolean> {
  const apiUrl = import.meta.env.VITE_API_URL as string | undefined;
  if (!apiUrl) return false;

  const session = await ensureFreshSession();
  if (!session?.access_token) return false;

  const ent = (await db.settings.get('entitlements'))?.value as
    | { features?: { sync: boolean; agent_sync?: boolean } }
    | undefined;
  const mode = ent?.features ? syncModeFor(ent.features) : 'off';
  if (mode === 'off') return false;

  await syncAll(session.access_token, apiUrl, session.user.id, mode);
  return true;
}

export async function useThisDeviceForAgentSync(): Promise<void> {
  const config = _config;
  if (config?.mode !== 'agent') return;
  const client = new TokenApiClient(config.apiUrl, config.token);
  await switchAgentSyncDevice(client, await getDeviceId());
  if (_config === config) syncNow();
}

type BeaconTarget = { apiUrl: string; token: string; userId: string };

/** Check the cached
 *  entitlement first, so Free and limited users never trigger a session
 *  refresh or a push, then resolve the session like background sync. */
async function workerBeaconTarget(): Promise<BeaconTarget | null> {
  const apiUrl = import.meta.env.VITE_API_URL as string | undefined;
  if (!apiUrl) return null;
  const ent = (await db.settings.get('entitlements'))?.value as
    | { features?: { sync: boolean; agent_sync?: boolean } }
    | undefined;
  if (!ent?.features || syncModeFor(ent.features) !== 'full') return null;
  const session = await ensureFreshSession();
  if (!session?.access_token) return null;
  return { apiUrl, token: session.access_token, userId: session.user.id };
}

type BeaconValue = { started_at: string; mode: string; task_id: string | null; timezone: string; duration_seconds: number | null } | null;

// Beacon writes run one at a time, each stamped when it was requested, so a
// quick start → stop can't reach the server as stop → start (LWW keeps the
// later `updated_at`).
let beaconChain: Promise<void> = Promise.resolve();
function queueBeacon(resolveTarget: () => Promise<BeaconTarget | null>, value: BeaconValue): Promise<void> {
  const requestedAt = now();
  const run = async () => {
    const target = await resolveTarget();
    if (!target) return;
    const { apiUrl, token, userId } = target;
    const client = withSyncEpoch(new TokenApiClient(apiUrl, token), await localSyncEpoch(pullScope(userId, apiUrl)));
    const entity: SyncEntity = {
      table: 'user_setting',
      id: settingId('active_timer'),
      data: { key: 'active_timer', value: value ? { ...value, device_id: await getDeviceId() } : null },
      updated_at: requestedAt,
      deleted_at: value ? null : requestedAt,
    };
    await pushEntities(client, { entities: [entity] }).catch(() => {});
  };
  // Best effort: a missing session or network error never surfaces.
  const safe = () => run().catch(() => {});
  beaconChain = beaconChain.then(safe);
  return beaconChain;
}

const beaconValue = (startedAt: string, mode: string, taskId: string | null, timezone: string, durationSeconds: number | null): BeaconValue =>
  ({ started_at: startedAt, mode, task_id: taskId, timezone, duration_seconds: durationSeconds });

/** The Pro `active_timer` beacon. Worker only: it stamps inside the timer
 *  queue for every source (popup and bridge) and is the one context that
 *  refreshes the session. */
export function pushActiveTimerFromWorker(startedAt: string, mode: string, taskId: string | null, timezone: string, durationSeconds: number | null) {
  return queueBeacon(workerBeaconTarget, beaconValue(startedAt, mode, taskId, timezone, durationSeconds));
}
export function clearActiveTimerFromWorker() {
  return queueBeacon(workerBeaconTarget, null);
}

// ─── Push ─────────────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function push(client: IApiClient, scope: string, epoch: number, syncDeviceId?: string): Promise<void> {
  const entities: SyncEntity[] = [];

  // Tasks/habits with no workspace get pushed under a deterministic fallback:
  // the oldest (lowest-id) non-deleted workspace.
  const allWorkspaces = (await db.workspaces.filter(w => !w.deletedAt && UUID_RE.test(w.id)).toArray())
    .sort((a, b) => a.id.localeCompare(b.id));
  const fallbackWsId = allWorkspaces[0]?.id;

  // Workspaces (including tombstoned ones — deletions must propagate)
  const workspaces = await db.workspaces
    .filter(w => UUID_RE.test(w.id) && (!w.syncedAt || w.syncedAt < w.updatedAt))
    .toArray();
  for (const w of workspaces) {
    entities.push(toEntity('workspace', w.id, w.updatedAt, w.deletedAt ?? null, {
      name: w.name, color: w.color,
    }));
  }

  if (!fallbackWsId) {
    // No valid workspace yet (first run before the default-ws UUID migration) —
    // push nothing workspace-scoped; next sync picks it up.
    if (entities.length) await pushEntities(client, { entities }, syncDeviceId);
    return;
  }

  const wsOf = (id: string | null | undefined): string =>
    id && UUID_RE.test(id) ? id : fallbackWsId;

  // Projects
  const projects = await db.projects
    .filter(p => !p.syncedAt || p.syncedAt < p.updatedAt)
    .toArray();
  for (const p of projects) {
    entities.push(toEntity('project', p.id, p.updatedAt, p.deletedAt ?? null, {
      name: p.name, color: p.color, workspace_id: wsOf(p.workspaceId),
      end_date: p.endDate ?? null,
    }));
  }

  // Tasks + their time logs (pomodoro sessions)
  const deviceId = await getDeviceId();
  const taskRows = await db.tasks.toArray();
  const tasks = taskRows.filter(t => !t.syncedAt || t.syncedAt < t.updatedAt);
  const sentTimeDeletes = new Map<string, Set<string>>();
  for (const t of taskRows) {
    for (const log of t.deletedTimeLogs ?? []) {
      if (log.syncedAt || !UUID_RE.test(log.id)) continue;
      const ids = sentTimeDeletes.get(t.id) ?? new Set<string>();
      ids.add(log.id);
      sentTimeDeletes.set(t.id, ids);
      entities.push(toEntity('pomodoro_session', log.id, log.deletedAt, log.deletedAt, {
        workspace_id: wsOf(t.workspaceId),
        task_id: t.id,
        started_at: log.deletedAt,
        mode: 'stopwatch',
        kind: 'focus',
        status: 'completed',
      }));
    }
  }
  for (const t of tasks) {
    const ws = wsOf(t.workspaceId);
    entities.push(toEntity('task', t.id, t.updatedAt, t.deletedAt ?? null, {
      title: t.title, status: t.status, notes: t.notes ?? '',
      workspace_id: ws,
      project_id: t.projectId ?? null,
      parent_id: t.parentId ?? null,
      ticket_id: t.ticketId ?? null,
      extra: taskExtra(t),
    }));
    const deletedIds = new Set((t.deletedTimeLogs ?? []).map(log => log.id));
    for (const log of t.timeLogs ?? []) {
      if (!UUID_RE.test(log.id) || deletedIds.has(log.id)) continue;
      entities.push(toEntity('pomodoro_session', log.id, log.startedAt, null, {
        workspace_id: ws,
        task_id: t.id,
        ticket_id: t.ticketId ?? null,
        mode: log.mode,
        started_at: log.startedAt,
        duration_seconds: log.durationSeconds,
        kind: 'focus',
        status: 'completed',
        device_id: deviceId,
      }));
    }
  }

  // Meetings (workspace-scoped, like tasks)
  const meetings = await db.meetings
    .filter(m => !m.syncedAt || m.syncedAt < m.updatedAt)
    .toArray();
  for (const m of meetings) {
    entities.push(toEntity('meeting', m.id, m.updatedAt, m.deletedAt ?? null, {
      workspace_id: wsOf(m.workspaceId),
      title: m.title,
      time: m.time,
      duration_minutes: m.durationMinutes,
      logged_minutes: m.loggedMinutes ?? null,
      logged: m.logged,
      track_mode: m.trackMode,
      project_id: m.projectId ?? null,
      google_event_id: m.googleEventId ?? null,
      extra: meetingExtra(m),
    }));
  }

  // Habits
  const habits = await db.habits
    .filter(h => !h.syncedAt || h.syncedAt < h.updatedAt)
    .toArray();
  // Habits are user-global — not pinned to a workspace.
  for (const h of habits) {
    entities.push(toEntity('habit', h.id, h.updatedAt, h.deletedAt ?? null, {
      name: h.name, icon: h.icon, kind: h.kind,
      target_count: h.goal ?? null,
      workspace_id: h.workspaceId ?? null,
      extra: habitExtra(h),
      ...habitFrequency(h.days),
    }));
  }

  // Habit history (user-global)
  const history = await db.habitHistory
    .filter(r => !r.syncedAt || r.syncedAt < r.updatedAt)
    .toArray();
  for (const r of history) {
    // Always recompute the id from (habit, date) — heals any stored id that
    // predates the collision fix so it can't keep colliding on the server PK.
    const id = habitLogId(r.habitId, r.date);
    if (r.id !== id) await db.habitHistory.put({ ...r, id });
    entities.push(toEntity('habit_log', id, r.updatedAt, null, {
      habit_id: r.habitId, date: r.date,
      value: r.count ?? (r.done ? 1 : 0),
      completed_at: r.completedAt ?? null,
    }));
  }

  // Task orders (Today/Priorities membership — one row per workspace)
  const orders = await db.taskOrders
    .filter(o => UUID_RE.test(o.wsId) && (!o.syncedAt || !o.updatedAt || o.syncedAt < o.updatedAt))
    .toArray();
  for (const o of orders) {
    entities.push(toEntity('task_order', o.wsId, o.updatedAt, null, {
      workspace_id: o.wsId,
      priority_ids: o.priorityIds,
      today_ids: o.todayIds,
      backlog_ids: o.backlogIds ?? [],
    }));
  }

  // Detection rules (user-global) — string ids, never gated through UUID_RE
  const rules = await db.detectionRules
    .filter(r => !r.syncedAt || r.syncedAt < r.updatedAt)
    .toArray();
  for (const r of rules) {
    entities.push(toEntity('detection_rule', r.id, r.updatedAt, r.deletedAt ?? null, {
      name: r.name, url_pattern: r.urlPattern, active: r.active,
      kind: r.kind, preset_id: r.presetId ?? null,
    }));
  }

  // Achievements (user-global history) — append-only, so a dirty row is either
  // a new award or one whose habit was deleted elsewhere.
  const achievements = await db.achievements
    .filter(a => !a.syncedAt || a.syncedAt < a.updatedAt)
    .toArray();
  for (const a of achievements) {
    entities.push(toEntity('achievement', a.id, a.updatedAt, a.deletedAt ?? null, {
      kind: a.kind,
      earned_on: a.earnedOn,
      habit_id: a.habitId ?? null,
    }));
  }

  // Plugins and their records (user-global). Plugins go first in the batch;
  // the server also pushes them before records, for the foreign key.
  const plugins = await db.plugins
    .filter(p => !p.syncedAt || p.syncedAt < p.updatedAt)
    .toArray();
  for (const p of plugins) {
    entities.push(toEntity('plugin', p.id, p.updatedAt, p.deletedAt ?? null, pluginSyncData(p)));
  }
  const pluginRecords = await db.pluginRecords
    .filter(r => !r.syncedAt || r.syncedAt < r.updatedAt)
    .toArray();
  for (const r of pluginRecords) {
    entities.push(toEntity('plugin_record', r.id, r.updatedAt, r.deletedAt ?? null, pluginRecordSyncData(r)));
  }

  // Settings
  const settings = await pendingSettings(db.settings);
  for (const s of settings) {
    entities.push(toEntity('user_setting', settingId(s.key as SyncedSettingKey), s.updatedAt, null, {
      key: s.key, value: s.value,
    }));
  }

  // Device heartbeat — registers this install and reports version + last sync
  entities.push(toEntity('device', deviceId, now(), null, {
    kind: 'extension',
    name: detectBrowser(),
    browser: detectBrowser(),
    version: typeof chrome !== 'undefined' && chrome.runtime?.getManifest
      ? chrome.runtime.getManifest().version
      : '',
    synced: true,
  }));

  await pushEntities(client, { entities }, syncDeviceId);
  await db.transaction('rw', [...CONTENT_TABLES.map(t => db.table(t)), db.settings], async () => {
    if (await localSyncEpoch(scope) === epoch) await markSynced();
  });

  async function markSynced(): Promise<void> {
    // Mark all as synced
    const ts = now();
    setApplyingRemote(true);
    try {
      if (workspaces.length) await db.workspaces.where('id').anyOf(workspaces.map(w => w.id)).modify({ syncedAt: ts });
      if (projects.length)   await db.projects.where('id').anyOf(projects.map(p => p.id)).modify({ syncedAt: ts });
      if (tasks.length)      await db.tasks.where('id').anyOf(tasks.map(t => t.id)).modify({ syncedAt: ts });
      if (sentTimeDeletes.size) await db.tasks.where('id').anyOf([...sentTimeDeletes.keys()]).modify(t => {
        const sent = sentTimeDeletes.get(t.id);
        for (const log of t.deletedTimeLogs ?? []) if (sent?.has(log.id)) log.syncedAt = ts;
      });
      if (meetings.length)   await db.meetings.where('id').anyOf(meetings.map(m => m.id)).modify({ syncedAt: ts });
      if (habits.length)     await db.habits.where('id').anyOf(habits.map(h => h.id)).modify({ syncedAt: ts });
      if (rules.length)      await db.detectionRules.where('id').anyOf(rules.map(r => r.id)).modify({ syncedAt: ts });
      if (achievements.length) await db.achievements.where('id').anyOf(achievements.map(a => a.id)).modify({ syncedAt: ts });
      // Only the version that was uploaded: a row edited while the request was
      // in flight keeps its newer updatedAt dirty and goes out next push.
      const sentPlugins = new Map(plugins.map(p => [p.id, p.updatedAt]));
      const sentRecords = new Map(pluginRecords.map(r => [r.id, r.updatedAt]));
      if (plugins.length) {
        await db.plugins.where('id').anyOf([...sentPlugins.keys()]).modify(p => {
          if (p.updatedAt === sentPlugins.get(p.id)) p.syncedAt = ts;
        });
      }
      if (pluginRecords.length) {
        await db.pluginRecords.where('id').anyOf([...sentRecords.keys()]).modify(r => {
          if (r.updatedAt === sentRecords.get(r.id)) r.syncedAt = ts;
        });
      }
      for (const r of history) {
        await db.habitHistory.where('[habitId+date]').equals([r.habitId, r.date]).modify({ syncedAt: ts });
      }
      for (const o of orders) {
        await db.taskOrders.where('wsId').equals(o.wsId).modify({ syncedAt: ts });
      }
      await markSettingsSynced(db.settings, settings);
    } finally {
      setApplyingRemote(false);
    }
  }
}

function taskExtra(t: TaskRow): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  writeExtra(extra, 'description', t.description);
  writeExtra(extra, 'links', t.links);
  writeExtra(extra, 'noteEntries', t.noteEntries);
  writeExtra(extra, 'preferredMode', t.preferredMode);
  writeExtra(extra, 'recurrence', t.recurrence ?? null);
  writeExtra(extra, 'completedDates', t.completedDates);
  writeExtra(extra, 'statusId', t.statusId);
  // Null when unset so a cleared date (it arrived, or was removed) travels.
  writeExtra(extra, 'scheduledFor', t.scheduledFor ?? null);
  writeExtra(extra, 'thisWeekAt', t.thisWeekAt ?? null);
  writeExtra(extra, 'thisWeekResolvedAt', t.thisWeekResolvedAt ?? null);
  return extra;
}

function meetingExtra(m: MeetingRow): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  writeExtra(extra, 'notes', m.notes);
  writeExtra(extra, 'description', m.description);
  writeExtra(extra, 'recurringEventId', m.recurringEventId);
  writeExtra(extra, 'recurringLabel', m.recurringLabel);
  writeExtra(extra, 'calendarId', m.calendarId);
  writeExtra(extra, 'calendarName', m.calendarName);
  writeExtra(extra, 'calendarColor', m.calendarColor);
  return extra;
}

function habitExtra(h: HabitRow): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  writeExtra(extra, 'createdAt', h.createdAt);
  writeExtra(extra, 'unit', h.unit);
  writeExtra(extra, 'unitAmount', h.unitAmount);
  writeExtra(extra, 'timeUnit', h.timeUnit);
  writeExtra(extra, 'timer', h.timer ? true : undefined);
  // Null when active, so unarchiving travels.
  writeExtra(extra, 'archivedAt', h.archivedAt ?? null);
  writeExtra(extra, 'endDate', h.endDate);
  // Explicitly null rather than omitted when disabled, so the clear travels.
  // This used to be the one field written that way — writeExtra now gives
  // every field the same property, which is what the note here originally
  // asked for.
  writeExtra(extra, 'challengeLengthDays', h.challengeLengthDays ?? null);
  // Deliberately NOT `?? null`: per writeExtra's contract an explicit null means
  // "the user cleared this", which would wipe a real order held by another
  // device. A habit with no local order simply omits the field.
  writeExtra(extra, 'sortOrder', h.sortOrder);
  writeExtra(extra, 'challengeStartedAt', challengeStartedAtForPush(h.challengeLengthDays, h.challengeStartedAt));
  // Explicitly null when absent, so clearing it (Go again, Start over) travels
  // rather than leaving another device showing a run as finished.
  writeExtra(extra, 'challengeCompletedAt', h.challengeCompletedAt ?? null);
  writeExtra(extra, 'challengeSkippedDays', h.challengeSkippedDays ?? []);
  return extra;
}

function detectBrowser(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Brave/.test(ua)) return 'Brave';
  if (/Arc\//.test(ua)) return 'Arc';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Browser';
}

// ─── Pull ─────────────────────────────────────────────────────────────────────

/**
 * A running habit clock follows what a pull changed: when its habit (a new
 * goal) or one of its logs (time added elsewhere) came in, its goal moment is
 * worked out again. Left alone, a goal raised on another device would still
 * be announced, and saved as done, at the old moment.
 */
async function followRunningClock(entities: SyncEntity[]): Promise<void> {
  const clock = await readHabitTimer();
  if (!clock) return;
  const touched = entities.some(e =>
    (e.table === 'habit' && e.id === clock.habitId)
    || (e.table === 'habit_log' && String(e.data['habit_id'] ?? '') === clock.habitId));
  if (touched) await rebaseHabitTimer(clock.habitId);
}

async function pull(
  client: IApiClient, scope: string, epoch: number, limited?: { deviceId: string; apiUrl: string; full?: boolean },
  onLocalData?: () => Promise<void>,
): Promise<PullResponse> {
  const sinceRow = await db.settings.get(SYNC_LAST_PULL_KEY);
  const since = limited?.full ? undefined : readPullCursor(sinceRow?.value as string | undefined, scope);
  const response = limited?.full ? await pullFinalEntities(client, limited.deviceId) : await pullEntities(client, since, limited?.deviceId);
  if (limited) {
    const { data: { session } } = await getExtensionSupabase().auth.getSession();
    if (!session || pullScope(session.user.id, limited.apiUrl) !== scope) throw new Error('The active sync account changed.');
  }

  // Habits whose clock this pull found it must stop, stopped once it has all
  // landed. Local to the pull: the popup and the background can each be in
  // the middle of one, and a shared list could be cleared under the other.
  const clockStops = new Set<string>();
  const applied = await db.transaction('rw', [...CONTENT_TABLES.map(t => db.table(t)), db.settings], async () => {
    if (await localSyncEpoch(scope) !== epoch) throw new Error('The sync mirror changed. Try again.');
    // A popup can finish bootstrapping during the download. Don't combine
    // its data with the account before the user answers, even locally.
    if (onLocalData && await needsSyncChoice(scope)) return false;
    await applyPullRows(response, clockStops);
    await db.settings.put({ key: SYNC_LAST_PULL_KEY, value: writePullCursor(scope, response.server_time) });
    return true;
  });
  if (!applied) {
    await onLocalData?.();
    return response;
  }
  for (const habitId of clockStops) await stopHabitTimer(habitId);
  await followRunningClock(response.entities);

  await mergeDuplicatePluginInstalls();
  return response;
}

async function applyPullRows(response: PullResponse, clockStops: Set<string>): Promise<void> {
  setApplyingRemote(true);
  try {
    for (const entity of response.entities) await applyEntity(entity, clockStops);
  } finally {
    setApplyingRemote(false);
  }
}

/**
 * The same plugin installed on two devices while offline arrives as two
 * live installs; fold them into one (see planDuplicateMerge). Written as
 * local edits, so the result pushes and every device converges.
 */
async function mergeDuplicatePluginInstalls(): Promise<void> {
  await db.transaction('rw', db.plugins, db.pluginRecords, async () => {
    const plugins = await db.plugins.toArray();
    const live = new Map<string, number>();
    for (const p of plugins) if (!p.deletedAt) live.set(p.slug, (live.get(p.slug) ?? 0) + 1);
    if (![...live.values()].some(n => n > 1)) return;
    const plan = planDuplicateMerge(plugins, await db.pluginRecords.toArray(), now());
    await db.plugins.bulkPut(plan.plugins);
    await db.pluginRecords.bulkPut(plan.records);
  });
}

/** `clockStops` collects habits whose running clock must stop after the pull. */
async function applyEntity(entity: SyncEntity, clockStops?: Set<string>): Promise<void> {
  const { table, id, data, updated_at, deleted_at } = entity;
  const syncedAt = updated_at;

  switch (table) {
    case 'workspace': {
      const existing = await db.workspaces.get(id);
      if (existing && existing.updatedAt >= updated_at) return;
      const row: WorkspaceRow = {
        id,
        name: String(data['name'] ?? 'Workspace'),
        color: String(data['color'] ?? '#6366f1'),
        updatedAt: updated_at, syncedAt,
        ...(deleted_at ? { deletedAt: deleted_at } : {}),
      };
      await db.workspaces.put(row);
      break;
    }

    case 'project': {
      const existing = await db.projects.get(id);
      if (existing && existing.updatedAt >= updated_at) return;
      const endDate = (data['end_date'] as string | null) ?? null;
      const row: ProjectRow = {
        id,
        name: String(data['name'] ?? ''),
        color: String(data['color'] ?? '#6366f1'),
        workspaceId: (data['workspace_id'] as string | null) ?? null,
        ...(endDate ? { endDate } : {}),
        updatedAt: updated_at, syncedAt,
        ...(deleted_at ? { deletedAt: deleted_at } : {}),
      };
      await db.projects.put(row);
      break;
    }

    case 'task': {
      const existing = await db.tasks.get(id);
      if (existing && existing.updatedAt >= updated_at) return;
      const extra = (data['extra'] ?? {}) as Record<string, unknown>;
      // readExtra rather than `?? existing`: the old form treated a cleared
      // field (null, or an emptied array) as "nothing came from the server"
      // and put the local value back, so clears never propagated.
      const description = readExtra(extra, 'description', existing?.description);
      const links = readExtra(extra, 'links', existing?.links);
      const noteEntries = readExtra(extra, 'noteEntries', existing?.noteEntries);
      const preferredMode = readExtra(extra, 'preferredMode', existing?.preferredMode);
      const recurrence = readExtra(extra, 'recurrence', existing?.recurrence);
      const completedDates = readExtra(extra, 'completedDates', existing?.completedDates);
      const statusId = readExtra(extra, 'statusId', existing?.statusId);
      const scheduledFor = readExtra<string | null | undefined>(extra, 'scheduledFor', existing?.scheduledFor);
      const thisWeekAt = readExtra<string | null | undefined>(extra, 'thisWeekAt', existing?.thisWeekAt);
      const thisWeekResolvedAt = readExtra<string | null | undefined>(extra, 'thisWeekResolvedAt', existing?.thisWeekResolvedAt);
      const row: TaskRow = {
        ...(existing ?? {}),
        id,
        title: String(data['title'] ?? ''),
        status: (data['status'] as TaskRow['status']) ?? 'todo',
        notes: String(data['notes'] ?? ''),
        workspaceId: (data['workspace_id'] as string | null) ?? null,
        projectId: (data['project_id'] as string | null) ?? null,
        parentId: (data['parent_id'] as string | null) ?? null,
        ticketId: (data['ticket_id'] as string | null) ?? null,
        ...(description !== undefined ? { description } : {}),
        ...(links !== undefined ? { links } : {}),
        ...(noteEntries !== undefined ? { noteEntries } : {}),
        ...(preferredMode !== undefined ? { preferredMode } : {}),
        recurrence: recurrence ?? undefined,
        ...(completedDates !== undefined ? { completedDates } : {}),
        ...(statusId !== undefined ? { statusId } : {}),
        // Explicitly undefined when cleared: the row spreads `existing`, which
        // would otherwise keep a date the sender removed.
        scheduledFor: scheduledFor ?? undefined,
        thisWeekAt: thisWeekAt ?? undefined,
        thisWeekResolvedAt: thisWeekResolvedAt ?? undefined,
        updatedAt: updated_at, syncedAt,
        ...(deleted_at ? { deletedAt: deleted_at } : {}),
      };
      await db.tasks.put(row);
      break;
    }

    case 'pomodoro_session': {
      // Sessions from other devices merge into the owning task's timeLogs.
      const taskId = data['task_id'] as string | null;
      if (!taskId) return;
      const task = await db.tasks.get(taskId);
      if (!task) return;
      const deleted = task.deletedTimeLogs ?? [];
      const recorded = deleted.find(log => log.id === id);
      if (deleted_at) {
        if (recorded?.syncedAt && !(task.timeLogs ?? []).some(l => l.id === id)) return;
        await db.tasks.update(taskId, {
          timeLogs: (task.timeLogs ?? []).filter(l => l.id !== id),
          deletedTimeLogs: [...deleted.filter(log => log.id !== id), { id, deletedAt: deleted_at, syncedAt }],
        });
        return;
      }
      if (recorded || (task.timeLogs ?? []).some(l => l.id === id)) return;
      const entry: TimeLogEntry = {
        id,
        startedAt: String(data['started_at'] ?? updated_at),
        durationSeconds: Number(data['duration_seconds'] ?? 0),
        mode: ((data['mode'] as TimerMode) ?? 'pomodoro'),
      };
      const timeLogs = [...(task.timeLogs ?? []), entry]
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      // Deliberately not bumping updatedAt: merging remote sessions must not
      // mark the task dirty (the session is already on the server).
      await db.tasks.update(taskId, { timeLogs });
      break;
    }

    case 'task_order': {
      const existing = await db.taskOrders.get(id);
      if (existing?.updatedAt && existing.updatedAt >= updated_at) return;
      const row: TaskOrderRow = {
        wsId: id,
        priorityIds: ((data['priority_ids'] as string[]) ?? []),
        todayIds: ((data['today_ids'] as string[]) ?? []),
        backlogIds: ((data['backlog_ids'] as string[]) ?? []),
        updatedAt: updated_at,
        syncedAt,
      };
      await db.taskOrders.put(row);
      break;
    }

    // Plugin timestamps are compared and stored in the client's ISO form:
    // the server writes whole seconds without ".000", and as text "…00Z"
    // sorts after a newer "…00.800Z".
    case 'plugin': {
      const updatedAt = iso(updated_at, updated_at);
      const existing = await db.plugins.get(id);
      if (existing && existing.updatedAt >= updatedAt) return;
      await db.plugins.put(pluginFromSync({ id, updatedAt, deletedAt: deleted_at ? iso(deleted_at, deleted_at) : null }, data));
      break;
    }

    case 'plugin_record': {
      const updatedAt = iso(updated_at, updated_at);
      const existing = await db.pluginRecords.get(id);
      if (existing && existing.updatedAt >= updatedAt) return;
      await db.pluginRecords.put(pluginRecordFromSync({ id, updatedAt, deletedAt: deleted_at ? iso(deleted_at, deleted_at) : null }, data));
      break;
    }

    case 'achievement': {
      const existing = await db.achievements.get(id);
      if (existing && existing.updatedAt >= updated_at) return;
      await db.achievements.put({
        id,
        kind: String(data['kind'] ?? ''),
        earnedOn: String(data['earned_on'] ?? '').slice(0, 10),
        ...(data['habit_id'] ? { habitId: data['habit_id'] as string } : {}),
        createdAt: existing?.createdAt ?? updated_at,
        updatedAt: updated_at,
        syncedAt,
        ...(deleted_at ? { deletedAt: deleted_at } : {}),
      });
      break;
    }

    case 'habit': {
      const existing = await db.habits.get(id);
      if (existing && existing.updatedAt >= updated_at) return;
      const days = habitDaysFromServer(
        String(data['frequency'] ?? 'daily'),
        data['frequency_days'] as string | null | undefined,
      );
      // Extra fields come straight from the (always-complete) incoming payload —
      // no fallback to `existing`, so turning a field OFF (time unit, end date,
      // unit) propagates instead of sticking to the old value. streakLabel is
      // UI-only (never synced), so it's the one thing kept from existing.
      const hExtra = (data['extra'] ?? {}) as Record<string, unknown>;
      const row: HabitRow = {
        id,
        // createdAt is immutable, so unlike the other extras it falls back to
        // the existing/local value (then updated_at) rather than dropping.
        createdAt: (hExtra['createdAt'] as string | undefined) ?? existing?.createdAt ?? updated_at,
        name: String(data['name'] ?? ''),
        icon: (data['icon'] as HabitRow['icon']) ?? 'water',
        kind: (data['kind'] as HabitRow['kind']) ?? 'boolean',
        days,
        streakLabel: existing?.streakLabel ?? '',
        workspaceId: (data['workspace_id'] as string | null) ?? null,
        updatedAt: updated_at, syncedAt,
        ...(data['target_count'] != null ? { goal: data['target_count'] as number } : {}),
        ...(hExtra['unit'] !== undefined ? { unit: hExtra['unit'] as string } : {}),
        ...(hExtra['unitAmount'] !== undefined ? { unitAmount: hExtra['unitAmount'] as number } : {}),
        ...(hExtra['timeUnit'] ? { timeUnit: true } : {}),
        ...(hExtra['timer'] ? { timer: true } : {}),
        ...(typeof hExtra['archivedAt'] === 'string' && hExtra['archivedAt'] ? { archivedAt: hExtra['archivedAt'] } : {}),
        ...(hExtra['endDate'] ? { endDate: hExtra['endDate'] as string } : {}),
        ...(hExtra['challengeLengthDays'] ? { challengeLengthDays: hExtra['challengeLengthDays'] as number } : {}),
        // 0 is a legitimate order, so this tests the type rather than truthiness.
        ...(typeof hExtra['sortOrder'] === 'number' ? { sortOrder: hExtra['sortOrder'] } : {}),
        ...(hExtra['challengeStartedAt'] ? { challengeStartedAt: hExtra['challengeStartedAt'] as string } : {}),
        ...(hExtra['challengeCompletedAt'] ? { challengeCompletedAt: hExtra['challengeCompletedAt'] as string } : {}),
        ...(Array.isArray(hExtra['challengeSkippedDays']) ? { challengeSkippedDays: hExtra['challengeSkippedDays'] as string[] } : {}),
        ...(deleted_at ? { deletedAt: deleted_at } : {}),
      };
      await db.habits.put(row);
      // Archived, or no longer a timer, on another device: a clock running on
      // it here stops (and saves its time), so it can't keep counting unseen.
      // After the whole pull, not here: the habit's newer logs may come later
      // in the same batch, and the time has to add to them, not to the stale
      // count (whose fresh timestamp would then make the pull skip them).
      if (row.archivedAt || !row.timer) clockStops?.add(id);
      break;
    }

    case 'habit_log': {
      const habitId = String(data['habit_id'] ?? '');
      const date = String(data['date'] ?? '');
      if (!habitId || !date) return;
      const existing = await db.habitHistory.get([habitId, date]);
      if (existing && existing.updatedAt >= updated_at) return;
      const value = Number(data['value'] ?? 0);
      const completedAt = (data['completed_at'] as string | null) ?? undefined;
      const row: HabitHistoryRow = {
        id,
        habitId, date,
        count: value,
        done: value > 0,
        ...(completedAt !== undefined ? { completedAt } : {}),
        updatedAt: updated_at, syncedAt,
      };
      await db.habitHistory.put(row);
      break;
    }

    case 'meeting': {
      const existing = await db.meetings.get(id);
      if (existing && existing.updatedAt >= updated_at) return;
      const mExtra = (data['extra'] ?? {}) as Record<string, unknown>;
      const time = String(data['time'] ?? updated_at);
      const row: MeetingRow = {
        id,
        title: String(data['title'] ?? ''),
        time,
        durationMinutes: Number(data['duration_minutes'] ?? 0),
        trackMode: (data['track_mode'] as MeetingRow['trackMode']) ?? 'once',
        logged: Boolean(data['logged'] ?? false),
        projectId: (data['project_id'] as string | null) ?? null,
        notes: String(mExtra['notes'] ?? ''),
        workspaceId: (data['workspace_id'] as string | null) ?? null,
        past: new Date(time).getTime() < Date.now(),
        updatedAt: updated_at, syncedAt,
        ...(data['logged_minutes'] != null ? { loggedMinutes: Number(data['logged_minutes']) } : {}),
        ...(data['google_event_id'] ? { googleEventId: String(data['google_event_id']) } : {}),
        ...(mExtra['description'] !== undefined ? { description: String(mExtra['description']) } : {}),
        ...(mExtra['recurringEventId'] ? { recurringEventId: String(mExtra['recurringEventId']) } : {}),
        ...(mExtra['recurringLabel'] ? { recurringLabel: String(mExtra['recurringLabel']) } : {}),
        ...(mExtra['calendarId'] ? { calendarId: String(mExtra['calendarId']) } : {}),
        ...(mExtra['calendarName'] ? { calendarName: String(mExtra['calendarName']) } : {}),
        ...(mExtra['calendarColor'] ? { calendarColor: String(mExtra['calendarColor']) } : {}),
        ...(deleted_at ? { deletedAt: deleted_at } : {}),
      };
      await db.meetings.put(row);
      break;
    }

    case 'detection_rule': {
      const existing = await db.detectionRules.get(id);
      if (existing && existing.updatedAt >= updated_at) return;
      const row: DetectionRuleRow = {
        id,
        name: String(data['name'] ?? ''),
        urlPattern: String(data['url_pattern'] ?? ''),
        active: Boolean(data['active'] ?? true),
        kind: (data['kind'] as DetectionRuleRow['kind']) ?? 'custom',
        ...(data['preset_id'] ? { presetId: String(data['preset_id']) } : {}),
        updatedAt: updated_at, syncedAt,
        ...(deleted_at ? { deletedAt: deleted_at } : {}),
      };
      await db.detectionRules.put(row);
      break;
    }

    case 'user_setting': {
      const key = String(data['key'] ?? '');
      if (!key) return;
      const value = data['value'];

      if (key === 'active_timer') {
        // Store as a local setting so the popup can show "running on another device"
        if (deleted_at || value === null) {
          await db.settings.delete('active_timer_remote');
        } else {
          const beaconDevice = (value as { device_id?: string }).device_id;
          if (beaconDevice && beaconDevice === await getDeviceId()) {
            // Our own beacon echoed back — not a remote timer
            await db.settings.delete('active_timer_remote');
            return;
          }
          const existing = await db.settings.get('active_timer_remote');
          const existingUpdatedAt = (existing?.value as { updated_at?: string } | undefined)?.updated_at;
          if (!existingUpdatedAt || existingUpdatedAt < updated_at) {
            await db.settings.put({ key: 'active_timer_remote', value: { ...value as object, updated_at } });
          }
        }
        return;
      }

      await applyRemoteSetting(db.settings, key, value, updated_at);
      break;
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toEntity(
  table: string, id: string, updatedAt: string | undefined,
  deletedAt: string | null | undefined, data: Record<string, unknown>,
): SyncEntity {
  // Guard against old IndexedDB rows that predate the SyncMeta fields:
  // undefined updatedAt → JSON.stringify omits the key → serde "missing field" → 422.
  return { table, id, data, updated_at: updatedAt ?? now(), deleted_at: deletedAt ?? null };
}

