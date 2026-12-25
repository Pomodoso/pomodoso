import { SYNC_EPOCH_KEY, SYNCED_SETTING_KEYS } from '@pomodoso/types';
import { APP_TIMER_SAVED_KEY } from '@pomodoso/types/plugins/timer-state';
import { APP_HABIT_COUNTED_KEY, HABIT_LINK_KEY, habitLinkId, withoutHabitLink } from '@pomodoso/types/plugins/habit-link';
import { db, normalizeWorkspaces, now, sanitizeHabitData } from './db';
import { dropAppTimer } from './appTimer';
import { dropHabitTimer } from './habitTimer';
import type { HabitRow, HabitHistoryRow, PluginRow, ProjectRow, TaskRow, WorkspaceRow } from './db';

// auth_session contains JWT tokens — never export.
// device_id identifies this install — importing it would clone another device's identity.
// entitlements / sync_last_pull / *_synced_at are sync state: importing them makes the
// sync engine believe data is already synced (or pulled), so nothing gets pushed and
// incremental pulls skip server rows — that's how imported projects "disappeared".
// sync_choice records an answer given on the device that made the backup, about that
// device's data. Importing it would answer the question on behalf of a profile that
// was never asked — and answering 'cloud' would wipe the rows just restored.
const EXCLUDED_SETTINGS = new Set([
  // Google's access and refresh tokens: a backup is a file the user keeps
  // anywhere, and a restore on another device means connecting Calendar
  // again there. calendar_lists is that connection's list of calendars, so it
  // stays with the connection: restoring another account's list next to this
  // device's connection would mix the two.
  'calendar_connections',
  'calendar_lists',
  'calendar_last_synced',
  // What this device's selected calendars returned (SEEN_EVENTS_KEY).
  'calendar_seen_events',
  'auth_session',
  'entitlements',
  'device_id',
  'sync_last_pull',
  'sync_choice',
  SYNC_EPOCH_KEY,
  // Which app entries already counted toward a habit today, on this device.
  APP_HABIT_COUNTED_KEY,
  // The app clock run already saved (appTimerBackground.ts).
  APP_TIMER_SAVED_KEY,
]);
const isExcludedSetting = (key: string) =>
  EXCLUDED_SETTINGS.has(key) || key.endsWith('_synced_at');

// Tables a backup must contain to be considered valid. Tables added in newer
// versions are imported when present but don't invalidate older backups.
const REQUIRED_TABLES = ['tasks', 'projects', 'workspaces', 'habits'] as const;
const ALL_TABLES = ['tasks', 'taskOrders', 'projects', 'workspaces', 'habits', 'habitHistory', 'meetings', 'detectionRules', 'achievements', 'plugins', 'pluginRecords', 'settings'] as const;

export interface BackupEnvelope {
  version: '1';
  exportedAt: string;
  data: Record<string, unknown[]>;
}

// Imported rows must look "dirty" AND be the newest write so the sync engine
// re-pushes them and *other* devices actually receive them:
//   - drop syncedAt        → the row is dirty and gets pushed
//   - bump updatedAt = now → (1) LWW makes the restored data win on the server
//                            (2) other devices' incremental pull (`updated_at >
//                                since`) catches it. Keeping the backup's old
//                                updatedAt is why imported habits/tasks never
//                                reached a second extension — their timestamp
//                                predated the other device's pull cursor.
function refreshSyncMeta<T extends { syncedAt?: string | undefined; updatedAt?: string }>(rows: T[]): T[] {
  const ts = now();
  return rows.map(r => {
    const { syncedAt: _ignored, ...rest } = r;
    if ('updatedAt' in rest) (rest as { updatedAt?: string }).updatedAt = ts;
    return rest as T;
  });
}

// An app's habit connection follows the habit's id when the restore gave it a
// new one, and is cleared when the backup doesn't hold that habit.
function relinkHabit(plugin: PluginRow, habits: { remap: Map<string, string>; habits: HabitRow[] }): PluginRow {
  const link = habitLinkId(plugin.settings);
  if (!link) return plugin;
  const id = habits.remap.get(link) ?? link;
  return habits.habits.some(h => h.id === id)
    ? { ...plugin, settings: { ...plugin.settings, [HABIT_LINK_KEY]: id } }
    : { ...plugin, settings: withoutHabitLink(plugin.settings) };
}

function withoutTimeDeletionSync(task: TaskRow): TaskRow {
  if (!Array.isArray(task.deletedTimeLogs)) return { ...task, deletedTimeLogs: undefined };
  const deletedTimeLogs = task.deletedTimeLogs.map(({ id, deletedAt }) => ({ id, deletedAt }));
  const deletedIds = new Set(deletedTimeLogs.map(log => log.id));
  return { ...task, deletedTimeLogs, timeLogs: task.timeLogs?.filter(log => !deletedIds.has(log.id)) };
}

export async function exportDb(): Promise<string> {
  // One read transaction: the backup is a consistent snapshot, so a plugin
  // uninstalled mid-export can't come out live with its records deleted.
  const tables = [db.tasks, db.taskOrders, db.projects, db.workspaces, db.habits, db.habitHistory, db.meetings, db.detectionRules, db.achievements, db.plugins, db.pluginRecords, db.settings];
  const [tasks, taskOrders, projects, workspaces, habits, habitHistory, meetings, detectionRules, achievements, plugins, pluginRecords, allSettings] = await db.transaction('r', tables, () => Promise.all([
    db.tasks.toArray(),
    db.taskOrders.toArray(),
    db.projects.toArray(),
    db.workspaces.toArray(),
    db.habits.toArray(),
    db.habitHistory.toArray(),
    db.meetings.toArray(),
    db.detectionRules.toArray(),
    db.achievements.toArray(),
    db.plugins.toArray(),
    db.pluginRecords.toArray(),
    db.settings.toArray(),
  ]));

  const settings = allSettings.filter(s => !isExcludedSetting(s.key));

  const envelope: BackupEnvelope = {
    version: '1',
    exportedAt: new Date().toISOString(),
    data: { tasks: tasks.map(withoutTimeDeletionSync), taskOrders, projects, workspaces, habits, habitHistory, meetings, detectionRules, achievements, plugins, pluginRecords, settings },
  };

  return JSON.stringify(envelope, null, 2);
}

export async function importDb(json: string): Promise<void> {
  const parsed = JSON.parse(json) as Partial<BackupEnvelope>;

  if (parsed.version !== '1' || !parsed.data) {
    throw new Error('Invalid backup file: missing version or data');
  }

  for (const table of REQUIRED_TABLES) {
    if (!Array.isArray(parsed.data[table])) {
      throw new Error(`Invalid backup file: missing table "${table}"`);
    }
  }

  const data = parsed.data;
  const rows = (table: (typeof ALL_TABLES)[number]): unknown[] =>
    Array.isArray(data[table]) ? data[table] : [];

  await db.transaction('rw', [db.tasks, db.taskOrders, db.projects, db.workspaces, db.habits, db.habitHistory, db.meetings, db.detectionRules, db.achievements, db.plugins, db.pluginRecords, db.settings], async () => {
    await Promise.all([
      db.tasks.clear(),
      db.taskOrders.clear(),
      db.projects.clear(),
      db.workspaces.clear(),
      db.habits.clear(),
      db.habitHistory.clear(),
      db.meetings.clear(),
      db.detectionRules.clear(),
      db.achievements.clear(),
      db.plugins.clear(),
      db.pluginRecords.clear(),
    ]);

    // Settings: clear non-excluded keys, plus local sync state — after an import
    // the next sync must do a full pull and re-push everything (LWW merges).
    const existingSettings = await db.settings.toArray();
    const keysToDelete = existingSettings
      .map(s => s.key)
      .filter(k => !isExcludedSetting(k) || k.endsWith('_synced_at') || k === 'sync_last_pull');
    await db.settings.bulkDelete(keysToDelete);

    // Projects: drop dangling workspace refs (e.g. legacy 'default' or a
    // workspace not present in this backup) → null, so sync re-homes them to a
    // valid workspace instead of orphaning them.
    const validWsIds = new Set((rows('workspaces') as WorkspaceRow[]).map(w => w.id));
    const cleanProjects = (refreshSyncMeta(rows('projects') as never[]) as ProjectRow[]).map(p => ({
      ...p,
      workspaceId: p.workspaceId && validWsIds.has(p.workspaceId) ? p.workspaceId : null,
    }));

    // Habits: globalize + fix non-UUID ids / orphan history (see sanitizeHabitData).
    const sane = sanitizeHabitData(
      refreshSyncMeta(rows('habits') as never[]) as HabitRow[],
      refreshSyncMeta(rows('habitHistory') as never[]) as HabitHistoryRow[],
    );

    await Promise.all([
      db.tasks.bulkPut(refreshSyncMeta((rows('tasks') as TaskRow[]).map(withoutTimeDeletionSync))),
      db.taskOrders.bulkPut(refreshSyncMeta(rows('taskOrders') as never[])),
      db.projects.bulkPut(cleanProjects as never[]),
      db.workspaces.bulkPut(refreshSyncMeta(rows('workspaces') as never[])),
      db.habits.bulkPut(sane.habits as never[]),
      db.habitHistory.bulkPut(sane.history as never[]),
      db.meetings.bulkPut(refreshSyncMeta(rows('meetings') as never[])),
      db.detectionRules.bulkPut(refreshSyncMeta(rows('detectionRules') as never[])),
      db.achievements.bulkPut(refreshSyncMeta(rows('achievements') as never[])),
      // Without the sync plan this backup is the only copy of a plugin's data.
      db.plugins.bulkPut(refreshSyncMeta((rows('plugins') as PluginRow[]).map(p => relinkHabit(p, sane)))),
      db.pluginRecords.bulkPut(refreshSyncMeta(rows('pluginRecords') as never[])),
      // A restored preference's edit date is bumped, like a row's updatedAt in
      // refreshSyncMeta: with the backup's older date, the server's later value
      // would win the next sync and overwrite the restore.
      db.settings.bulkPut(
        (rows('settings') as { key: string; value: unknown }[])
          .filter(s => !isExcludedSetting(s.key))
          .map(s => (s.key.endsWith('_updated_at') ? { ...s, value: now() } : s)) as never[],
      ),
    ]);
    // Older backups can hold a preference with no edit date: date it too, or it
    // would lose against the server's value.
    const restored = new Set((rows('settings') as { key: string }[]).map(s => s.key));
    await db.settings.bulkPut(
      SYNCED_SETTING_KEYS.filter(k => restored.has(k)).map(k => ({ key: `${k}_updated_at`, value: now() })),
    );
  });

  // A habit clock that was running would add its time to the history just
  // replaced, so it's forgotten rather than stopped (habitTimer.ts). Only
  // now, after the restore committed: a restore that fails keeps the clock
  // and its unsaved seconds.
  await dropHabitTimer();
  // The app clock the same way (appTimer.ts).
  await dropAppTimer();

  // Backups can carry duplicate same-named workspaces from older versions —
  // converge them right away (sync repeats this against the server later).
  await normalizeWorkspaces();
}
