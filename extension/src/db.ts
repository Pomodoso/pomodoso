import Dexie, { type Table } from 'dexie';
import type { TimerMode, DetectionRule, SoundSettings, SyncedSettingKey, TimerSettings, RecurrenceRule } from '@pomodoso/types';
import { HABIT_LINK_KEY, habitLinkId } from '@pomodoso/types/plugins/habit-link';
import { DEFAULT_TIMER_SETTINGS, DEFAULT_SOUND_SETTINGS, habitLogId } from '@pomodoso/types';
import type { PluginManifest } from '@pomodoso/types/plugins';
export type { RecurrenceRule };

// ─── Sync meta ────────────────────────────────────────────────────────────────
// Every syncable row carries these fields. When sync is activated (Phase 2),
// the engine reads WHERE syncedAt IS NULL OR syncedAt < updatedAt.
export interface SyncMeta {
  updatedAt: string;   // ISO — Last-Write-Wins authority
  deletedAt?: string | null;  // tombstone: soft-delete only, never physical DELETE
  // `| undefined` spelled out: code clears this to undefined to re-dirty a
  // row, and under exactOptionalPropertyTypes `?:` alone would forbid that.
  syncedAt?: string | undefined;   // undefined = dirty (not yet pushed to backend)
}

export function now(): string {
  return new Date().toISOString();
}

// Lives in dates.ts now (see the note there); re-exported so every existing
// `from './db'` import keeps working.
export { localDate } from './dates.ts';
import { localDate } from './dates.ts';

// ─── Task types ────────────────────────────────────────────────────────────────
export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'delayed' | 'cancelled';

export interface TaskLink {
  url: string;
  label: string;
}

export interface TimeLogEntry {
  id: string;
  startedAt: string;
  durationSeconds: number;
  mode: TimerMode;
}

export interface NoteEntry {
  id: string;
  createdAt: string;  // ISO
  content: string;
}

export interface TaskRow extends SyncMeta {
  id: string;
  title: string;
  ticketId: string | null;
  projectId: string | null;
  workspaceId: string | null;
  status: TaskStatus;
  preferredMode?: TimerMode;
  links?: TaskLink[];
  description?: string;
  notes?: string;        // legacy — superseded by noteEntries
  noteEntries?: NoteEntry[];
  timeLogs?: TimeLogEntry[] | undefined;
  // Kept out of visible logs and reports. Retained for stale pulls, backups
  // and a full reupload after the server mirror changes epoch.
  deletedTimeLogs?: { id: string; deletedAt: string; syncedAt?: string }[] | undefined;
  parentId?: string | null;
  recurrence?: RecurrenceRule | undefined; // undefined clears the schedule
  completedDates?: string[] | undefined;   // occurrence dates, not resolution days
  // A user-defined status shown in place of `status`, which it maps to (see
  // @pomodoso/types task-status.ts). null/absent = the default label.
  statusId?: string | null;
  // YYYY-MM-DD the task moves into Today; cleared when it does (see
  // taskScheduleDue in @pomodoso/types). `| undefined` so an update can clear it.
  scheduledFor?: string | undefined;
  // When the task was put in This week; also the section's order (see
  // taskPlacementOf in @pomodoso/types).
  thisWeekAt?: string | undefined;
  // When it was resolved while in This week; it shows there for that day.
  thisWeekResolvedAt?: string | undefined;
}

export interface TaskOrderRow {
  wsId: string;
  priorityIds: string[];
  todayIds: string[];
  // Manual Backlog order. Ids not listed here (created on another device, or
  // predating the field) render after the listed ones, so a partial list is
  // always safe.
  backlogIds?: string[];
  updatedAt?: string;  // stamped automatically by the Dexie hooks below
  syncedAt?: string | undefined;
}

// ─── Project types ─────────────────────────────────────────────────────────────
export interface ProjectRow extends SyncMeta {
  id: string;
  name: string;
  color: string;
  workspaceId?: string | null;
  // Last day the project is active; after it, it's archived (see
  // projectArchived in @pomodoso/types). `| undefined` so an update can clear it.
  endDate?: string | undefined;
}

// ─── Workspace types ───────────────────────────────────────────────────────────
export interface WorkspaceRow extends SyncMeta {
  id: string;
  name: string;
  color: string;
}

// ─── Habit types ───────────────────────────────────────────────────────────────
export type HabitKind = 'counter' | 'boolean';
export type HabitIconKind = 'water' | 'fitness' | 'book' | 'sleep' | 'run' | 'meditate' | 'journal';

export interface HabitRow extends SyncMeta {
  id: string;
  createdAt: string;        // ISO — when the habit was created (drives History)
  name: string;
  kind: HabitKind;
  icon: HabitIconKind;
  goal?: number;
  unit?: string;
  unitAmount?: number;
  timeUnit?: boolean;       // goal/value are seconds, rendered as mm:ss
  // A time habit with a clock: ▶ runs a stopwatch that adds to today's count
  // (habitTimer.ts). Only meaningful with timeUnit.
  timer?: boolean | undefined;
  // ISO time it was archived: out of Today, Habits and Challenges (shown under
  // Habits → Archived), history kept. undefined = active.
  archivedAt?: string | undefined;
  endDate?: string | undefined; // YYYY-MM-DD — hidden from Today after this date
  // `| undefined` spelled out on all four: clearing a challenge (Keep as habit,
  // Go again) writes undefined through Dexie's UpdateSpec, which `?:` alone
  // forbids under exactOptionalPropertyTypes.
  challengeLengthDays?: number | undefined; // e.g. 21 — renders a "Day N of length" challenge card
  // A challenge used to be a pure view of the current streak, which meant a
  // missed day silently reset it to zero and a completed run un-completed
  // itself the first time the streak broke afterwards. These three record the
  // run itself, so both become representable. See @pomodoso/types' ChallengeState.
  challengeStartedAt?: string | undefined;      // YYYY-MM-DD the current run began
  challengeCompletedAt?: string | undefined;    // YYYY-MM-DD it finished — never recomputed
  challengeSkippedDays?: string[] | undefined;  // missed days the user chose to carry on through
  // Manual display order, ascending. Habits are user-global, so this order is
  // too: the same sequence shows in every workspace and in "all". Habits
  // without one sort last (by creation) until they're first dragged.
  sortOrder?: number;
  streakLabel: string;
  days: number[];
  workspaceId?: string | null;
}

export interface HabitHistoryRow {
  id?: string;            // UUID — assigned on first sync, stable thereafter
  habitId: string;
  date: string;           // YYYY-MM-DD
  count?: number;
  goal?: number;
  done?: boolean;
  completedAt?: string;
  updatedAt: string;
  syncedAt?: string | undefined;
}

// ─── Achievement types ─────────────────────────────────────────────────────────
// Earned awards, stored rather than derived from completed challenges. "Go
// again" clears a run's completion so the habit can start another, which would
// quietly decrement a badge already earned — an award is history, so it gets
// its own append-only row.
export interface AchievementRow extends SyncMeta {
  id: string;             // client-generated UUID
  kind: string;           // CHALLENGE_BADGE_KIND, or a kind a newer client awarded
  earnedOn: string;       // YYYY-MM-DD, local to the device that earned it
  habitId?: string | undefined; // the run that earned it; survives that habit's deletion
  createdAt: string;
}

// ─── Meeting types ─────────────────────────────────────────────────────────────
export type MeetingTrackMode = 'once' | 'always' | 'off';

export interface MeetingRow extends SyncMeta {
  id: string;
  title: string;
  time: string;
  durationMinutes: number;
  recurringLabel?: string;
  trackMode: MeetingTrackMode;
  past: boolean;
  logged: boolean;
  loggedMinutes?: number;
  minutesUntil?: number;
  projectId: string | null;
  notes: string;
  description?: string;
  workspaceId?: string | null;
  googleEventId?: string;
  recurringEventId?: string;
  // Source Google calendar (for the calendar badge). Cached name + color so the
  // UI doesn't need the live calendar list, and so it round-trips through sync.
  calendarId?: string;
  calendarName?: string;
  calendarColor?: string;
}

// ─── Detection rule types ──────────────────────────────────────────────────────
export interface DetectionRuleRow extends SyncMeta {
  id: string;
  name: string;
  urlPattern: string;
  active: boolean;
  kind: DetectionRule['kind'];
  presetId?: string;
}

// ─── Plugin types ──────────────────────────────────────────────────────────────
// Shared with mobile (@pomodoso/types/plugins' rows.ts), so both clients store
// and sync apps the same way.
import type { PluginRecordRow, PluginRow } from '@pomodoso/types/plugins/rows';
export type { PluginRecordRow, PluginRow };

// ─── Settings ─────────────────────────────────────────────────────────────────
export interface SettingRow {
  key: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  value: any;
}

// ─── Database ─────────────────────────────────────────────────────────────────
export class PomoDB extends Dexie {
  tasks!:          Table<TaskRow>;
  taskOrders!:     Table<TaskOrderRow>;
  projects!:       Table<ProjectRow>;
  workspaces!:     Table<WorkspaceRow>;
  habits!:         Table<HabitRow>;
  habitHistory!:   Table<HabitHistoryRow>;
  meetings!:       Table<MeetingRow>;
  detectionRules!: Table<DetectionRuleRow>;
  achievements!:   Table<AchievementRow>;
  plugins!:        Table<PluginRow>;
  pluginRecords!:  Table<PluginRecordRow>;
  settings!:       Table<SettingRow>;

  constructor() {
    super('pomodoso');
    this.version(1).stores({
      tasks:          'id, workspaceId, status, updatedAt, deletedAt, syncedAt',
      taskOrders:     'wsId',
      projects:       'id',
      workspaces:     'id',
      habits:         'id, workspaceId',
      habitHistory:   '[habitId+date], habitId, date',
      meetings:       'id, workspaceId',
      detectionRules: 'id',
      settings:       'key',
    });
    this.version(2).stores({
      projects: 'id, workspaceId',
    });
    this.version(3).stores({
      meetings: 'id, workspaceId, googleEventId',
    });
    // v4: clear legacy hand-created test meetings (calendar feature wasn't active before)
    this.version(4).stores({}).upgrade(tx => tx.table('meetings').clear());
    this.version(5).stores({
      tasks: 'id, workspaceId, status, updatedAt, deletedAt, syncedAt, parentId',
    });
    this.version(6).stores({
      meetings: 'id, workspaceId, googleEventId, recurringEventId',
    });
    this.version(7).stores({
      tasks: 'id, workspaceId, status, updatedAt, deletedAt, syncedAt, parentId, recurrenceTemplateId',
    });
    this.version(8).stores({
      tasks: 'id, workspaceId, status, updatedAt, deletedAt, syncedAt, parentId',
    });
    // v9: add id index to habitHistory for sync
    this.version(9).stores({
      habitHistory: '[habitId+date], habitId, date, id',
    });
    // v10: sync v2 — re-push everything once. Earlier sync builds reassigned
    // entities to the active workspace on the server and never pushed time logs
    // (pomodoro sessions), task orders, or rich task fields. Clearing syncedAt
    // and the pull cursor makes the next sync a full LWW push + pull.
    this.version(10).stores({}).upgrade(async tx => {
      const clearSynced = (t: { syncedAt?: string }) => { delete t.syncedAt; };
      await tx.table('tasks').toCollection().modify(clearSynced);
      await tx.table('projects').toCollection().modify(clearSynced);
      await tx.table('workspaces').toCollection().modify(clearSynced);
      await tx.table('habits').toCollection().modify(clearSynced);
      await tx.table('habitHistory').toCollection().modify(clearSynced);
      const settings = tx.table('settings');
      const keys = (await settings.toCollection().primaryKeys()) as string[];
      await settings.bulkDelete(keys.filter(k => k === 'sync_last_pull' || k.endsWith('_synced_at')));
    });
    // v11: habits are user-global now. Sanitize (drop workspace binding, fix
    // non-UUID ids + orphan history) and clear syncedAt so every habit — including
    // ones stuck "synced" but never accepted server-side, or with legacy ids —
    // re-pushes under the user-scoped path and converges into one global list.
    this.version(11).stores({}).upgrade(async tx => {
      const habits = await tx.table('habits').toArray();
      const history = await tx.table('habitHistory').toArray();
      const clean = sanitizeHabitData(habits as HabitRow[], history as HabitHistoryRow[]);
      for (const h of clean.habits) delete (h as { syncedAt?: string }).syncedAt;
      for (const r of clean.history) delete (r as { syncedAt?: string }).syncedAt;
      await tx.table('habits').clear();
      await tx.table('habits').bulkPut(clean.habits);
      await tx.table('habitHistory').clear();
      await tx.table('habitHistory').bulkPut(clean.history);
    });
    // v12: converge habit logs across devices. v11 re-pushed habits/logs (cleared
    // syncedAt) but kept the pull cursor, so a device that had already pulled never
    // RECEIVED logs the source device pushed with an older updatedAt — today's
    // counts diverged per device (e.g. Water/Pull-ups showed 0 on one device, the
    // real value on another). Clearing sync_last_pull forces a full pull so every
    // device receives the server's logs; re-clearing syncedAt re-pushes local ones.
    // LWW (the latest real edit) then resolves any genuine conflict.
    this.version(12).stores({}).upgrade(async tx => {
      await tx.table('habits').toCollection().modify(h => { delete (h as { syncedAt?: string }).syncedAt; });
      await tx.table('habitHistory').toCollection().modify(r => { delete (r as { syncedAt?: string }).syncedAt; });
      const settings = tx.table('settings');
      const keys = (await settings.toCollection().primaryKeys()) as string[];
      await settings.bulkDelete(keys.filter(k => k === 'sync_last_pull'));
    });
    // v13: fix colliding habit_log ids. The id was derived only from the habit
    // (the date got truncated off), so every day of a habit shared one id and
    // collided on the server's habit_log PRIMARY KEY — only one day per habit
    // could ever sync. Recompute each id from (habit, date), re-push (clear
    // syncedAt) and force a full pull (clear sync_last_pull) so they converge.
    this.version(13).stores({}).upgrade(async tx => {
      await tx.table('habitHistory').toCollection().modify(r => {
        const row = r as HabitHistoryRow & { syncedAt?: string };
        row.id = habitLogId(row.habitId, row.date);
        delete row.syncedAt;
      });
      await tx.table('habits').toCollection().modify(h => { delete (h as { syncedAt?: string }).syncedAt; });
      const settings = tx.table('settings');
      const keys = (await settings.toCollection().primaryKeys()) as string[];
      await settings.bulkDelete(keys.filter(k => k === 'sync_last_pull'));
    });
    // v14: backfill createdAt on habits that predate the field. Derived from the
    // earliest log date so existing history stays correct, and re-pushed (clear
    // syncedAt) so the new field travels in habit.extra to other devices.
    this.version(14).stores({}).upgrade(async tx => {
      const habits = await tx.table('habits').toArray() as HabitRow[];
      const history = await tx.table('habitHistory').toArray() as HabitHistoryRow[];
      const modified: HabitRow[] = [];
      for (const h of habits) {
        if (h.createdAt) continue;
        h.createdAt = backfillHabitCreatedAt(h, history);
        delete (h as { syncedAt?: string }).syncedAt;
        modified.push(h);
      }
      if (modified.length) await tx.table('habits').bulkPut(modified);
    });
    // v15: seed habit sortOrder from the order habits currently come back in,
    // so the list doesn't reshuffle the moment sorting starts being applied.
    // Re-pushed (syncedAt cleared) so the seeded order reaches other devices.
    this.version(15).stores({}).upgrade(async tx => {
      const habits = await tx.table('habits').toArray() as HabitRow[];
      const modified: HabitRow[] = [];
      habits.forEach((h, i) => {
        if (typeof h.sortOrder === 'number') return;
        h.sortOrder = i;
        delete (h as { syncedAt?: string }).syncedAt;
        modified.push(h);
      });
      if (modified.length) await tx.table('habits').bulkPut(modified);
    });
    // v16: give every existing challenge a start date, derived from the run it
    // is already on rather than from today — starting them over on upgrade
    // would throw away exactly the progress this change exists to protect.
    //
    // The done/scheduled logic is inlined rather than shared with
    // computeHabitStreak on purpose: a migration has to keep behaving the way
    // it did the day it shipped, and pointing it at live code that will keep
    // evolving is how upgrades start producing different results over time.
    this.version(16).stores({}).upgrade(async tx => {
      const habits = await tx.table('habits').toArray() as HabitRow[];
      const history = await tx.table('habitHistory').toArray() as HabitHistoryRow[];
      // The user's configured timezone decides where a day boundary falls; the
      // system one is only the fallback the app itself uses when unset.
      const tzRow = await tx.table('settings').get('timezone') as { value?: unknown } | undefined;
      const tz = (typeof tzRow?.value === 'string' && tzRow.value)
        || Intl.DateTimeFormat().resolvedOptions().timeZone;
      const byHabit = new Map<string, Map<string, HabitHistoryRow>>();
      for (const r of history) {
        if (!byHabit.has(r.habitId)) byHabit.set(r.habitId, new Map());
        byHabit.get(r.habitId)!.set(r.date, r);
      }
      const modified: HabitRow[] = [];
      for (const h of habits) {
        if (!h.challengeLengthDays || h.challengeStartedAt) continue;
        const rows = byHabit.get(h.id) ?? new Map<string, HabitHistoryRow>();
        const isDone = (date: string): boolean => {
          const row = rows.get(date);
          if (!row) return false;
          return h.kind === 'counter' ? (row.count ?? 0) >= (h.goal ?? 1) : (row.done ?? false);
        };
        const scheduled = (date: string): boolean =>
          h.days.length === 0 || h.days.includes((new Date(date + 'T12:00:00').getDay() + 6) % 7);

        // Walk back over scheduled days while they were done; the last one
        // still done is where the current run began. A habit with no streak
        // starts its run today.
        //
        // Today is skipped when it isn't done yet rather than ending the walk:
        // the day isn't over, so a user on day 20 who simply hasn't ticked
        // today must not have their run reset to "starts today" — which is
        // precisely the progress loss this backfill exists to prevent.
        let started = localDate(tz);
        for (let i = 0; i < 3650; i++) {
          const date = localDate(tz, -i);
          if (!scheduled(date)) continue;
          if (!isDone(date)) {
            if (i === 0) continue;
            break;
          }
          started = date;
        }
        h.challengeStartedAt = started;
        h.challengeSkippedDays = [];
        delete (h as { syncedAt?: string }).syncedAt;
        modified.push(h);
      }
      if (modified.length) await tx.table('habits').bulkPut(modified);
    });
    // v17: achievements. A new store, so it needs a real schema line rather
    // than an empty stores({}) — and backup.ts needs the table in all three of
    // its places, or export/import silently drops every earned badge.
    this.version(17).stores({
      achievements: 'id, kind, earnedOn',
    });
    // v18: plugins. Two new stores — and like v17, backup.ts and syncChoice.ts
    // must list them, or export/import and "use my account only" skip them.
    this.version(18).stores({
      plugins:       'id, slug',
      pluginRecords: 'id, pluginId, [pluginId+collection], [pluginId+collection+day]',
    });
    // v19: repair settings sync. Every push stamped <key>_synced_at = now for
    // all synced keys, sent or not, so pulls dropped other devices' edits and
    // the incremental cursor moved past them. Clear both once: the next sync
    // pulls everything again. Local edits keep their _updated_at, so an old one
    // can't win over a newer server value.
    this.version(19).stores({}).upgrade(async tx => {
      const settings = tx.table('settings');
      const keys = (await settings.toCollection().primaryKeys()) as string[];
      await settings.bulkDelete(keys.filter(k => k === 'sync_last_pull' || k.endsWith('_synced_at')));
    });
  }
}

export const db = new PomoDB();

// ─── Sync apply suppression ────────────────────────────────────────────────────
// While the sync engine applies rows pulled from the server, the auto-stamping
// hooks below must not mark those rows dirty again (it would ping-pong forever).
let applyingRemote = false;
export function setApplyingRemote(v: boolean): void { applyingRemote = v; }
export function isApplyingRemote(): boolean { return applyingRemote; }

// taskOrders is written from many call sites — stamp updatedAt centrally so
// every local reorder/membership change becomes dirty and gets pushed.
db.taskOrders.hook('creating', function (_pk, obj) {
  if (applyingRemote) return;
  (obj as TaskOrderRow).updatedAt = now();
});
db.taskOrders.hook('updating', function (mods) {
  if (applyingRemote) return undefined;
  const m = mods as Partial<TaskOrderRow>;
  if ('priorityIds' in m || 'todayIds' in m || 'backlogIds' in m) return { updatedAt: now() };
  return undefined;
});

// ─── Workspace identity: merge duplicates by name ──────────────────────────────
// A workspace's identity is its (normalized) name. Different installs and
// backup imports create same-named workspaces under different UUIDs; every
// sync converges them: the lexicographically smallest UUID is canonical on
// every device, the rest migrate their data into it and get tombstoned.

const WS_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wsNameKey = (name: string) => name.trim().toLowerCase();

// Per-workspace calendar config lives in settings as Record<wsId, …> — it must
// follow the workspace when duplicates merge, or the connection appears "lost".
const WS_KEYED_SETTINGS = ['calendar_connections', 'calendar_lists', 'calendar_last_synced', 'calendar_seen_events'];

async function migrateWorkspaceData(fromId: string, toId: string): Promise<boolean> {
  const ts = now();
  let moved = 0;

  moved += await db.tasks.where('workspaceId').equals(fromId)
    .modify({ workspaceId: toId, updatedAt: ts });
  moved += await db.projects.filter(p => p.workspaceId === fromId)
    .modify({ workspaceId: toId, updatedAt: ts });
  moved += await db.meetings.filter(m => m.workspaceId === fromId)
    .modify({ workspaceId: toId, updatedAt: ts });

  const habitIds: string[] = [];
  moved += await db.habits.filter(h => h.workspaceId === fromId).modify(h => {
    habitIds.push(h.id);
    h.workspaceId = toId;
    h.updatedAt = ts;
  });
  if (habitIds.length) {
    // Re-stamp their logs so they re-push under the new workspace
    await db.habitHistory.where('habitId').anyOf(habitIds).modify({ updatedAt: ts });
  }

  // Today/Priorities: merge the duplicate's order into the canonical one
  const dupOrder = await db.taskOrders.get(fromId);
  if (dupOrder) {
    const canonOrder = await db.taskOrders.get(toId);
    await db.taskOrders.put({
      wsId: toId,
      priorityIds: [...new Set([...(canonOrder?.priorityIds ?? []), ...dupOrder.priorityIds])],
      todayIds: [...new Set([...(canonOrder?.todayIds ?? []), ...dupOrder.todayIds])],
    });
    await db.taskOrders.delete(fromId);
    moved += 1;
  }

  // Calendar config keyed by workspace id
  for (const key of WS_KEYED_SETTINGS) {
    const row = await db.settings.get(key);
    const record = row?.value as Record<string, unknown> | undefined;
    if (record && record[fromId] !== undefined) {
      if (record[toId] === undefined) record[toId] = record[fromId];
      delete record[fromId];
      await db.settings.put({ key, value: record });
      moved += 1;
    }
  }

  return moved > 0;
}

/** Merges same-named workspaces into the one with the smallest UUID and
 *  re-homes anything still pointing at a tombstoned workspace whose name has a
 *  living successor. Returns true when something changed (caller should push). */
export async function normalizeWorkspaces(): Promise<boolean> {
  const all = await db.workspaces.toArray();
  const alive = all.filter(w => !w.deletedAt && WS_UUID_RE.test(w.id));
  let changed = false;

  // 1. Merge duplicates among living workspaces
  const groups = new Map<string, WorkspaceRow[]>();
  for (const w of alive) {
    const key = wsNameKey(w.name);
    const g = groups.get(key);
    if (g) g.push(w);
    else groups.set(key, [w]);
  }
  const canonicalByName = new Map<string, WorkspaceRow>();
  for (const [key, group] of groups) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    const canonical = group[0];
    if (!canonical) continue;
    canonicalByName.set(key, canonical);
    for (const dup of group.slice(1)) {
      await migrateWorkspaceData(dup.id, canonical.id);
      await db.workspaces.update(dup.id, { deletedAt: now(), updatedAt: now() });
      changed = true;
    }
  }

  // 2. Adopt orphans: entities still under a workspace that was tombstoned
  //    (possibly by another device) whose name has a living successor here.
  for (const dead of all.filter(w => w.deletedAt)) {
    const target = canonicalByName.get(wsNameKey(dead.name));
    if (!target || target.id === dead.id) continue;
    if (await migrateWorkspaceData(dead.id, target.id)) changed = true;
  }

  return changed;
}

// ─── Habit identity: merge duplicates by name ──────────────────────────────────
// Habits are user-global (rule 6) — every client seeds its own onboarding
// defaults ("Water", etc.) on first run with no shared identity to converge
// on, so two installs (or a reinstall) genuinely produce two separate habit
// rows with the same name. Unlike workspaces this went unnoticed for months
// because the popup never surfaced it — found via a duplicate "Water" habit
// on the web dashboard. Same merge-by-lowest-id strategy as
// normalizeWorkspaces, applied per (user-global) habit name instead of per
// workspace.
const habitNameKey = (name: string) => name.trim().toLowerCase();

// Reassigns fromHabitId's history to toHabitId. habit_history's own id is
// deterministic from (habitId, date) — see habitLogId below — so a
// reassigned row needs a freshly computed id, not just a changed habitId
// field, and if the canonical habit already has its own entry for that same
// date (both duplicates were checked off on the same day), the two rows
// have to be merged rather than one silently overwriting the other.
async function mergeHabitHistory(fromHabitId: string, toHabitId: string): Promise<boolean> {
  const rows = await db.habitHistory.where('habitId').equals(fromHabitId).toArray();
  let changed = false;
  for (const row of rows) {
    const newId = habitLogId(toHabitId, row.date);
    const existing = await db.habitHistory.get(newId);
    if (existing) {
      const mergedDone = existing.done || row.done || false;
      const mergedCount = Math.max(existing.count ?? 0, row.count ?? 0);
      if (mergedDone !== existing.done || mergedCount !== existing.count) {
        await db.habitHistory.put({ ...existing, done: mergedDone, count: mergedCount, updatedAt: now() });
        changed = true;
      }
    } else {
      await db.habitHistory.put({ ...row, id: newId, habitId: toHabitId, updatedAt: now() });
      changed = true;
    }
    if (row.id) await db.habitHistory.delete(row.id);
  }
  return changed;
}

/** Merges same-named habits into the one with the smallest id, reassigning
 *  (and date-colliding-merging) their history. Returns true when something
 *  changed (caller should push). */
export async function normalizeHabits(): Promise<boolean> {
  const all = await db.habits.toArray();
  const alive = all.filter(h => !h.deletedAt);
  let changed = false;

  const groups = new Map<string, HabitRow[]>();
  for (const h of alive) {
    const key = habitNameKey(h.name);
    const g = groups.get(key);
    if (g) g.push(h);
    else groups.set(key, [h]);
  }

  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    group.sort((a, b) => a.id.localeCompare(b.id));
    const canonical = group[0];
    if (!canonical) continue;
    for (const dup of group.slice(1)) {
      if (await mergeHabitHistory(dup.id, canonical.id)) changed = true;
      await db.habits.update(dup.id, { deletedAt: now(), updatedAt: now() });
      // An app connected to the duplicate stays connected to what it became.
      await db.plugins.filter(p => !p.deletedAt && habitLinkId(p.settings) === dup.id).modify(p => {
        p.settings = { ...p.settings, [HABIT_LINK_KEY]: canonical.id };
        p.updatedAt = now();
        delete p.syncedAt;
      });
      changed = true;
    }
  }

  return changed;
}

export { habitLogId };

// ─── Habit sanitation ──────────────────────────────────────────────────────────
// Used by both the v11 upgrade (existing local data) and backup import. Brings
// habits in line with the user-global model and the backend's hard requirements:
//   - habits are user-global → drop the workspace binding
//   - the server silently drops rows whose id isn't a UUID → reassign non-UUID
//     habit ids (e.g. legacy 'h2') and remap their history
//   - drop orphan history (points at a habit that no longer exists)
//   - history ids must be UUIDs too (dedup is by habit_id+date on the server)
// Best-effort creation date for habits that predate the createdAt field: the
// earliest day they were logged (start of that day), else the habit's own
// updatedAt, else now. Keeps existing history visible (real records always show)
// while not fabricating "missed" days before the habit existed.
export function backfillHabitCreatedAt(habit: HabitRow, history: HabitHistoryRow[]): string {
  let earliest: string | undefined;
  for (const r of history) {
    if (r.habitId === habit.id && (earliest === undefined || r.date < earliest)) earliest = r.date;
  }
  // Noon UTC (not midnight) so converting the log date to a UTC− local tz stays
  // on the same calendar day — see the createdAt comparison in the history view.
  if (earliest) return `${earliest}T12:00:00.000Z`;
  return habit.updatedAt || now();
}

export function sanitizeHabitData(
  habits: HabitRow[],
  history: HabitHistoryRow[],
): { habits: HabitRow[]; history: HabitHistoryRow[]; remap: Map<string, string> } {
  const remap = new Map<string, string>();
  const cleanHabits = habits.map(h => {
    let id = h.id;
    if (!WS_UUID_RE.test(id)) {
      id = crypto.randomUUID();
      remap.set(h.id, id);
    }
    return { ...h, id, workspaceId: null };
  });
  const validIds = new Set(cleanHabits.map(h => h.id));
  const cleanHistory = history
    .map(r => {
      const habitId = remap.get(r.habitId) ?? r.habitId;
      // Always recompute the id from (habit, date) — the stored ids were valid
      // UUIDs but collided across dates (same id for every day of a habit), so
      // trusting them would keep the bug.
      return { ...r, habitId, id: habitLogId(habitId, r.date) };
    })
    .filter(r => validIds.has(r.habitId));
  // Backfill createdAt for habits imported from an older export that lacks it.
  for (const h of cleanHabits) {
    if (!h.createdAt) h.createdAt = backfillHabitCreatedAt(h, cleanHistory);
  }
  return { habits: cleanHabits, history: cleanHistory, remap };
}

// ─── Device identity ───────────────────────────────────────────────────────────
// One UUID per install, generated on first use. Excluded from backups so an
// imported backup doesn't clone another install's identity.
export async function getDeviceId(): Promise<string> {
  const row = await db.settings.get('device_id');
  if (row?.value) return row.value as string;
  const id = crypto.randomUUID();
  await db.settings.put({ key: 'device_id', value: id });
  return id;
}

// ─── Migration ────────────────────────────────────────────────────────────────
// Runs once on the first popup open after the Dexie migration is deployed.
// Reads from chrome.storage.local and writes everything to the new IndexedDB tables.
// After success, sets pom_db_migrated = true and removes the migrated keys.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LegacyTaskStorage = { allTasks: Record<string, any>; wsOrders?: Record<string, any>; priorityIds?: string[]; todayIds?: string[] };

export async function migrateFromChromeStorageIfNeeded(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;

  const migrated = await chrome.storage.local.get('pom_db_migrated');
  if (migrated['pom_db_migrated']) return;

  const ts = now();

  const old = await chrome.storage.local.get([
    'pom_tasks',
    'pom_habits',
    'pom_habit_log',
    'pom_habit_history',
    'pom_meetings',
    'pom_projects',
    'pom_workspaces',
    'pom_rules',
    'pom_timer_settings',
    'pom_sound_settings',
  ]);

  await db.transaction('rw', [
    db.tasks, db.taskOrders, db.projects, db.workspaces,
    db.habits, db.habitHistory, db.meetings, db.detectionRules, db.settings,
  ], async () => {
    // ── Tasks ──────────────────────────────────────────────────────────────────
    const taskStorage = old['pom_tasks'] as LegacyTaskStorage | undefined;
    if (taskStorage?.allTasks) {
      const rows: TaskRow[] = Object.values(taskStorage.allTasks).map((t: any) => ({
        ...t,
        updatedAt: t.updatedAt ?? ts,
      }));
      await db.tasks.bulkPut(rows);
    }
    if (taskStorage) {
      const wsOrders: Record<string, { priorityIds: string[]; todayIds: string[] }> =
        taskStorage.wsOrders ??
        { default: { priorityIds: taskStorage.priorityIds ?? [], todayIds: taskStorage.todayIds ?? [] } };
      const orderRows: TaskOrderRow[] = Object.entries(wsOrders).map(([wsId, o]) => ({
        wsId,
        priorityIds: o.priorityIds ?? [],
        todayIds: o.todayIds ?? [],
      }));
      await db.taskOrders.bulkPut(orderRows);
    }

    // ── Habits ─────────────────────────────────────────────────────────────────
    const habits = old['pom_habits'] as HabitRow[] | undefined;
    if (habits?.length) {
      await db.habits.bulkPut(habits.map((h: any) => ({ ...h, createdAt: h.createdAt ?? h.updatedAt ?? ts, updatedAt: h.updatedAt ?? ts })));
    }

    // ── Habit history ──────────────────────────────────────────────────────────
    // Migrate pom_habit_history (Record<habitId, Record<date, HabitDayRecord>>)
    const habitHistory = old['pom_habit_history'] as Record<string, Record<string, any>> | undefined;
    if (habitHistory) {
      const rows: HabitHistoryRow[] = [];
      for (const [habitId, dateMap] of Object.entries(habitHistory)) {
        for (const [date, record] of Object.entries(dateMap)) {
          rows.push({ habitId, date, ...record, updatedAt: ts });
        }
      }
      if (rows.length) await db.habitHistory.bulkPut(rows);
    }
    // Also absorb today's habit_log if it has data not already in history
    const habitLog = old['pom_habit_log'] as { date: string; counters: Record<string, number>; done: Record<string, boolean> } | undefined;
    if (habitLog?.date) {
      const allIds = new Set([...Object.keys(habitLog.counters ?? {}), ...Object.keys(habitLog.done ?? {})]);
      for (const habitId of allIds) {
        const existing = await db.habitHistory.get([habitId, habitLog.date]);
        if (existing) continue; // history already has this record (from setHabitHistory)
        const count = habitLog.counters?.[habitId];
        const done = habitLog.done?.[habitId];
        await db.habitHistory.put({ habitId, date: habitLog.date, ...(count != null ? { count } : {}), ...(done != null ? { done } : {}), updatedAt: ts });
      }
    }

    // ── Meetings ───────────────────────────────────────────────────────────────
    const meetings = old['pom_meetings'] as MeetingRow[] | undefined;
    if (meetings?.length) {
      await db.meetings.bulkPut(meetings.map((m: any) => ({ ...m, updatedAt: m.updatedAt ?? ts })));
    }

    // ── Projects ───────────────────────────────────────────────────────────────
    const projects = old['pom_projects'] as ProjectRow[] | undefined;
    if (projects?.length) {
      await db.projects.bulkPut(projects.map((p: any) => ({ ...p, updatedAt: p.updatedAt ?? ts })));
    }

    // ── Workspaces ─────────────────────────────────────────────────────────────
    const workspaces = old['pom_workspaces'] as WorkspaceRow[] | undefined;
    if (workspaces?.length) {
      await db.workspaces.bulkPut(workspaces.map((w: any) => ({ ...w, updatedAt: w.updatedAt ?? ts })));
    }

    // ── Detection rules ────────────────────────────────────────────────────────
    const rules = old['pom_rules'] as DetectionRuleRow[] | undefined;
    if (rules?.length) {
      await db.detectionRules.bulkPut(rules.map((r: any) => ({ ...r, updatedAt: r.updatedAt ?? ts })));
    }

    // ── Settings ───────────────────────────────────────────────────────────────
    const timerSettings = old['pom_timer_settings'] as TimerSettings | undefined;
    if (timerSettings) {
      await db.settings.put({ key: 'timer_settings', value: timerSettings });
    }
    const soundSettings = old['pom_sound_settings'] as SoundSettings | undefined;
    if (soundSettings) {
      await db.settings.put({ key: 'sound_settings', value: soundSettings });
    }
  });

  // Mark as done and remove migrated keys from chrome.storage.local
  await chrome.storage.local.set({ pom_db_migrated: true });
  await chrome.storage.local.remove([
    'pom_tasks', 'pom_habits', 'pom_habit_log', 'pom_habit_history',
    'pom_meetings', 'pom_projects', 'pom_workspaces', 'pom_rules',
    'pom_timer_settings', 'pom_sound_settings',
  ]);
}

// ─── Settings helpers ──────────────────────────────────────────────────────────

/** A local edit of a synced preference. Value and edit date are written in one
 *  transaction, so a pull can't land between them and lose the edit. */
export async function saveSyncedSetting(key: SyncedSettingKey, value: unknown): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    await db.settings.put({ key, value });
    await db.settings.put({ key: `${key}_updated_at`, value: now() });
  });
}

export async function getTimerSettingsFromDb(): Promise<TimerSettings> {
  const row = await db.settings.get('timer_settings');
  return (row?.value as TimerSettings | undefined) ?? { ...DEFAULT_TIMER_SETTINGS };
}

export async function getSoundSettingsFromDb(): Promise<SoundSettings> {
  const row = await db.settings.get('sound_settings');
  return (row?.value as SoundSettings | undefined) ?? { ...DEFAULT_SOUND_SETTINGS };
}

export async function getTimezoneFromDb(): Promise<string> {
  const row = await db.settings.get('timezone');
  return (row?.value as string | undefined) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}
