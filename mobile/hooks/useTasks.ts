import type { RecurrenceRule, TaskPlacement } from '@pomodoso/types';
import { recurrenceClock, applyStatusPlacement, changeOccurrence, recurringToday, insertTodayTask, resolveTaskPlacement, placementChanges, sameRecurrenceSchedule, statusIdForSystemChange, taskScheduleDue, thisWeekStatusChanges, thisWeekTasks } from '@pomodoso/types';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect } from 'react';

import { isResolvedStatus, isUpdatedToday } from '@/constants/taskStatus';
import { db } from '@/db/client';
import { pomodoroSession, task } from '@/db/schema';
import type { NoteEntry, TaskLink, TaskStatus } from '@/db/schema';
import { cancelScheduledNotification } from '@/notifications';
import { uid } from '@/utils/id';
import { playSound } from '@/utils/sounds';
import { restorePosition } from '@/utils/restoreOrder';
import { markTaskOrderDirty, triggerSync } from '@/utils/sync';
import { creditedStart, secondsBetween } from '@/utils/time';

import { useSettings } from './useSettings';
import { useTodayDate } from './useTodayDate';
import { useWorkspace } from './useWorkspace';

// What a task was before it was resolved, so reopening it can give that back.
// `completedAt` tells a later completion (here or synced in) from the one kept.
const beforeResolved = new Map<string, { status: TaskStatus; statusId: string | null; completedAt: string }>();
// The same for a recurring occurrence, whose completion resets the series to
// Todo: `left` is that reset status id, so a later change isn't overwritten.
const beforeOccurrence = new Map<string, { status: TaskStatus; statusId: string | null; left: string | null }>();

// Read inside the write transaction: consecutive adds can precede the next live query.
function addToToday(wsId: string, id: string, write: (sortOrder: number) => void): void {
  db.transaction(() => {
    const rows = db.select({ id: task.id, status: task.status, sortOrder: task.sortOrder, recurrence: task.recurrence })
      .from(task)
      .where(and(eq(task.workspaceId, wsId), eq(task.isToday, true), isNull(task.deletedAt)))
      .orderBy(asc(task.sortOrder))
      .all().filter(row => !parseRecurrence(row.recurrence));
    const byId = new Map(rows.map(row => [row.id, row]));
    const next = insertTodayTask([...byId.keys()], id, key => byId.get(key)?.status);
    next.forEach((key, index) => {
      if (key === id) write(index);
      else if (byId.get(key)?.sortOrder !== index) {
        db.update(task).set({ sortOrder: index }).where(eq(task.id, key)).run();
      }
    });
    markTaskOrderDirty(wsId);
  });
}

function formatDuration(totalSeconds: number): string {
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function parseRecurrence(raw: string | null): RecurrenceRule | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RecurrenceRule;
  } catch {
    return null;
  }
}

function parseCompletedDates(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseLinks(raw: string): TaskLink[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseNoteEntries(raw: string): NoteEntry[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Open priorities, plus those resolved today: what counts against the limit. */
function countPriorities(
  rows: { isPriority: boolean; status: TaskStatus; updatedAt: string; recurrence: string | null }[],
  today: string,
): number {
  return rows.filter(
    t => !parseRecurrence(t.recurrence) && t.isPriority && (!isResolvedStatus(t.status) || isUpdatedToday(t.updatedAt, today)),
  ).length;
}

/**
 * What a move writes on the task itself (see placementChanges). Today and
 * Priority membership alone leaves updatedAt be, so it only comes with a change.
 */
function movedTo(to: TaskPlacement, t: { thisWeekAt: string | null; scheduledFor: string | null }) {
  const now = new Date().toISOString();
  const changes = placementChanges(to, t, now);
  return Object.keys(changes).length > 0 ? { ...changes, updatedAt: now } : {};
}

export function useTasks() {
  const today = useTodayDate();
  const { settings: settingsValue } = useSettings();
  const { workspaceId, scopeId } = useWorkspace();
  // Scoped to the active workspace, matching extension's `inWs` (App.tsx).
  // scopeId is null under "All workspaces", which drops the predicate
  // entirely rather than filtering — the same escape hatch the extension's
  // `activeWsId === 'all'` gives.
  // Without this every list mixed all workspaces together — invisible while
  // a device only ever had its own seeded workspace, and immediately wrong
  // the moment sync brought the account's real ones down.
  const { data: tasks } = useLiveQuery(
    db
      .select()
      .from(task)
      .where(scopeId === null ? isNull(task.deletedAt) : and(isNull(task.deletedAt), eq(task.workspaceId, scopeId)))
      .orderBy(asc(task.sortOrder)),
    [scopeId],
  );
  const { data: sessions } = useLiveQuery(
    db
      .select()
      .from(pomodoroSession)
      .where(scopeId === null ? isNull(pomodoroSession.deletedAt) : and(isNull(pomodoroSession.deletedAt), eq(pomodoroSession.workspaceId, scopeId))),
    [scopeId],
  );

  // Scheduled tasks move into Today when their day arrives (or after, if the
  // app wasn't opened that day), and the date is cleared, so taking the task
  // back out of Today sticks. Mirrors the extension's effect in App.tsx.
  useEffect(() => {
    // parseRecurrence, not the raw column: a pulled task with no rule can
    // carry the string 'null', which is truthy and would hold it back forever.
    const due = (tasks ?? []).filter(t => !parseRecurrence(t.recurrence) && taskScheduleDue(t.scheduledFor, t.status, today));
    if (due.length === 0) return;
    const touched = new Set<string>();
    const now = new Date().toISOString();
    for (const t of due) {
      const intoToday = !t.isToday && !t.isPriority;
      db.update(task)
        .set({ scheduledFor: null, thisWeekAt: null, updatedAt: now, ...(intoToday ? { isToday: true } : {}) })
        .where(eq(task.id, t.id))
        .run();
      if (intoToday) touched.add(t.workspaceId);
    }
    for (const ws of touched) markTaskOrderDirty(ws);
    // Clearing the date is a task change of its own, so sync either way.
    triggerSync();
  }, [tasks, today]);

  // Real time-per-task, computed from completed sessions — falls back to the
  // task's stored `meta` for tasks with no session history yet.
  const statsByTask = new Map<string, { pomos: number; seconds: number }>();
  for (const s of sessions ?? []) {
    // Breaks are carried-over from a task's focus session (see
    // useTimer.ts's startFollowUpSession) purely for display continuity —
    // spec 6.1: "Breaks are not logged in reports", so they're excluded here
    // even though they technically have a taskId.
    if (!s.taskId || !s.endedAt || s.kind !== 'focus') continue;
    // 'interrupted' counts toward seconds too — a stopwatch session always
    // ends this way (no natural deadline to reconcile), and a focus session
    // stopped early still logged real time (spec 6.1: "marked interrupted
    // with actual accumulated time"). Only a whole completed pomodoro counts
    // toward the pomo tally below.
    if (s.status !== 'completed' && s.status !== 'interrupted') continue;
    const entry = statsByTask.get(s.taskId) ?? { pomos: 0, seconds: 0 };
    entry.seconds += secondsBetween(creditedStart(s), s.endedAt);
    if (s.mode === 'pomodoro' && s.status === 'completed') entry.pomos += 1;
    statsByTask.set(s.taskId, entry);
  }

  // Adds parsed convenience fields alongside the raw JSON columns (still
  // present via the spread) — consumers that need the raw JSON (e.g.
  // writing it back unchanged) still can, without re-parsing.
  // Positions (sortOrder) count from 0 within each workspace's list, which is
  // what task_order carries. Under "All workspaces" that would interleave the
  // workspaces (every one has a position 0), so the lists go workspace by
  // workspace instead, each in its own order: what the extension's merged
  // "All" view shows. Its workspaces come in id order (Dexie returns
  // taskOrders by primary key), so the same order is used here.
  const ordered =
    scopeId === null
      ? [...(tasks ?? [])].sort((a, b) =>
          a.workspaceId === b.workspaceId ? a.sortOrder - b.sortOrder : a.workspaceId < b.workspaceId ? -1 : 1,
        )
      : (tasks ?? []);

  const withMeta = ordered.map(t => {
    const stats = statsByTask.get(t.id);
    const recurrenceRule = parseRecurrence(t.recurrence);
    // Old orders can still place templates in either section after a pull.
    if (recurrenceRule) t = { ...t, isPriority: false, isToday: false };
    const completedOccurrences = parseCompletedDates(t.completedDates);
    const links = parseLinks(t.links);
    const noteEntries = parseNoteEntries(t.noteEntries);
    // Older rows stored this placeholder; it says nothing, so it isn't shown.
    if (t.meta === 'Not started') t = { ...t, meta: null };
    if (!stats) return { ...t, recurrenceRule, completedOccurrences, links, noteEntries };
    // Under a minute there is no time to speak of: "0m" says nothing.
    const meta = [
      stats.pomos > 0 && `${stats.pomos} pomo${stats.pomos === 1 ? '' : 's'}`,
      stats.seconds >= 60 && formatDuration(stats.seconds),
    ].filter(Boolean).join(' · ') || null;
    return { ...t, meta, recurrenceRule, completedOccurrences, links, noteEntries };
  });

  const thisWeek = thisWeekTasks(withMeta, t => ({
    thisWeekAt: t.thisWeekAt,
    scheduledFor: t.scheduledFor,
    recurring: !!t.recurrenceRule,
    inPriorities: t.isPriority,
    inToday: t.isToday,
    status: t.status,
    thisWeekResolvedAt: t.thisWeekResolvedAt,
  }), at => isUpdatedToday(at, today));

  // targetWorkspaceId is explicit because under "All workspaces" there is no
  // active one to infer from — falling back silently would drop the task into
  // whichever workspace happened to be the oldest.
  // The sheet preselects Today when opened from the Today screen. Landing in
  // the backlog there reads as broken: you press + and nothing appears.
  function addTask(
    title: string,
    projectId: string | null = null,
    targetWorkspaceId?: string,
    chosen: TaskPlacement = 'backlog',
    scheduledFor: string | null = null,
  ): void {
    const trimmed = title.trim();
    if (!trimmed) return;
    const now = new Date().toISOString();
    const wsId = targetWorkspaceId ?? workspaceId;
    const id = uid();
    // Counted from the database: the limit may have filled while the sheet was open.
    const scoped = db.select().from(task)
      .where(scopeId === null ? isNull(task.deletedAt) : and(isNull(task.deletedAt), eq(task.workspaceId, scopeId)))
      .all();
    // A day that has arrived (the form stayed open past midnight) means Today.
    const due = scheduledFor !== null && scheduledFor <= today;
    const day = due ? null : scheduledFor;
    const placement = resolveTaskPlacement(due ? 'today' : chosen, {
      status: 'todo',
      prioritiesFull: countPriorities(scoped, today) >= settingsValue.maxPriorities,
      scheduledFor: day,
    });
    const insert = (sortOrder: number) => db.insert(task)
      .values({
        id,
        workspaceId: wsId,
        title: trimmed,
        ticketRef: null,
        status: 'todo',
        // Stands in for Todo when the user has hidden it.
        statusId: statusIdForSystemChange('todo', null, settingsValue.taskStatuses),
        projectId,
        isPriority: placement === 'priority',
        isToday: placement === 'today',
        thisWeekAt: placement === 'week' ? now : null,
        scheduledFor: day,
        sortOrder,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    if (placement === 'today') addToToday(wsId, id, insert);
    else {
      insert((tasks ?? []).reduce((max, t) => Math.max(max, t.sortOrder), -1) + 1);
      if (placement === 'priority') markTaskOrderDirty(wsId);
    }
    triggerSync();
  }

  // statusId is the custom status picked alongside `status` (null = the
  // default). Omitted means the app is moving the task, not the user: a custom
  // status that still fits is kept, and a hidden default gets a stand-in.
  function setTaskStatus(id: string, status: TaskStatus, statusId?: string | null, occurrence?: string): void {
    const current = db.select().from(task).where(eq(task.id, id)).get();
    if (!current || current.deletedAt) return;
    const rule = parseRecurrence(current.recurrence);
    if (occurrence && !rule) return;
    if (rule && !occurrence) return; // A template has no implicit status target.
    const nextStatusId = statusId !== undefined
      ? statusId
      : statusIdForSystemChange(status, current?.statusId, settingsValue.taskStatuses);
    if ((status === 'done' || status === 'cancelled') && rule) {
      if (!occurrence || !changeRecurring(id, status, occurrence)) return;
      if (!isResolvedStatus(current.status)) {
        beforeOccurrence.set(`${id}:${occurrence}`, {
          status: current.status,
          statusId: current.statusId,
          left: statusIdForSystemChange('todo', current.statusId, settingsValue.taskStatuses),
        });
      }
    } else {
      if (rule) {
        const { today, minutes } = recurrenceClock();
        if (!recurringToday(rule, parseCompletedDates(current.completedDates), today, minutes)
          .some(row => row.occurrence === occurrence && !row.resolved)) return;
      }
      const nowIso = new Date().toISOString();
      // Stamped when the task reaches a resolved status and cleared when it
      // leaves one, mirroring extension's HomeState.tsx. Reopening a task
      // should not leave it dated as finished.
      const resolvedNow = isResolvedStatus(status);
      if (!rule) {
        if (!resolvedNow) beforeResolved.delete(id);
        else if (!isResolvedStatus(current.status)) {
          beforeResolved.set(id, { status: current.status, statusId: current.statusId, completedAt: current.completedAt ?? nowIso });
        }
      }
      db.update(task)
        .set({
          status,
          statusId: nextStatusId,
          updatedAt: nowIso,
          completedAt: resolvedNow ? (current?.completedAt ?? nowIso) : null,
          ...thisWeekStatusChanges(current, status, nowIso, at => isUpdatedToday(at, today)),
        })
        .where(eq(task.id, id))
        .run();
    }
    // Matches extension's App.tsx (line ~707): plays regardless of whether
    // the recurring or one-off path handled it above, but only for 'done' —
    // 'cancelled' never gets a sound in the extension either.
    if (status === 'done') playSound('task-done', settingsValue.soundSettings);
    // Only when the built-in status moves: switching between two custom
    // statuses on the same base must not undo a manual order.
    if (!rule && current.status !== status) autoSortAfterStatus(id, status);
    triggerSync();
  }

  // Today reorders itself as work resolves. Each section is sorted on its own,
  // so a priority never leaves Priorities by being completed — only its place
  // within them moves. Scoped to the task's own workspace, which is what keeps
  // this correct under "All workspaces" where several are on screen at once.
  function autoSortAfterStatus(id: string, status: TaskStatus): void {
    if (!settingsValue.autoSortByStatus) return;
    const current = (tasks ?? []).find(t => t.id === id);
    if (!current || (!current.isPriority && !current.isToday)) return;
    const inSection = current.isPriority
      ? (t: typeof current) => t.isPriority
      : (t: typeof current) => t.isToday;
    const section = (tasks ?? [])
      .filter(t => t.workspaceId === current.workspaceId && !parseRecurrence(t.recurrence) && inSection(t))
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(t => t.id);
    const next = applyStatusPlacement(section, id, status);
    if (next !== section) reorderTasks(next);
  }

  function changeRecurring(id: string, action: 'done' | 'cancelled' | 'undo', occurrence: string): boolean {
    return db.transaction(tx => {
      const current = tx.select().from(task).where(eq(task.id, id)).get();
      if (!current || current.deletedAt) return false;
      const rule = parseRecurrence(current.recurrence);
      if (!rule) return false;
      const { today, minutes } = recurrenceClock();
      const change = changeOccurrence(rule, parseCompletedDates(current.completedDates), today, occurrence, action, minutes);
      if (!change) return false;
      tx.update(task).set({
        ...(action !== 'undo' && {
          status: 'todo' as const,
          statusId: statusIdForSystemChange('todo', current.statusId, settingsValue.taskStatuses),
        }),
        recurrence: JSON.stringify(change.recurrence),
        completedDates: JSON.stringify(change.completedDates),
        updatedAt: new Date().toISOString(),
      }).where(eq(task.id, id)).run();
      return true;
    });
  }

  function undoOccurrence(id: string, date: string): void {
    if (!changeRecurring(id, 'undo', date)) return;
    const key = `${id}:${date}`;
    const before = beforeOccurrence.get(key);
    beforeOccurrence.delete(key);
    const current = db.select().from(task).where(eq(task.id, id)).get();
    if (before && current && current.status === 'todo' && current.statusId === before.left) {
      db.update(task).set({ status: before.status, statusId: before.statusId, updatedAt: new Date().toISOString() })
        .where(eq(task.id, id)).run();
    }
    triggerSync();
  }

  // Back to what it was before being resolved, or to Todo when that isn't known.
  function reopenTask(id: string): void {
    const current = db.select().from(task).where(eq(task.id, id)).get();
    if (!current || !isResolvedStatus(current.status)) return;
    const before = beforeResolved.get(id);
    if (before && before.completedAt === current.completedAt) setTaskStatus(id, before.status, before.statusId);
    else setTaskStatus(id, 'todo');
  }

  /** The Priorities or Today list a task is in, in order; null elsewhere. */
  function sectionIds(id: string): string[] | null {
    const current = db.select().from(task).where(eq(task.id, id)).get();
    if (!current || current.deletedAt || (!current.isPriority && !current.isToday)) return null;
    return db.select().from(task)
      .where(and(
        eq(task.workspaceId, current.workspaceId), isNull(task.deletedAt),
        eq(current.isPriority ? task.isPriority : task.isToday, true),
      ))
      .orderBy(asc(task.sortOrder))
      .all().filter(row => !parseRecurrence(row.recurrence)).map(row => row.id);
  }

  /** Puts that one task back where `before` had it (see restorePosition). */
  function restoreInSection(id: string, before: string[]): void {
    const now = sectionIds(id);
    if (!now) return;
    const next = restorePosition(before, now, id);
    if (next !== now) reorderTasks(next);
  }

  // Resets completedDates whenever the rule changes (including clearing
  // it) — but ONLY when the rule actually changes: those dates are tied to
  // the schedule that produced them, so an edited or newly (re)created rule
  // could otherwise land a real occurrence on a date the OLD schedule
  // happened to have completed, silently suppressing it from Today. But
  // wiping unconditionally on every save (even a no-op re-save of the same
  // rule) would make a completed carry-over occurrence reappear, forcing
  // the user to resolve it again. Ignore resolution metadata and key order.
  function setRecurrence(id: string, rule: RecurrenceRule | null): void {
    const current = db.select().from(task).where(eq(task.id, id)).get();
    if (!current || current.deletedAt) return;
    const previous = parseRecurrence(current.recurrence);
    if (previous && rule && sameRecurrenceSchedule(previous, rule)) return;
    const nextRecurrence = rule ? JSON.stringify(rule) : null;
    db.update(task)
      .set({
        recurrence: nextRecurrence,
        ...(rule && { isPriority: false, isToday: false, scheduledFor: null, thisWeekAt: null }),
        completedDates: '[]',
        updatedAt: new Date().toISOString(),
      })
      .where(eq(task.id, id))
      .run();
    if (rule && (current.isToday || current.isPriority)) markTaskOrderDirty(current.workspaceId);
    triggerSync();
  }

  function updateTask(
    id: string,
    updates: {
      title?: string;
      projectId?: string | null;
      description?: string | null;
      ticketRef?: string | null;
      workspaceId?: string;
    },
  ): void {
    const current = (tasks ?? []).find(t => t.id === id);
    // Moving a task between workspaces drags two things with it that don't
    // survive the trip, so they're reset rather than left dangling:
    //   - the project, which belongs to exactly one workspace
    //   - Today/Priority membership, which is recorded per workspace in
    //     task_order; leaving the flags set would put the task in the new
    //     workspace's Today without it ever appearing in that order.
    // Both orders are marked dirty so the old workspace also learns the task
    // left its list.
    const moving = updates.workspaceId != null && current != null && updates.workspaceId !== current.workspaceId;
    const extra = moving ? { projectId: null, isToday: false, isPriority: false } : {};
    db.update(task)
      .set({ ...updates, ...extra, updatedAt: new Date().toISOString() })
      .where(eq(task.id, id))
      .run();
    if (moving && current && updates.workspaceId) {
      markTaskOrderDirty(current.workspaceId);
      markTaskOrderDirty(updates.workspaceId);
    }
    triggerSync();
  }

  // For a title or ticket still being typed when the screen goes away. Read
  // from the database: a change that arrived meanwhile (or a delete) wins.
  function saveTextEdit(id: string, field: 'title' | 'ticketRef', original: string, text: string): void {
    const current = db.select().from(task).where(eq(task.id, id)).get();
    if (!current || current.deletedAt || (current[field] ?? '') !== original) return;
    const next = text.trim();
    if (next === original.trim() || (field === 'title' && !next)) return;
    updateTask(id, field === 'title' ? { title: next } : { ticketRef: next || null });
  }

  function setLinks(id: string, links: TaskLink[]): void {
    db.update(task)
      .set({ links: JSON.stringify(links), updatedAt: new Date().toISOString() })
      .where(eq(task.id, id))
      .run();
    triggerSync();
  }

  function setNoteEntries(id: string, noteEntries: NoteEntry[]): void {
    db.update(task)
      .set({ noteEntries: JSON.stringify(noteEntries), updatedAt: new Date().toISOString() })
      .where(eq(task.id, id))
      .run();
    triggerSync();
  }

  // Retroactive time log, not a live timer session — mirrors extension's
  // handleAddTime (TaskDetailState.tsx): just hours+minutes, logged as
  // ending now. promptResolved must be true on insert: useTimer.ts's
  // mostRecentUnresolved picks the latest completed+unresolved session
  // regardless of mode, so an unresolved manual entry would otherwise
  // trigger Home's "want a break?" banner for a session that never ran.
  function addManualTime(taskId: string, durationSeconds: number): void {
    if (durationSeconds <= 0) return;
    const endedAt = new Date().toISOString();
    const startedAt = new Date(Date.now() - durationSeconds * 1000).toISOString();
    db.insert(pomodoroSession)
      .values({
        id: uid(),
        workspaceId,
        mode: 'manual',
        kind: 'focus',
        taskId,
        plannedDurationSeconds: null,
        startedAt,
        endedAt,
        status: 'completed',
        promptResolved: true,
        updatedAt: endedAt,
      })
      .run();
    triggerSync();
  }

  // Priority/Today membership mirrors extension's separate taskOrders table
  // (priorityIds/todayIds) — mutually exclusive, and deliberately NOT
  // touching updatedAt: that field also drives useTaskHistory's fallback
  // grouping date for sessionless tasks, and bumping it here (tried and
  // reverted — see PR #37 review) would silently move a resolved task into
  // today's History group and leave it stuck there even after the flag is
  // removed. Instead, adding a resolved task to Priority/Today is simply
  // blocked — matches the extension, where that action (BacklogRow's
  // onAddToPriorities/onAddToTasks) only ever exists for backlog (non-
  // resolved) tasks in the first place. task/[id].tsx disables both rows
  // when the task is resolved so this UI-unreachable in normal flow.

  // Returns false (no-op) if adding would exceed maxPriorities, or if the
  // task is resolved — caller decides how to surface that.
  // These still don't bump the task's own updatedAt (see the comment above),
  // so the write leaves nothing dirty on the task row. Membership travels as
  // its own per-workspace `task_order` record instead, which is what
  // markTaskOrderDirty stamps — that record is the only thing here that ever
  // needs pushing, and triggerSync sends it.
  function togglePriority(id: string, maxPriorities: number): boolean {
    const current = (tasks ?? []).find(t => t.id === id);
    if (!current || parseRecurrence(current.recurrence)) return false;
    if (current.isPriority) {
      db.update(task).set({ isPriority: false, ...movedTo('backlog', current) }).where(eq(task.id, id)).run();
      markTaskOrderDirty(current.workspaceId);
      triggerSync();
      return true;
    }
    if (isResolvedStatus(current.status)) return false;
    if (countPriorities(tasks ?? [], today) >= maxPriorities) return false;
    db.update(task)
      .set({ isPriority: true, isToday: false, ...movedTo('priority', current) })
      .where(eq(task.id, id))
      .run();
    markTaskOrderDirty(current.workspaceId);
    triggerSync();
    return true;
  }

  // Returns false (no-op) if the task is resolved (see togglePriority).
  function toggleToday(id: string): boolean {
    const current = (tasks ?? []).find(t => t.id === id);
    if (!current || parseRecurrence(current.recurrence)) return false;
    if (current.isToday) {
      db.update(task).set({ isToday: false, ...movedTo('backlog', current) }).where(eq(task.id, id)).run();
      markTaskOrderDirty(current.workspaceId);
      triggerSync();
      return true;
    }
    if (isResolvedStatus(current.status)) return false;
    addToToday(current.workspaceId, id, sortOrder => {
      db.update(task)
        .set({ isToday: true, isPriority: false, sortOrder, ...movedTo('today', current) })
        .where(eq(task.id, id))
        .run();
    });
    triggerSync();
    return true;
  }

  // Into This week, or out of it to the Backlog if it's already there.
  // Returns false (no-op) if the task is resolved (see togglePriority).
  function toggleThisWeek(id: string): boolean {
    const current = (tasks ?? []).find(t => t.id === id);
    if (!current || parseRecurrence(current.recurrence)) return false;
    const inWeek = thisWeek.some(t => t.id === id);
    if (!inWeek && isResolvedStatus(current.status)) return false;
    db.update(task)
      .set({
        isPriority: false,
        isToday: false,
        // A mark left behind by a client that moved the task out is dropped
        // first, so it enters This week now.
        ...movedTo(inWeek ? 'backlog' : 'week', inWeek ? current : { ...current, thisWeekAt: null }),
      })
      .where(eq(task.id, id))
      .run();
    if (current.isPriority || current.isToday) markTaskOrderDirty(current.workspaceId);
    triggerSync();
    return true;
  }

  // Schedule a task for a day, or clear it (null). A future day takes it out
  // of Today: it's planned for then, not now. Today or earlier puts it in now.
  function scheduleTask(id: string, date: string | null): void {
    const current = (tasks ?? []).find(t => t.id === id);
    if (!current || parseRecurrence(current.recurrence)) return;
    const now = new Date().toISOString();
    if (date && date <= today) {
      const intoToday = !current.isToday && !current.isPriority && !isResolvedStatus(current.status);
      db.update(task)
        .set({ scheduledFor: null, thisWeekAt: null, updatedAt: now, ...(intoToday ? { isToday: true } : {}) })
        .where(eq(task.id, id))
        .run();
      if (intoToday) markTaskOrderDirty(current.workspaceId);
      triggerSync();
      return;
    }
    const leaveToday = date !== null && (current.isToday || current.isPriority);
    db.update(task)
      .set({
        scheduledFor: date,
        updatedAt: now,
        // A day takes it out of This week; clearing the date leaves it where it is.
        ...(date !== null && { thisWeekAt: null }),
        ...(leaveToday ? { isToday: false, isPriority: false } : {}),
      })
      .where(eq(task.id, id))
      .run();
    if (leaveToday) markTaskOrderDirty(current.workspaceId);
    triggerSync();
  }

  function removeTimeEntry(taskId: string, entryId: string): void {
    const now = new Date().toISOString();
    const result = db.update(pomodoroSession)
      .set({ deletedAt: now, updatedAt: now, syncedAt: null })
      .where(and(
        eq(pomodoroSession.id, entryId), eq(pomodoroSession.taskId, taskId),
        eq(pomodoroSession.kind, 'focus'), inArray(pomodoroSession.status, ['completed', 'interrupted']),
        isNull(pomodoroSession.deletedAt), isNotNull(pomodoroSession.endedAt),
      )).run();
    if (result.changes) triggerSync();
  }

  async function cancelLiveSessionNotifications(id: string): Promise<void> {
    const live = db
      .select()
      .from(pomodoroSession)
      .where(and(eq(pomodoroSession.taskId, id), inArray(pomodoroSession.status, ['active', 'paused'])))
      .all();
    for (const s of live) {
      if (!s.notificationId) continue;
      const cancelled = await cancelScheduledNotification(s.notificationId);
      if (!cancelled) {
        console.warn('Orphaned notification from a deleted task could not be cancelled:', s.notificationId);
      }
    }
  }

  async function removeTask(id: string): Promise<void> {
    // Queries fresh (not the render-time `sessions` snapshot) right before
    // the cascade below, so a session started for this task in between the
    // Delete tap and this call landing is still caught. Closing the actual
    // race window is on the caller: this must be awaited before navigating
    // away, or the UI would let the user reach a play button for a task
    // that's about to disappear while this is still in flight.
    await cancelLiveSessionNotifications(id);
    // Soft delete (CLAUDE.md rule 4 — sync needs tombstones, never DELETE
    // FROM directly). Still a real cascade: a still-active/paused session
    // row left un-tombstoned would permanently block every future session
    // start regardless of its deletedAt — startSession's atomic guard
    // checks for ANY row in that state, tombstoned or not. Wrapped in a
    // transaction (not two separate calls) so a session started for this
    // task by another mounted timer instance between the two writes can't
    // slip through untombstoned — SQLite serializes writers, so nothing else
    // can insert into pomodoro_session for this taskId while this runs
    // (Greptile P1).
    const now = new Date().toISOString();
    db.transaction(tx => {
      tx.update(pomodoroSession).set({ deletedAt: now, updatedAt: now }).where(eq(pomodoroSession.taskId, id)).run();
      tx.update(task).set({ deletedAt: now, updatedAt: now }).where(eq(task.id, id)).run();
    });
    triggerSync();
  }

  // New display order for one list — Priorities, Today, or Backlog. sortOrder
  // is per-list (each renders from its own filtered query), so index-from-zero
  // in each is what the lists already expect; applyTaskOrder writes the same
  // shape when an order arrives from another device.
  //
  // Like togglePriority/toggleToday this deliberately leaves task.updatedAt
  // alone — order travels as the workspace's `task_order` record. Under "All
  // workspaces" one drag can span workspaces, so every one it touched is
  // stamped dirty.
  function reorderTasks(orderedIds: string[]): void {
    // Read now, not from the last render: an Undo reorders right after a write.
    const byId = new Map(db.select().from(task).where(inArray(task.id, orderedIds)).all().map(t => [t.id, t]));
    const touched = new Set<string>();
    // Each workspace's tasks get positions from 0 in the order they now
    // appear: under "All workspaces" the dragged list spans several, and a
    // position shared across them would interleave them (see `ordered`).
    const next = new Map<string, number>();
    orderedIds.forEach(id => {
      const current = byId.get(id);
      if (!current || parseRecurrence(current.recurrence)) return;
      const index = next.get(current.workspaceId) ?? 0;
      next.set(current.workspaceId, index + 1);
      if (current.sortOrder === index) return;
      db.update(task).set({ sortOrder: index }).where(eq(task.id, id)).run();
      touched.add(current.workspaceId);
    });
    if (touched.size === 0) return;
    for (const ws of touched) markTaskOrderDirty(ws);
    triggerSync();
  }

  return {
    tasks: withMeta,
    sessions: sessions ?? [],
    addTask,
    priorityCount: countPriorities(tasks ?? [], today),
    reorderTasks,
    setTaskStatus,
    updateTask,
    saveTextEdit,
    togglePriority,
    toggleToday,
    thisWeek,
    toggleThisWeek,
    scheduleTask,
    setRecurrence,
    undoOccurrence,
    reopenTask,
    sectionIds,
    restoreInSection,
    setLinks,
    setNoteEntries,
    addManualTime,
    removeTimeEntry,
    removeTask,
  };
}
