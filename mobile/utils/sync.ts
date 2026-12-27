import type { IApiClient, PullResponse, SyncEntity } from '@pomodoso/api';
import { challengeStartedAtForPush, challengeStartedAtFromPull, habitDaysFromServer, habitFrequency, pullScope, readPullCursor, readSyncEpoch, settingId, SYNC_EPOCH_KEY, writeExtra, writePullCursor, writeSyncEpoch, type SyncMode } from '@pomodoso/types';
import { admitAgentSync, getAgentSyncState, hasReplaceableSyncContent, pullEntities as pullSyncEntities, pullFinalEntities, pushEntities, switchAgentSyncDevice, syncWithEpochRecovery, TokenApiClient, withSyncEpoch } from '@pomodoso/api';
import { and, asc, eq, inArray, isNull, not, or, lt, isNotNull } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

import { db } from '@/db/client';
import { achievements, habits, habitHistory, meeting, plugin, pluginRecord, pomodoroSession, project, settings, task, taskOrder, workspace } from '@/db/schema';
import type { MeetingRow } from '@/db/schema';
import { API_URL, getMobileSupabase } from '@/lib/supabase';
import { uid, habitLogId } from '@/utils/id';
import { iso, pluginFromSync, pluginRecordFromSync, pluginRecordSyncData, pluginSyncData } from '@pomodoso/types/plugins/rows';
import { mergeDuplicatePluginInstalls, pluginFromColumns, putPlugins, putRecords, recordFromColumns } from '@/utils/pluginStore';
import { untouchedSeedIds, dropSeedIfSupersededBy } from '@/utils/seed';
import {
  WIRE_KEYS, acceptRemoteSetting, markSettingSynced, pendingSettingDate, readWireSetting,
} from '@/utils/syncedSettings';
import {
  getPendingSyncChoice,
  getSyncChoice,
  hasLocalData,
  getSyncMode,
  replaceLocalData,
  needsSyncChoice,
  recordSyncChoice,
  requestSyncChoice,
  resolveSyncChoice,
  type SyncChoice,
} from '@/utils/syncChoice';
import { creditedStart } from '@/utils/time';
import { rebaseHabitClock, runningHabitClockId, stopHabitClock } from '@/hooks/useHabitTimer';
import { clearUnrecovered, HABIT_END_DATE_UNRECOVERED, HABIT_TIME_UNIT_UNRECOVERED, PROJECT_END_DATE_UNRECOVERED, unrecoveredIds } from '@/utils/recovery';

// Ports extension's syncEngine.ts (push/pull/LWW) for the tables mobile
// actually has.
//
// The two shapes that needed reconciling — and that were listed here as gaps
// for a long time — are now handled, each in its own module because neither
// was a mechanical port:
//   - user_setting: the extension bundles the five timer numbers into one
//     `timer_settings` wire object; mobile keeps a row per setting. See
//     utils/syncedSettings.ts.
//   - task_order: the extension models Today/Priorities as ordered id lists
//     per workspace; mobile models membership as booleans on the task row.
//     See db/schema.ts's taskOrder and applyTaskOrder below.
//
// Still not synced, by choice: `timezone` (mobile derives its own from Intl
// and has no stored preference to push) and the mobile-only display toggles
// showHabitsInToday / showMeetingsInToday, which describe this device's
// screen rather than the account.

const SYNC_LAST_PULL_KEY = 'sync_last_pull';
const pullEntities = (client: IApiClient, since?: string, deviceId?: string) =>
  pullSyncEntities(client, since, deviceId, true);
const DEVICE_ID_KEY = 'device_id';
/** A timer running on some *other* device, as last announced. Local only —
 *  never pushed, since it describes someone else's session. */
const REMOTE_TIMER_KEY = 'active_timer_remote';
/** The pull scope that has had its one full pull with apps (see pull()). */
const APPS_FULL_PULL_KEY = 'sync_apps_full_pull';

function nowIso(): string {
  return new Date().toISOString();
}

/** Records that this workspace's Today/Priorities membership changed, so the
 *  next push sends it.
 *
 *  Called from the toggles rather than inferred, because membership lives on
 *  the task rows and those deliberately don't bump their own `updatedAt`
 *  when it changes — there would otherwise be nothing to notice. */
export function markTaskOrderDirty(workspaceId: string): void {
  const ts = nowIso();
  db.insert(taskOrder)
    .values({ workspaceId, updatedAt: ts, syncedAt: null })
    .onConflictDoUpdate({ target: taskOrder.workspaceId, set: { updatedAt: ts } })
    .run();
}

/** Task ids in one workspace that are in Today (or Priorities), ordered the
 *  way the user sees them. `sortOrder` carries the position; the wire wants
 *  an array, so the two translate through here in both directions. */
function orderedIds(workspaceId: string, list: 'today' | 'priority' | 'backlog'): string[] {
  // Backlog is the complement of the other two — "open, not in Today" — the
  // same definition the extension's Backlog list uses, so both clients agree
  // on which ids belong in backlog_ids.
  const membership =
    list === 'backlog'
      ? and(eq(task.isToday, false), eq(task.isPriority, false))
      : eq(list === 'today' ? task.isToday : task.isPriority, true);
  return db
    .select({ id: task.id })
    .from(task)
    // A legacy order may still flag templates, but never publish them back as ordinary tasks.
    .where(and(eq(task.workspaceId, workspaceId), isNull(task.deletedAt), membership,
      or(isNull(task.recurrence), eq(task.recurrence, 'null'))))
    .orderBy(asc(task.sortOrder))
    .all()
    .map(r => r.id);
}

/** Writes a server-sent order onto the task rows it names.
 *
 *  Everything in the workspace is cleared first: an id absent from both
 *  arrays means "not in Today or Priorities", and without the reset a task
 *  removed from Today on another device would stay there forever here.
 *  Membership is mutually exclusive, matching togglePriority/toggleToday.
 *
 *  `sortOrder` is only rewritten for tasks the arrays actually name — a row
 *  none of them mentions keeps its own ordering. `task.updatedAt` is
 *  deliberately untouched (see db/schema.ts). */
function applyTaskOrder(
  workspaceId: string,
  priorityIds: string[],
  todayIds: string[],
  backlogIds: string[],
): void {
  db.update(task)
    .set({ isPriority: false, isToday: false })
    .where(eq(task.workspaceId, workspaceId))
    .run();

  const write = (ids: string[], field: 'isPriority' | 'isToday' | null): void => {
    ids.forEach((id, index) => {
      db.update(task)
        .set(field ? { [field]: true, sortOrder: index } : { sortOrder: index })
        .where(and(eq(task.id, id), eq(task.workspaceId, workspaceId)))
        .run();
    });
  };
  write(priorityIds, 'isPriority');
  write(todayIds, 'isToday');
  // Backlog rows carry order but no membership flag — being in neither of the
  // other two lists is what makes a task backlog.
  write(backlogIds, null);
}

function getSetting(key: string): string | undefined {
  return db.select().from(settings).where(eq(settings.key, key)).all()[0]?.value;
}

function putSetting(key: string, value: string): void {
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

// Generated once per install, persisted locally — never itself synced as a
// syncable entity, only carried inside other entities' `device_id` field
// (matches extension's getDeviceId, db.ts).
function getDeviceId(): string {
  const existing = getSetting(DEVICE_ID_KEY);
  if (existing) {
    try {
      return JSON.parse(existing) as string;
    } catch {
      // fall through to regenerate
    }
  }
  const id = uid();
  putSetting(DEVICE_ID_KEY, JSON.stringify(id));
  return id;
}

function toEntity(
  table: string,
  id: string,
  updatedAt: string,
  deletedAt: string | null,
  data: Record<string, unknown>,
): SyncEntity {
  return { table, id, data, updated_at: updatedAt, deleted_at: deletedAt };
}

function parseJsonArray(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function taskExtra(t: typeof task.$inferSelect): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  writeExtra(extra, 'description', t.description);
  writeExtra(extra, 'links', parseJsonArray(t.links));
  writeExtra(extra, 'noteEntries', parseJsonArray(t.noteEntries));
  writeExtra(extra, 'recurrence', t.recurrence ? (JSON.parse(t.recurrence) as unknown) : null);
  writeExtra(extra, 'completedDates', parseJsonArray(t.completedDates));
  writeExtra(extra, 'statusId', t.statusId);
  writeExtra(extra, 'scheduledFor', t.scheduledFor);
  writeExtra(extra, 'thisWeekAt', t.thisWeekAt);
  writeExtra(extra, 'thisWeekResolvedAt', t.thisWeekResolvedAt);
  // No preferredMode column on mobile — deliberately not written, so the
  // extension's value survives rather than being blanked.
  return extra;
}

function habitExtra(h: typeof habits.$inferSelect): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  writeExtra(extra, 'createdAt', h.createdAt);
  writeExtra(extra, 'unit', h.unit);
  writeExtra(extra, 'unitAmount', h.unitAmount);
  // As the extension sends them: present when on or set, null when not (the
  // extension reads a falsy value as off).
  writeExtra(extra, 'timeUnit', h.timeUnit ? true : null);
  writeExtra(extra, 'timer', h.timer ? true : null);
  // Null when active, so unarchiving travels.
  writeExtra(extra, 'archivedAt', h.archivedAt);
  writeExtra(extra, 'endDate', h.endDate);
  // Explicitly null when disabled so the clear travels — writeExtra now gives
  // every field that property, which is what this used to special-case.
  writeExtra(extra, 'challengeLengthDays', h.challengeLengthDays);
  writeExtra(extra, 'sortOrder', h.sortOrder);
  writeExtra(extra, 'challengeStartedAt', challengeStartedAtForPush(h.challengeLengthDays, h.challengeStartedAt));
  writeExtra(extra, 'challengeCompletedAt', h.challengeCompletedAt);
  writeExtra(extra, 'challengeSkippedDays', JSON.parse(h.challengeSkippedDays || '[]') as string[]);
  return extra;
}

// Same key names as the extension's meetingExtra — the backend's `extra`
// column is an opaque passthrough blob, so both clients must agree on them.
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

// ─── Push ─────────────────────────────────────────────────────────────────────

async function push(client: IApiClient, scope: string, epoch: number, syncDeviceId?: string): Promise<void> {
  const entities: SyncEntity[] = [];
  const deviceId = getDeviceId();

  // Demo fixtures initDb wrote are excluded until the user touches them.
  // They were never the user's, and pushing them put invented ticket refs
  // ("POM-89 Fix flaky retry test in sync engine") into real accounts.
  const seedIds = untouchedSeedIds();
  const notSeeded = <C extends AnySQLiteColumn>(col: C, ids: string[]) =>
    ids.length === 0 ? undefined : not(inArray(col, ids));


  const workspaces = db
    .select()
    .from(workspace)
    .where(and(or(isNull(workspace.syncedAt), lt(workspace.syncedAt, workspace.updatedAt)), notSeeded(workspace.id, seedIds.workspace)))
    .all();
  for (const w of workspaces) {
    entities.push(toEntity('workspace', w.id, w.updatedAt, w.deletedAt, { name: w.name, color: w.color }));
  }

  // Rows still waiting on recoverDroppedFields stay back: pushed now, their
  // migration defaults would overwrite the real values on the server.
  const projectsWaiting = unrecoveredIds(PROJECT_END_DATE_UNRECOVERED);
  const projects = db
    .select()
    .from(project)
    .where(or(isNull(project.syncedAt), lt(project.syncedAt, project.updatedAt)))
    .all()
    .filter(p => !projectsWaiting.has(p.id));
  for (const p of projects) {
    entities.push(
      toEntity('project', p.id, p.updatedAt, p.deletedAt, {
        name: p.name,
        color: p.color,
        workspace_id: p.workspaceId,
        end_date: p.endDate,
      }),
    );
  }

  const tasks = db
    .select()
    .from(task)
    .where(and(or(isNull(task.syncedAt), lt(task.syncedAt, task.updatedAt)), notSeeded(task.id, seedIds.task)))
    .all();
  for (const t of tasks) {
    entities.push(
      toEntity('task', t.id, t.updatedAt, t.deletedAt, {
        title: t.title,
        status: t.status,
        notes: '',
        workspace_id: t.workspaceId,
        project_id: t.projectId,
        parent_id: null,
        ticket_id: t.ticketRef,
        completed_at: t.completedAt,
        extra: taskExtra(t),
      }),
    );
  }

  // Every finished stretch of focus time syncs — completed *and*
  // interrupted.
  //
  // This used to push only status='completed', on the reasoning that the
  // extension "only ever sends status:'completed'". That conflated the wire
  // field with the selection: the extension hardcodes 'completed' on the
  // way out for *every* timeLog it has, and it has no notion of an
  // interrupted one — it simply records the stretch that elapsed. Mapping
  // that to "push only locally-completed sessions" silently dropped real
  // tracked time, and dropped it asymmetrically: a stopwatch session always
  // ends 'interrupted' (no deadline to reconcile against), so no stopwatch
  // time ever left the device at all, and neither did a pomodoro stopped
  // early. useTasks already counts both toward a task's total, so the phone
  // showed time no other device could see.
  //
  // active/paused still stay local — they have no endedAt and aren't
  // finished. Breaks stay local too (spec 6.1: not logged in reports).
  // Finished focus sessions carry their tombstones too: once a session is
  // deleted, an older device cannot bring back the same ID.
  const sessions = db
    .select()
    .from(pomodoroSession)
    .where(
      and(
        inArray(pomodoroSession.status, ['completed', 'interrupted']),
        eq(pomodoroSession.kind, 'focus'),
        isNotNull(pomodoroSession.endedAt),
        or(isNull(pomodoroSession.syncedAt), lt(pomodoroSession.syncedAt, pomodoroSession.updatedAt)),
      ),
    )
    .all();
  for (const s of sessions) {
    // creditedStart, not startedAt: a session whose task was swapped
    // mid-pomodoro already banked the earlier stretch as its own row, and
    // pushing the full span would credit it twice on every other device.
    const startedAt = creditedStart(s);
    const durationSeconds = Math.round((new Date(s.endedAt!).getTime() - new Date(startedAt).getTime()) / 1000);
    entities.push(
      toEntity('pomodoro_session', s.id, s.updatedAt, s.deletedAt, {
        workspace_id: s.workspaceId,
        task_id: s.taskId,
        ticket_id: null,
        mode: s.mode,
        started_at: startedAt,
        duration_seconds: durationSeconds,
        kind: 'focus',
        status: 'completed',
        device_id: deviceId,
      }),
    );
  }

  // User-global (not workspace-scoped, CLAUDE.md rule 6).
  const habitsWaiting = new Set([...unrecoveredIds(HABIT_TIME_UNIT_UNRECOVERED), ...unrecoveredIds(HABIT_END_DATE_UNRECOVERED)]);
  const habitRows = db
    .select()
    .from(habits)
    .where(and(or(isNull(habits.syncedAt), lt(habits.syncedAt, habits.updatedAt)), notSeeded(habits.id, seedIds.habits)))
    .all()
    .filter(h => !habitsWaiting.has(h.id));
  for (const h of habitRows) {
    entities.push(
      toEntity('habit', h.id, h.updatedAt, h.deletedAt, {
        name: h.name,
        icon: h.icon,
        kind: h.kind,
        target_count: h.goal,
        extra: habitExtra(h),
        ...habitFrequency(JSON.parse(h.days) as number[]),
      }),
    );
  }

  const historyRows = db
    .select()
    .from(habitHistory)
    .where(and(or(isNull(habitHistory.syncedAt), lt(habitHistory.syncedAt, habitHistory.updatedAt)), notSeeded(habitHistory.id, seedIds.habitHistory)))
    .all();
  for (const r of historyRows) {
    entities.push(
      toEntity('habit_log', r.id, r.updatedAt, null, {
        habit_id: r.habitId,
        date: r.date,
        value: r.count || (r.done ? 1 : 0),
        completed_at: null,
      }),
    );
  }

  // Workspace-scoped, like tasks (CLAUDE.md rule 6) — the one part of
  // calendar integration (Fase B6) that's genuinely cross-device. The
  // Google OAuth connection itself is deliberately NOT synced (see
  // backgroundSync-adjacent calendar utils, once B6b lands) — matches the
  // extension's real behavior, not ADR 0002's stale claim that
  // calendar_connections round-trips through SYNCED_SETTINGS.
  const meetings = db
    .select()
    .from(meeting)
    .where(or(isNull(meeting.syncedAt), lt(meeting.syncedAt, meeting.updatedAt)))
    .all();
  for (const m of meetings) {
    entities.push(
      toEntity('meeting', m.id, m.updatedAt, m.deletedAt, {
        workspace_id: m.workspaceId,
        title: m.title,
        time: m.time,
        duration_minutes: m.durationMinutes,
        logged_minutes: m.loggedMinutes,
        logged: m.logged,
        track_mode: m.trackMode,
        project_id: m.projectId,
        google_event_id: m.googleEventId,
        extra: meetingExtra(m),
      }),
    );
  }

  // Today / Priorities membership. The arrays are derived from the task
  // rows at push time rather than stored — the booleans are the source of
  // truth on this client, and keeping a second copy would let the two
  // drift. Only the timestamps live in task_order (see db/schema.ts).
  const dirtyOrders = db
    .select()
    .from(taskOrder)
    .where(or(isNull(taskOrder.syncedAt), lt(taskOrder.syncedAt, taskOrder.updatedAt)))
    .all();
  for (const o of dirtyOrders) {
    entities.push(
      toEntity('task_order', o.workspaceId, o.updatedAt, null, {
        workspace_id: o.workspaceId,
        priority_ids: orderedIds(o.workspaceId, 'priority'),
        today_ids: orderedIds(o.workspaceId, 'today'),
        backlog_ids: orderedIds(o.workspaceId, 'backlog'),
      }),
    );
  }

  // Achievements (user-global history) — append-only.
  const dirtyAchievements = db
    .select()
    .from(achievements)
    .where(or(isNull(achievements.syncedAt), lt(achievements.syncedAt, achievements.updatedAt)))
    .all();
  for (const a of dirtyAchievements) {
    entities.push(
      toEntity('achievement', a.id, a.updatedAt, a.deletedAt, {
        kind: a.kind,
        earned_on: a.earnedOn,
        habit_id: a.habitId,
      }),
    );
  }

  // Apps and their records (user-scoped, like the extension's). Apps go
  // first in the batch; the server also pushes them before records, for the
  // foreign key.
  const dirtyPlugins = db
    .select()
    .from(plugin)
    .where(or(isNull(plugin.syncedAt), lt(plugin.syncedAt, plugin.updatedAt)))
    .all();
  for (const p of dirtyPlugins) {
    entities.push(toEntity('plugin', p.id, p.updatedAt, p.deletedAt, pluginSyncData(pluginFromColumns(p))));
  }
  const dirtyRecords = db
    .select()
    .from(pluginRecord)
    .where(or(isNull(pluginRecord.syncedAt), lt(pluginRecord.syncedAt, pluginRecord.updatedAt)))
    .all();
  for (const r of dirtyRecords) {
    entities.push(toEntity('plugin_record', r.id, r.updatedAt, r.deletedAt, pluginRecordSyncData(recordFromColumns(r))));
  }

  // Shared preferences. utils/syncedSettings.ts owns the reshaping between
  // mobile's one-row-per-setting storage and the wire's bundled
  // timer_settings — see that file for why neither side changed.
  // The date each one is sent with, so an edit made during the request stays
  // dirty.
  const sentSettings = new Map<(typeof WIRE_KEYS)[number], string>();
  for (const key of WIRE_KEYS) {
    const updatedAt = pendingSettingDate(key);
    const value = updatedAt && readWireSetting(key);
    if (!updatedAt || value === undefined) continue;
    sentSettings.set(key, updatedAt);
    entities.push(toEntity('user_setting', settingId(key), updatedAt, null, { key, value }));
  }

  // Device heartbeat — registers this install, same pattern as extension's.
  entities.push(
    toEntity('device', deviceId, nowIso(), null, {
      kind: 'mobile',
      name: 'Mobile',
      browser: 'Mobile',
      version: '',
      synced: true,
    }),
  );

  if (entities.length === 0) return;
  await pushEntities(client, { entities }, syncDeviceId);
  db.transaction(() => {
    if (localSyncEpoch(scope) === epoch) markSynced();
  });

  function markSynced(): void {
    // Stamp syncedAt only on rows whose updatedAt still matches what was read
    // at the top of this function (per-row, not a bulk `id IN (...)`) — a row
    // edited again while pushEntities' request was in flight now has a newer
    // updatedAt than its own snapshot, so this condition correctly skips it,
    // leaving it dirty for the next sync. Stamping unconditionally (matching
    // extension's own syncEngine.ts, which has this same race) would mark it
    // synced anyway, silently dropping that edit until the row changes again
    // (Greptile P1).
    const ts = nowIso();
    for (const w of workspaces) {
      db.update(workspace)
        .set({ syncedAt: ts })
        .where(and(eq(workspace.id, w.id), eq(workspace.updatedAt, w.updatedAt)))
        .run();
    }
    for (const p of projects) {
      db.update(project)
        .set({ syncedAt: ts })
        .where(and(eq(project.id, p.id), eq(project.updatedAt, p.updatedAt)))
        .run();
    }
    for (const t of tasks) {
      db.update(task)
        .set({ syncedAt: ts })
        .where(and(eq(task.id, t.id), eq(task.updatedAt, t.updatedAt)))
        .run();
    }
    for (const s of sessions) {
      db.update(pomodoroSession)
        .set({ syncedAt: ts })
        .where(and(eq(pomodoroSession.id, s.id), eq(pomodoroSession.updatedAt, s.updatedAt)))
        .run();
    }
    for (const h of habitRows) {
      db.update(habits)
        .set({ syncedAt: ts })
        .where(and(eq(habits.id, h.id), eq(habits.updatedAt, h.updatedAt)))
        .run();
    }
    for (const r of historyRows) {
      db.update(habitHistory)
        .set({ syncedAt: ts })
        .where(and(eq(habitHistory.id, r.id), eq(habitHistory.updatedAt, r.updatedAt)))
        .run();
    }
    for (const m of meetings) {
      db.update(meeting)
        .set({ syncedAt: ts })
        .where(and(eq(meeting.id, m.id), eq(meeting.updatedAt, m.updatedAt)))
        .run();
    }
    for (const [key, updatedAt] of sentSettings) {
      markSettingSynced(key, updatedAt);
    }
    for (const o of dirtyOrders) {
      db.update(taskOrder)
        .set({ syncedAt: ts })
        .where(and(eq(taskOrder.workspaceId, o.workspaceId), eq(taskOrder.updatedAt, o.updatedAt)))
        .run();
    }
    for (const p of dirtyPlugins) {
      db.update(plugin)
        .set({ syncedAt: ts })
        .where(and(eq(plugin.id, p.id), eq(plugin.updatedAt, p.updatedAt)))
        .run();
    }
    for (const r of dirtyRecords) {
      db.update(pluginRecord)
        .set({ syncedAt: ts })
        .where(and(eq(pluginRecord.id, r.id), eq(pluginRecord.updatedAt, r.updatedAt)))
        .run();
    }
  }
}

// ─── Recovery ─────────────────────────────────────────────────────────────────

/**
 * Fills in the fields older builds dropped, on the rows that still hold the
 * migration's defaults (see utils/recovery.ts), from the server's copy. Only
 * those fields and only those rows: nothing else is applied, and rows the
 * user has edited here since are no longer on the list. Runs before a push;
 * until it has succeeded, push() holds those rows back.
 */
async function recoverDroppedFields(client: IApiClient, scope: string, epoch: number, deviceId?: string): Promise<void> {
  const projectIds = unrecoveredIds(PROJECT_END_DATE_UNRECOVERED);
  const timeUnitIds = unrecoveredIds(HABIT_TIME_UNIT_UNRECOVERED);
  const habitEndDateIds = unrecoveredIds(HABIT_END_DATE_UNRECOVERED);
  if (projectIds.size === 0 && timeUnitIds.size === 0 && habitEndDateIds.size === 0) return;
  const response = await pullEntities(client, undefined, deviceId);
  if (localSyncEpoch(scope) !== epoch) throw new Error('The sync mirror changed. Try again.');
  for (const e of response.entities) {
    if (e.table === 'project' && projectIds.has(e.id)) {
      const endDate = e.data.end_date;
      db.update(project)
        .set({ endDate: typeof endDate === 'string' && endDate ? endDate : null })
        .where(eq(project.id, e.id))
        .run();
    } else if (e.table === 'habit' && (timeUnitIds.has(e.id) || habitEndDateIds.has(e.id))) {
      // Only the fields still waiting: one the user has chosen here stays.
      const x = (e.data.extra ?? {}) as Record<string, unknown>;
      db.update(habits)
        .set({
          ...(timeUnitIds.has(e.id) ? { timeUnit: Boolean(x.timeUnit) } : {}),
          ...(habitEndDateIds.has(e.id) ? { endDate: typeof x.endDate === 'string' && x.endDate ? x.endDate : null } : {}),
        })
        .where(eq(habits.id, e.id))
        .run();
    }
  }
  // Rows the server doesn't have (created offline, never pushed) have nothing
  // to recover: their defaults are all there is.
  clearUnrecovered(PROJECT_END_DATE_UNRECOVERED);
  clearUnrecovered(HABIT_TIME_UNIT_UNRECOVERED);
  clearUnrecovered(HABIT_END_DATE_UNRECOVERED);
}

// ─── Pull ─────────────────────────────────────────────────────────────────────

async function pull(
  client: IApiClient, scope: string, epoch: number, deviceId?: string, full = false,
  onLocalData?: () => Promise<void>,
): Promise<PullResponse> {
  // One full pull the first time a build that stores apps syncs: older
  // builds ignored plugin rows but still advanced the cursor past them, so an
  // incremental pull would never bring back apps saved before the upgrade.
  const appsPulled = getSetting(APPS_FULL_PULL_KEY) === scope;
  const since = appsPulled && !full ? readPullCursor(getSetting(SYNC_LAST_PULL_KEY), scope) : undefined;
  const response = full && deviceId ? await pullFinalEntities(client, deviceId) : await pullEntities(client, since, deviceId);
  if (deviceId) {
    const { data: { session } } = await getMobileSupabase().auth.getSession();
    if (!session || !API_URL || pullScope(session.user.id, API_URL) !== scope) throw new Error('The active sync account changed.');
  }

  // Don't install a merge if local data appeared during the first download.
  if (onLocalData && needsSyncChoice(scope)) {
    await onLocalData();
    return response;
  }

  // Habits whose clock this pull found it must stop, stopped once it has all landed.
  const clockStops = new Set<string>();
  const ordered = db.transaction(() => {
    if (localSyncEpoch(scope) !== epoch) throw new Error('The sync mirror changed. Try again.');
    const rows = applyPullRows(response, clockStops);
    putSetting(SYNC_LAST_PULL_KEY, writePullCursor(scope, response.server_time));
    putSetting(APPS_FULL_PULL_KEY, scope);
    return rows;
  });
  for (const habitId of clockStops) stopHabitClock(habitId);
  // A running habit clock follows what the pull changed: when its habit (a
  // new goal) or one of its logs (time added elsewhere) came in, its goal
  // moment is worked out again, or a goal raised on another device would
  // still be announced, and saved as done, at the old moment.
  const clockHabit = runningHabitClockId();
  if (clockHabit && ordered.some(e =>
    (e.table === 'habit' && e.id === clockHabit)
    || (e.table === 'habit_log' && String(e.data.habit_id ?? '') === clockHabit))) {
    rebaseHabitClock(clockHabit);
  }

  // A device that had nothing but demo fixtures and just received an
  // account's real content doesn't need to be asked anything — the
  // fixtures go. Only fires when the user made nothing themselves.
  dropSeedIfSupersededBy(response.entities.length);

  mergeDuplicatePluginInstalls();
  return response;
}

function applyPullRows(response: PullResponse, clockStops: Set<string>): SyncEntity[] {
  // task_order names tasks and has to land after every task in the snapshot.
  const ordered = [...response.entities].sort(
    (a, b) => Number(a.table === 'task_order') - Number(b.table === 'task_order'),
  );
  for (const entity of ordered) applyEntity(entity, clockStops);
  return ordered;
}

/** `clockStops` collects habits whose running clock must stop after the pull. */
function applyEntity(entity: SyncEntity, clockStops?: Set<string>): void {
  const { table, id, data, updated_at, deleted_at } = entity;
  const syncedAt = updated_at;

  switch (table) {
    case 'workspace': {
      const existing = db.select().from(workspace).where(eq(workspace.id, id)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      db.insert(workspace)
        .values({
          id,
          name: String(data.name ?? 'Workspace'),
          color: String(data.color ?? '#6366f1'),
          // The server's real created_at when it sends one. Falling back to
          // updated_at makes every synced workspace look brand new, and
          // useWorkspace picks the oldest when no active one is stored — so
          // the fallback pinned the device to its own seeded workspace and
          // the account's real ones could never become active.
          createdAt: existing?.createdAt ?? (data.created_at as string | undefined) ?? updated_at,
          updatedAt: updated_at,
          deletedAt: deleted_at,
          syncedAt,
        })
        .onConflictDoUpdate({
          target: workspace.id,
          set: { name: String(data.name ?? 'Workspace'), color: String(data.color ?? '#6366f1'), updatedAt: updated_at, deletedAt: deleted_at, syncedAt },
        })
        .run();
      break;
    }

    case 'project': {
      const existing = db.select().from(project).where(eq(project.id, id)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      const workspaceId = (data.workspace_id as string | null) ?? existing?.workspaceId;
      if (!workspaceId) return; // can't satisfy the NOT NULL FK — skip rather than crash
      const row = {
        id,
        workspaceId,
        name: String(data.name ?? ''),
        color: String(data.color ?? '#6366f1'),
        endDate: (data.end_date as string | null | undefined) ?? null,
        createdAt: existing?.createdAt ?? updated_at,
        updatedAt: updated_at,
        deletedAt: deleted_at,
        syncedAt,
      };
      db.insert(project)
        .values(row)
        .onConflictDoUpdate({ target: project.id, set: { ...row, id: undefined, createdAt: undefined } as never })
        .run();
      break;
    }

    case 'task': {
      const existing = db.select().from(task).where(eq(task.id, id)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      const workspaceId = (data.workspace_id as string | null) ?? existing?.workspaceId;
      if (!workspaceId) return; // can't satisfy the NOT NULL FK — skip rather than crash
      const extra = (data.extra ?? {}) as Record<string, unknown>;
      // The `'key' in extra` checks below are the read side of the shared
      // wire contract (shared/types sync-wire.ts): a present key wins even
      // when null or empty, an absent one leaves the local value alone.
      const description = 'description' in extra ? (extra.description as string | null) : existing?.description;
      const links = 'links' in extra ? JSON.stringify(extra.links) : (existing?.links ?? '[]');
      const noteEntries = 'noteEntries' in extra ? JSON.stringify(extra.noteEntries) : (existing?.noteEntries ?? '[]');
      const recurrence = 'recurrence' in extra ? JSON.stringify(extra.recurrence) : (existing?.recurrence ?? null);
      const completedDates = 'completedDates' in extra ? JSON.stringify(extra.completedDates) : (existing?.completedDates ?? '[]');
      const statusId = 'statusId' in extra ? (extra.statusId as string | null) : (existing?.statusId ?? null);
      const scheduledFor = 'scheduledFor' in extra ? (extra.scheduledFor as string | null) : (existing?.scheduledFor ?? null);
      const thisWeekAt = 'thisWeekAt' in extra ? (extra.thisWeekAt as string | null) : (existing?.thisWeekAt ?? null);
      const thisWeekResolvedAt = 'thisWeekResolvedAt' in extra
        ? (extra.thisWeekResolvedAt as string | null)
        : (existing?.thisWeekResolvedAt ?? null);
      db.insert(task)
        .values({
          id,
          workspaceId,
          title: String(data.title ?? ''),
          ticketRef: (data.ticket_id as string | null) ?? null,
          // Kept from the server when it has one, and never downgraded to
          // null by a client that simply didn't send it — the same rule the
          // backend's COALESCE enforces on the way up.
          completedAt: (data.completed_at as string | null) ?? existing?.completedAt ?? null,
          meta: existing?.meta ?? null,
          status: (data.status as typeof task.$inferSelect.status) ?? 'todo',
          statusId,
          projectId: (data.project_id as string | null) ?? null,
          isPriority: existing?.isPriority ?? false,
          isToday: existing?.isToday ?? false,
          recurrence,
          completedDates,
          scheduledFor,
          thisWeekAt,
          thisWeekResolvedAt,
          description,
          links,
          noteEntries,
          sortOrder: existing?.sortOrder ?? 0,
          createdAt: existing?.createdAt ?? updated_at,
          updatedAt: updated_at,
          deletedAt: deleted_at,
          syncedAt,
        })
        .onConflictDoUpdate({
          target: task.id,
          set: {
            workspaceId,
            title: String(data.title ?? ''),
            ticketRef: (data.ticket_id as string | null) ?? null,
          // Kept from the server when it has one, and never downgraded to
          // null by a client that simply didn't send it — the same rule the
          // backend's COALESCE enforces on the way up.
          completedAt: (data.completed_at as string | null) ?? existing?.completedAt ?? null,
            status: (data.status as typeof task.$inferSelect.status) ?? 'todo',
            statusId,
            projectId: (data.project_id as string | null) ?? null,
            recurrence,
            completedDates,
            scheduledFor,
            thisWeekAt,
            thisWeekResolvedAt,
            description,
            links,
            noteEntries,
            updatedAt: updated_at,
            deletedAt: deleted_at,
            syncedAt,
          },
        })
        .run();
      break;
    }

    case 'pomodoro_session': {
      // Mobile has a real sessions table (unlike extension, which merges
      // this into the owning task's embedded timeLogs) — a pulled session
      // is just a normal upsert-by-id.
      const existing = db.select().from(pomodoroSession).where(eq(pomodoroSession.id, id)).all()[0];
      if (!deleted_at && existing && (existing.deletedAt || existing.updatedAt >= updated_at)) return;
      if (deleted_at && existing?.deletedAt && existing.updatedAt >= updated_at && existing.syncedAt) return;
      const workspaceId = (data.workspace_id as string | null) ?? existing?.workspaceId;
      if (!workspaceId) return;
      const startedAt = String(data.started_at ?? updated_at);
      const durationSeconds = Number(data.duration_seconds ?? 0);
      const endedAt = new Date(new Date(startedAt).getTime() + durationSeconds * 1000).toISOString();
      const row = {
        id,
        workspaceId,
        mode: (data.mode as typeof pomodoroSession.$inferSelect.mode) ?? 'pomodoro',
        kind: 'focus' as const,
        taskId: (data.task_id as string | null) ?? null,
        plannedDurationSeconds: null,
        startedAt,
        pausedAt: null,
        endedAt,
        status: 'completed' as const,
        notificationId: null,
        // A pulled historical session never has a live prompt to resolve —
        // leaving this false would make it show up in mostRecentUnresolved
        // (useTimer.ts) and surface a stale "want a break?" banner for a
        // session that finished on another device.
        promptResolved: true,
        updatedAt: updated_at,
        deletedAt: deleted_at,
        syncedAt,
      };
      db.insert(pomodoroSession)
        .values(row)
        .onConflictDoUpdate({ target: pomodoroSession.id, set: { ...row, id: undefined } as never })
        .run();
      break;
    }

    case 'user_setting': {
      const settingKey = String(data.key ?? '');

      // Shared preferences, reshaped by utils/syncedSettings.ts. Applied
      // through acceptRemoteSetting so arriving values don't immediately
      // queue themselves for a push back — two devices would otherwise
      // trade the same setting forever.
      if ((WIRE_KEYS as string[]).includes(settingKey)) {
        if (deleted_at) return;
        acceptRemoteSetting(settingKey as (typeof WIRE_KEYS)[number], data.value, updated_at);
        break;
      }

      // Anything else that isn't the beacon is a key mobile has no local
      // equivalent for (timezone) — left alone rather than stored unused.
      if (settingKey !== 'active_timer') return;

      const value = data.value as Record<string, unknown> | null | undefined;
      if (deleted_at || value == null) {
        db.delete(settings).where(eq(settings.key, REMOTE_TIMER_KEY)).run();
        return;
      }
      // Our own beacon, echoed back by the server. Without this guard the
      // phone shows itself a banner saying its own timer runs "on another
      // device" — the extension has the same check for the same reason.
      if (value.device_id === getDeviceId()) {
        db.delete(settings).where(eq(settings.key, REMOTE_TIMER_KEY)).run();
        return;
      }
      const stored = getSetting(REMOTE_TIMER_KEY);
      if (stored) {
        try {
          const prev = JSON.parse(stored) as { updated_at?: string };
          // Beacons from two devices race; keep the newest rather than
          // whichever happened to arrive last in this batch.
          if (prev.updated_at && prev.updated_at >= updated_at) return;
        } catch {
          /* unparseable — overwrite it */
        }
      }
      putSetting(REMOTE_TIMER_KEY, JSON.stringify({ ...value, updated_at }));
      break;
    }

    case 'task_order': {
      const existing = db.select().from(taskOrder).where(eq(taskOrder.workspaceId, id)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      applyTaskOrder(
        id,
        Array.isArray(data.priority_ids) ? (data.priority_ids as string[]) : [],
        Array.isArray(data.today_ids) ? (data.today_ids as string[]) : [],
        Array.isArray(data.backlog_ids) ? (data.backlog_ids as string[]) : [],
      );
      db.insert(taskOrder)
        .values({ workspaceId: id, updatedAt: updated_at, syncedAt })
        .onConflictDoUpdate({
          target: taskOrder.workspaceId,
          set: { updatedAt: updated_at, syncedAt },
        })
        .run();
      break;
    }

    // App timestamps are compared and stored in the client's ISO form, as in
    // the extension: the server writes whole seconds without ".000", and as
    // text "…00Z" sorts after a newer "…00.800Z".
    case 'plugin': {
      const updatedAt = iso(updated_at, updated_at);
      const existing = db.select({ updatedAt: plugin.updatedAt }).from(plugin).where(eq(plugin.id, id)).all()[0];
      if (existing && existing.updatedAt >= updatedAt) return;
      // An update never happens here: it arrives from the extension with the
      // habit connection already settled (settingsAfterManifestChange), so the
      // row is taken as it is.
      putPlugins([pluginFromSync({ id, updatedAt, deletedAt: deleted_at ? iso(deleted_at, deleted_at) : null }, data)]);
      break;
    }

    case 'plugin_record': {
      const updatedAt = iso(updated_at, updated_at);
      const existing = db.select({ updatedAt: pluginRecord.updatedAt }).from(pluginRecord).where(eq(pluginRecord.id, id)).all()[0];
      if (existing && existing.updatedAt >= updatedAt) return;
      putRecords([pluginRecordFromSync({ id, updatedAt, deletedAt: deleted_at ? iso(deleted_at, deleted_at) : null }, data)]);
      break;
    }

    case 'achievement': {
      const existing = db.select().from(achievements).where(eq(achievements.id, id)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      const row = {
        id,
        kind: String(data.kind ?? ''),
        earnedOn: String(data.earned_on ?? '').slice(0, 10),
        habitId: (data.habit_id as string | null) ?? null,
        createdAt: existing?.createdAt ?? updated_at,
        updatedAt: updated_at,
        deletedAt: deleted_at,
        syncedAt,
      };
      db.insert(achievements)
        .values(row)
        .onConflictDoUpdate({ target: achievements.id, set: { ...row, id: undefined, createdAt: undefined } as never })
        .run();
      break;
    }

    case 'habit': {
      const existing = db.select().from(habits).where(eq(habits.id, id)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      const days = habitDaysFromServer(String(data.frequency ?? 'daily'), data.frequency_days as string | null | undefined);
      const hExtra = (data.extra ?? {}) as Record<string, unknown>;
      const challengeLengthDays = 'challengeLengthDays' in hExtra
        ? (hExtra.challengeLengthDays as number | null)
        : (existing?.challengeLengthDays ?? null);
      const row = {
        id,
        name: String(data.name ?? ''),
        icon: String(data.icon ?? 'star'),
        kind: (data.kind as typeof habits.$inferSelect.kind) ?? 'boolean',
        goal: data.target_count != null ? (data.target_count as number) : null,
        unit: 'unit' in hExtra ? (hExtra.unit as string | null) : (existing?.unit ?? null),
        unitAmount: 'unitAmount' in hExtra ? (hExtra.unitAmount as number | null) : (existing?.unitAmount ?? null),
        // Absent means off: the extension leaves both out when they're unset,
        // and reads them back the same way.
        timeUnit: Boolean(hExtra.timeUnit),
        timer: Boolean(hExtra.timer),
        archivedAt: typeof hExtra.archivedAt === 'string' && hExtra.archivedAt ? hExtra.archivedAt : null,
        endDate: typeof hExtra.endDate === 'string' && hExtra.endDate ? hExtra.endDate : null,
        challengeLengthDays,
        days: JSON.stringify(days),
        sortOrder: typeof hExtra.sortOrder === 'number' ? hExtra.sortOrder : (existing?.sortOrder ?? 0),
        challengeStartedAt: challengeStartedAtFromPull(hExtra, challengeLengthDays, existing?.challengeStartedAt),
        challengeCompletedAt: 'challengeCompletedAt' in hExtra
          ? (hExtra.challengeCompletedAt as string | null)
          : (existing?.challengeCompletedAt ?? null),
        challengeSkippedDays: Array.isArray(hExtra.challengeSkippedDays)
          ? JSON.stringify(hExtra.challengeSkippedDays)
          : (existing?.challengeSkippedDays ?? '[]'),
        // Immutable, so unlike the other extras it falls back to the
        // existing/local value (then updated_at) rather than dropping.
        createdAt: (hExtra.createdAt as string | undefined) ?? existing?.createdAt ?? updated_at,
        updatedAt: updated_at,
        deletedAt: deleted_at,
        syncedAt,
      };
      db.insert(habits)
        .values(row)
        .onConflictDoUpdate({ target: habits.id, set: { ...row, id: undefined, createdAt: undefined } as never })
        .run();
      // Archived, or no longer a timer, on another device: a clock running on
      // it here stops (and saves its time), so it can't keep counting unseen.
      // After the whole pull, not here: the habit's newer logs may come later
      // in the same batch, and the time has to add to them, not to the stale
      // count (whose fresh timestamp would then make the pull skip them).
      if (row.archivedAt || !row.timer) clockStops?.add(id);
      break;
    }

    case 'habit_log': {
      const habitId = String(data.habit_id ?? '');
      const date = String(data.date ?? '');
      if (!habitId || !date) return;
      // Looked up by the recomputed deterministic id, not the wire entity's
      // own `id` — the upsert below always targets habitLogId(habitId,
      // date) regardless of what the server sent, so the LWW guard has to
      // check the SAME row it's about to write, or a server id that happens
      // to differ would miss the real local row entirely and let a stale
      // server value overwrite newer local progress unchecked (Greptile P1).
      const localId = habitLogId(habitId, date);
      const existing = db.select().from(habitHistory).where(eq(habitHistory.id, localId)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      const value = Number(data.value ?? 0);
      db.insert(habitHistory)
        .values({
          id: localId,
          habitId,
          date,
          count: value,
          done: value > 0,
          updatedAt: updated_at,
          deletedAt: null,
          syncedAt,
        })
        .onConflictDoUpdate({
          target: habitHistory.id,
          set: { count: value, done: value > 0, updatedAt: updated_at, syncedAt },
        })
        .run();
      break;
    }

    case 'meeting': {
      const existing = db.select().from(meeting).where(eq(meeting.id, id)).all()[0];
      if (existing && existing.updatedAt >= updated_at) return;
      const workspaceId = (data.workspace_id as string | null) ?? existing?.workspaceId;
      if (!workspaceId) return; // can't satisfy the NOT NULL FK — skip rather than crash
      const mExtra = (data.extra ?? {}) as Record<string, unknown>;
      const row = {
        id,
        workspaceId,
        title: String(data.title ?? ''),
        time: String(data.time ?? updated_at),
        durationMinutes: Number(data.duration_minutes ?? 0),
        trackMode: (data.track_mode as MeetingRow['trackMode']) ?? 'once',
        logged: Boolean(data.logged ?? false),
        loggedMinutes: data.logged_minutes != null ? Number(data.logged_minutes) : null,
        projectId: (data.project_id as string | null) ?? null,
        notes: String(mExtra.notes ?? ''),
        description: mExtra.description !== undefined ? String(mExtra.description) : null,
        recurringLabel: mExtra.recurringLabel ? String(mExtra.recurringLabel) : null,
        googleEventId: (data.google_event_id as string | null) ?? null,
        recurringEventId: mExtra.recurringEventId ? String(mExtra.recurringEventId) : null,
        calendarId: mExtra.calendarId ? String(mExtra.calendarId) : null,
        calendarName: mExtra.calendarName ? String(mExtra.calendarName) : null,
        calendarColor: mExtra.calendarColor ? String(mExtra.calendarColor) : null,
        createdAt: existing?.createdAt ?? updated_at,
        updatedAt: updated_at,
        deletedAt: deleted_at,
        syncedAt,
      };
      db.insert(meeting)
        .values(row)
        .onConflictDoUpdate({ target: meeting.id, set: { ...row, id: undefined, createdAt: undefined } as never })
        .run();
      break;
    }

    // 'device', 'user_setting', 'task_order', 'detection_rule': no local
    // table/handling for these yet (device is push-only even on extension;
    // the rest are documented gaps at the top of this file) — ignored, not
    // an error.
    default:
      break;
  }
}

// ─── Workspace normalization ────────────────────────────────────────────────
// Ported from extension's db.ts normalizeWorkspaces/migrateWorkspaceData.
// Every client seeds its OWN workspace on first run (db/client.ts's initDb)
// — with no server-side identity to converge on, a laptop's extension and a
// phone's fresh mobile install both end up pushing a same-named "Personal"
// workspace as a genuinely different row, and nothing before this reconciled
// them. This runs after every pull (when it can see workspaces other devices
// pushed) and merges same-named ones into the one with the lexicographically
// smallest id — deterministic, so every device converges on the same
// "winner" independently without needing to coordinate.
//
// Narrower than extension's port: mobile has no taskOrder table yet (task_order
// is a documented gap at the top of this file) and habits are user-global,
// not workspace-scoped (schema.ts) — so there's nothing habit- or
// priority-order-related to carry over, just the four workspace-scoped
// entity tables below.
// Calendar connections are kept outside the database (utils/googleCalendar.ts,
// which imports this module): it asks to hear of a merge instead.
let workspacesMerged: (() => void) | undefined;
export function onWorkspacesMerged(listener: () => void): void {
  workspacesMerged = listener;
}

function wsNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function migrateWorkspaceData(fromId: string, toId: string): boolean {
  const ts = nowIso();
  let moved = 0;
  moved += db.update(task).set({ workspaceId: toId, updatedAt: ts }).where(eq(task.workspaceId, fromId)).run().changes;
  moved += db.update(project).set({ workspaceId: toId, updatedAt: ts }).where(eq(project.workspaceId, fromId)).run().changes;
  moved += db.update(meeting).set({ workspaceId: toId, updatedAt: ts }).where(eq(meeting.workspaceId, fromId)).run().changes;
  moved += db
    .update(pomodoroSession)
    .set({ workspaceId: toId, updatedAt: ts })
    .where(eq(pomodoroSession.workspaceId, fromId))
    .run().changes;
  return moved > 0;
}

/** Merges same-named workspaces into the one with the smallest id and
 *  re-homes anything still pointing at a tombstoned workspace whose name has
 *  a living successor. Returns true when something changed (caller should
 *  push the result). */
function normalizeWorkspaces(): boolean {
  const all = db.select().from(workspace).all();
  const alive = all.filter(w => !w.deletedAt);
  let changed = false;

  const groups = new Map<string, typeof alive>();
  for (const w of alive) {
    const key = wsNameKey(w.name);
    const existing = groups.get(key);
    if (existing) existing.push(w);
    else groups.set(key, [w]);
  }

  const canonicalByName = new Map<string, (typeof alive)[number]>();
  for (const [key, group] of groups) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    const canonical = group[0];
    if (!canonical) continue;
    canonicalByName.set(key, canonical);
    for (const dup of group.slice(1)) {
      if (migrateWorkspaceData(dup.id, canonical.id)) changed = true;
      db.update(workspace).set({ deletedAt: nowIso(), updatedAt: nowIso() }).where(eq(workspace.id, dup.id)).run();
      changed = true;
    }
  }

  for (const dead of all.filter(w => w.deletedAt)) {
    const target = canonicalByName.get(wsNameKey(dead.name));
    if (!target || target.id === dead.id) continue;
    if (migrateWorkspaceData(dead.id, target.id)) changed = true;
  }

  return changed;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** `synced`: this device now has what the account had. `off`: it doesn't
 *  sync. `waiting`: the user still has to answer the merge-or-replace question. */
export type SyncOutcome = 'synced' | 'off' | 'waiting';

/** One push+pull cycle. No-ops quietly if not signed in or API_URL isn't
 *  configured — callers don't need to check auth state first. Entitlement
 *  itself is enforced server-side (403 if the account isn't sync-eligible);
 *  this doesn't duplicate that check client-side. */
export async function syncNow(): Promise<SyncOutcome> {
  if (!API_URL) return 'off';
  const supabase = getMobileSupabase();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) return 'off';

  const client = new TokenApiClient(API_URL, session.access_token);
  // Scoped so the cursor can't outlive the account or the backend it was
  // issued by — switching either invalidates it into a full pull.
  const scope = pullScope(session.user.id, API_URL);

  // Free accounts cannot sync, and asking them anything about it is worse
  // than doing nothing. Without this the next line raised "This device
  // already has data", both answers pushed, the backend returned 403
  // (require_sync_entitlement), and the user got "Sync failed" — a question
  // they were asked, answered, and could never have acted on.
  //
  // Ahead of the choice prompt on purpose: the entitlement decides whether
  // the question is worth asking at all.
  const mode = getSyncMode();
  if (mode === 'off') return 'off';
  let outcome: SyncOutcome = 'waiting';
  await syncWithEpochRecovery(client, localSyncEpoch(scope), async next => {
    const current = (await supabase.auth.getSession()).data.session;
    if (current?.user.id !== session.user.id) throw new Error('The active sync account changed.');
    resetSyncMetadata(scope, next);
    if (getPendingSyncChoice()?.scope === scope) resolveSyncChoice();
  }, async (current, epoch) => {
    outcome = await syncCycle(current, scope, session.user.id, mode, epoch);
  });
  return outcome;
}

function localSyncEpoch(scope: string): number {
  return readSyncEpoch(getSetting(SYNC_EPOCH_KEY), scope);
}

function resetSyncMetadata(scope: string, epoch: number): void {
  db.transaction(tx => {
    if (localSyncEpoch(scope) >= epoch) return;
    const tables = [workspace, project, task, taskOrder, pomodoroSession, habits, habitHistory, achievements, meeting, plugin, pluginRecord];
    for (const table of tables) tx.update(table).set({ syncedAt: null }).run();
    const keys = tx.select({ key: settings.key }).from(settings).all().map(row => row.key);
    const markers = keys.filter(key => key === SYNC_LAST_PULL_KEY || key === APPS_FULL_PULL_KEY || key.endsWith('_synced_at'));
    if (markers.length) tx.delete(settings).where(inArray(settings.key, markers)).run();
    putSetting(SYNC_EPOCH_KEY, writeSyncEpoch(scope, epoch));
  });
}

async function syncCycle(client: IApiClient, scope: string, userId: string, mode: SyncMode, epoch: number): Promise<SyncOutcome> {
  const deviceId = mode === 'agent' ? getDeviceId() : undefined;
  if (deviceId && !await admitAgentSync(client, deviceId, () => pull(client, scope, epoch, deviceId, true))) return 'off';

  // A device with local data signing into an account for the first time has
  // to say whether to combine the two or take the account's copy. Gating
  // here rather than at the call sites is the point: every automatic trigger
  // (mutation debounce, foreground, cold start, 60s poll, background fetch)
  // funnels through this one function, and any of them merging while the
  // dialog is still open would decide the question for the user.
  let asked = false;
  async function ask(): Promise<SyncOutcome> {
    asked = true;
    if (getPendingSyncChoice()?.scope !== scope) {
      const available = hasReplaceableSyncContent(await pullEntities(client, undefined, deviceId));
      const current = (await getMobileSupabase().auth.getSession()).data.session;
      if (current?.user.id === userId && needsSyncChoice(scope)) requestSyncChoice(scope, available);
    }
    return 'waiting';
  }

  const choice = getSyncChoice(scope);
  if (!choice && hasLocalData()) return ask();
  // Before anything is pushed: rows still holding migration defaults for the
  // fields older builds dropped get their real values (utils/recovery.ts).
  await recoverDroppedFields(client, scope, epoch, deviceId);
  // Recovery yields even when there's nothing to recover. Recheck just
  // before push builds its batch synchronously (including device settings).
  if (!choice && hasLocalData()) return ask();
  await push(client, scope, epoch, deviceId);
  await pull(client, scope, epoch, deviceId, false, choice ? undefined : async () => void (await ask()));
  if (!choice) return asked ? 'waiting' : 'synced';
  // Same-named workspaces from other installs/devices converge into one
  // canonical id; if that moved anything, push the result right away
  // (mirrors extension's syncAll).
  const merged = normalizeWorkspaces();
  // Also when this device merged nothing: another one's merge arrives by pull.
  workspacesMerged?.();
  if (merged) {
    await push(client, scope, epoch, deviceId);
  }
  return 'synced';
}

/** Fetch and verify a full snapshot before offering it to the local
 *  replacement transaction. Never erase first and depend on another pull. */
export async function resolveSyncChoiceAndSync(scope: string, choice: SyncChoice): Promise<void> {
  const { data: { session } } = await getMobileSupabase().auth.getSession();
  const mode = getSyncMode();
  if (!API_URL || !session || mode === 'off' || pullScope(session.user.id, API_URL) !== scope) {
    throw new Error('The active sync account changed.');
  }
  if (choice === 'cloud') {
    const epoch = localSyncEpoch(scope);
    const client = withSyncEpoch(new TokenApiClient(API_URL, session.access_token), epoch);
    const snapshot = await pullEntities(client, undefined, mode === 'agent' ? getDeviceId() : undefined);
    const current = (await getMobileSupabase().auth.getSession()).data.session;
    if (current?.user.id !== session.user.id || getSyncMode() !== mode) throw new Error('The active sync account changed.');
    if (!hasReplaceableSyncContent(snapshot)) {
      requestSyncChoice(scope, false);
      throw new Error('There is no account data to replace this device’s copy. Nothing was deleted.');
    }
    replaceLocalData(() => {
      if (localSyncEpoch(scope) !== epoch) throw new Error('The sync mirror changed. Try again.');
      applyPullRows(snapshot, new Set<string>());
      putSetting(SYNC_LAST_PULL_KEY, writePullCursor(scope, snapshot.server_time));
      putSetting(APPS_FULL_PULL_KEY, scope);
      recordSyncChoice(scope, choice);
    });
  } else {
    recordSyncChoice(scope, choice);
  }
  resolveSyncChoice();
  await syncNow();
}

export async function agentSyncDeviceStatus(): Promise<'elsewhere' | 'draining_elsewhere' | 'ready'> {
  if (!API_URL || getSyncMode() !== 'agent') return 'ready';
  const { data: { session } } = await getMobileSupabase().auth.getSession();
  if (!session) return 'ready';
  const state = await getAgentSyncState(new TokenApiClient(API_URL, session.access_token));
  if (state.phase === 'off' || !state.device_id || state.device_id === getDeviceId()) return 'ready';
  return state.phase === 'draining' ? 'draining_elsewhere' : 'elsewhere';
}

export async function useThisDeviceForAgentSync(): Promise<void> {
  if (!API_URL || getSyncMode() !== 'agent') return;
  const { data: { session } } = await getMobileSupabase().auth.getSession();
  if (!session) return;
  await switchAgentSyncDevice(new TokenApiClient(API_URL, session.access_token), getDeviceId());
  await syncNow();
}

/** Announces the session that just started so other devices can show it.
 *
 *  Sent immediately rather than through triggerSync's 1.5s debounce: the
 *  whole point is that the web dashboard and the extension popup light up
 *  while the timer runs, and a debounce spends a meaningful slice of a
 *  five-minute break. Mirrors extension's pushActiveTimer.
 *
 *  Failures are swallowed. A beacon is a courtesy to other screens — the
 *  session itself is already recorded locally and syncs normally, so a lost
 *  beacon costs visibility, never data. */
export async function pushActiveTimer(
  startedAt: string,
  mode: string,
  taskId: string | null,
  durationSeconds: number | null,
): Promise<void> {
  await sendBeacon({
    started_at: startedAt,
    mode,
    task_id: taskId,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    duration_seconds: durationSeconds,
    device_id: getDeviceId(),
  });
}

/** Retracts the beacon. Tombstoned rather than emptied, because that is what
 *  the extension reads as "no timer running anywhere". */
export async function clearActiveTimer(): Promise<void> {
  await sendBeacon(null);
}

// Beacon writes go out one at a time, each stamped when it was requested, so
// a quick pause → resume can't reach the server reversed (LWW on updated_at).
let beaconChain: Promise<void> = Promise.resolve();
function sendBeacon(value: Record<string, unknown> | null): Promise<void> {
  const ts = nowIso();
  beaconChain = beaconChain.then(() => writeBeacon(value, ts));
  return beaconChain;
}

async function writeBeacon(value: Record<string, unknown> | null, ts: string): Promise<void> {
  if (!API_URL || getSyncMode() !== 'full') return;
  try {
    const supabase = getMobileSupabase();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const client = withSyncEpoch(new TokenApiClient(API_URL, session.access_token), localSyncEpoch(pullScope(session.user.id, API_URL)));
    await pushEntities(client, {
      entities: [
        {
          table: 'user_setting',
          id: settingId('active_timer'),
          data: { key: 'active_timer', value },
          updated_at: ts,
          deleted_at: value === null ? ts : null,
        },
      ],
    });
  } catch {
    /* see above: visibility only */
  }
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

/** Debounced, error-swallowing trigger for automatic sync points (every
 *  mutation call site, matching extension's own ~25 triggerSync() calls
 *  throughout App.tsx; also foreground/background-fetch triggers, Fase
 *  B5b). Same 1.5s window as extension's triggerSync — batches rapid
 *  changes (e.g. typing in a text field) into one push instead of one per
 *  keystroke. Deliberately silent on failure (network offline, not signed
 *  in, not entitled) — an automatic background trigger popping an error
 *  Alert would be wrong UX; the manual "Sync now" button in Settings calls
 *  syncNow() directly instead, so it can surface a real failure to the user
 *  who explicitly asked for it. */
export function triggerSync(debounceMs = 1500): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    syncNow().catch(err => console.warn('[sync] triggerSync failed', err));
  }, debounceMs);
}
