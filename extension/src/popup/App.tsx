import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { TimerMode, TicketRef, TimerStartPayload, TimerAttachPayload, SoundSettings, TimerSettings } from '@pomodoso/types';
import { DEFAULT_TIMER_SETTINGS, DEFAULT_SOUND_SETTINGS, applySavedOrder, applySavedTodayOrder, applyStatusPlacement, insertSavedTodayTask, insertTodayTask, statusIdForSystemChange, syncModeFor, taskScheduleDue } from '@pomodoso/types';
import { TaskStatusConfigContext, useLiveTaskStatusConfig, useTaskStatusConfig } from './useTaskStatusConfig';
import { useAuth } from './useAuth';
import { playSound } from '../sounds';
import { useTimerState } from './useTimerState';
import { segmentOccurrence, type TimerOccurrence } from '../timer-occurrence';
import { useLocalStorage } from './useStorage';
import { HomeState, type Tab } from './HomeState';
import { TaskDetailState } from './TaskDetailState';
import { SettingsState } from './SettingsState';
import { LinkPickerState } from './LinkPickerState';
import { SyncChoiceDialog } from './SyncChoiceDialog';
import { NotePickerState } from './NotePickerState';
import {
  db, now, localDate, migrateFromChromeStorageIfNeeded, saveSyncedSetting,
  type TaskRow, type TaskOrderRow, type ProjectRow, type WorkspaceRow, type DetectionRuleRow, type TimeLogEntry,
} from '../db';
import { forgetCalendar, syncAllConnectedWorkspaces } from '../calendarSync';
import { detectTicketFromRules } from '../ticketRules';
import { taskMatchesTicket, urlsMatch } from '../urlMatch';
import { initSync, clearSync, triggerSync, syncNow, useThisDeviceForAgentSync, type SyncStatus } from '../syncEngine';
import { clearPendingSyncChoice } from '../syncChoice';
import { importDb } from '../backup';
import { ordersWithout } from '../taskOrder';
import { recurrenceClock, changeOccurrence, pendingFirst, recurringToday, resolveTaskPlacement, placementChanges, thisWeekStatusChanges, thisWeekTasks, type TaskPlacement } from '@pomodoso/types';

// ─── Re-exported types (consumed by HomeState, TaskDetailState, etc.) ─────────
export type { TaskStatus, TaskLink, TimeLogEntry, NoteEntry, TaskRow as SelectedTask, ProjectRow as Project, WorkspaceRow as Workspace } from '../db';
export type TodayTask = TaskRow;
export type { TimerSettings, SoundSettings };

/** Writes what a move means for the task itself (see placementChanges). */
async function leaveWaiting(task: TaskRow, to: TaskPlacement) {
  const changes = placementChanges(to, task, now());
  if (Object.keys(changes).length === 0) return;
  await db.tasks.update(task.id, {
    ...('thisWeekAt' in changes ? { thisWeekAt: changes.thisWeekAt ?? undefined } : {}),
    ...('scheduledFor' in changes ? { scheduledFor: undefined } : {}),
    updatedAt: now(),
  });
}

/** Out of Priorities and Today, to the Backlog or This week, all or nothing. */
async function takeOutOfToday(taskId: string, to: 'backlog' | 'week') {
  await db.transaction('rw', [db.tasks, db.taskOrders], async () => {
    const orders = await db.taskOrders.filter(o => o.wsId !== 'all').toArray();
    for (const order of ordersWithout(orders, taskId)) await putWsOrder(order.wsId, order);
    const task = await db.tasks.get(taskId);
    // Entering This week, a mark already there is a leftover: it enters now.
    if (task) await leaveWaiting(to === 'week' ? { ...task, thisWeekAt: undefined } : task, to);
  });
}

/** What a status change writes about This week (see thisWeekStatusChanges). */
function weekStatusUpdates(task: TaskRow, status: TaskRow['status'], timezone: string): Partial<TaskRow> {
  const today = localDate(timezone);
  const changes = thisWeekStatusChanges(task, status, now(), at => recurrenceClock(new Date(at), timezone).today === today);
  return {
    ...('thisWeekAt' in changes ? { thisWeekAt: undefined } : {}),
    ...('thisWeekResolvedAt' in changes ? { thisWeekResolvedAt: changes.thisWeekResolvedAt ?? undefined } : {}),
  };
}

type WorkspaceOrder = { priorityIds: string[]; todayIds: string[]; backlogIds: string[] };
const INITIAL_WS_ORDER: WorkspaceOrder = { priorityIds: [], todayIds: [], backlogIds: [] };

// Dexie `put` replaces the whole row, so writing {wsId, priorityIds, todayIds}
// silently dropped every other column — which is how backlogIds would vanish on
// the next unrelated Today edit. Every write goes through here instead: read,
// merge, put.
async function putWsOrder(
  wsId: string,
  patch: Partial<Omit<TaskOrderRow, 'wsId'>>,
): Promise<void> {
  const cur = await db.taskOrders.get(wsId);
  await db.taskOrders.put({
    wsId,
    priorityIds: cur?.priorityIds ?? [],
    todayIds:    cur?.todayIds ?? [],
    backlogIds:  cur?.backlogIds ?? [],
    ...patch,
  });
}

// Both run inside the caller's `tasks` + `taskOrders` transaction.
async function insertIntoPriorities(wsId: string, taskId: string): Promise<void> {
  const cur = await db.taskOrders.get(wsId);
  await putWsOrder(wsId, {
    priorityIds: [...(cur?.priorityIds ?? []).filter(id => id !== taskId), taskId],
    todayIds: (cur?.todayIds ?? []).filter(id => id !== taskId),
  });
}

async function insertIntoToday(wsId: string, taskId: string): Promise<void> {
  const cur = await db.taskOrders.get(wsId);
  const ids = cur?.todayIds ?? [];
  if (ids.includes(taskId)) return;
  const all = await db.taskOrders.get('all');
  // Read the same union as mergedAllOrder, before either order includes this add.
  const union = all?.todayIds.length
    ? [...new Set((await db.taskOrders.toArray()).filter(o => o.wsId !== 'all').flatMap(o => o.todayIds))]
    : ids;
  const rows = await db.tasks.bulkGet(union);
  const statuses = new Map<string, string>();
  for (const row of rows) if (row && !row.deletedAt) statuses.set(row.id, row.status);
  const statusOf = (id: string) => statuses.get(id);
  if (all?.todayIds.length) {
    const todayIds = insertSavedTodayTask(union, all.todayIds, taskId, statusOf);
    if (todayIds !== all.todayIds) await db.taskOrders.update('all', { todayIds });
  }
  await putWsOrder(wsId, {
    todayIds: insertTodayTask(ids, taskId, statusOf),
    // Mobile applies backlog positions last; don't let one override Today.
    backlogIds: cur?.backlogIds?.filter(id => id !== taskId) ?? [],
  });
}

const DEFAULT_WORKSPACE: WorkspaceRow = { id: 'default', name: 'Personal', color: '#4A6FA5', updatedAt: now() };
const INITIAL_RULES: DetectionRuleRow[] = [
  { id: 'r-linear', name: 'Linear', urlPattern: 'linear\\.app\\/[^/]+\\/issue\\/', active: true, kind: 'preset', presetId: 'linear', updatedAt: now() },
  { id: 'r-github', name: 'GitHub', urlPattern: 'github\\.com\\/[^/]+\\/[^/]+\\/(pull|issues)\\/', active: true, kind: 'preset', presetId: 'github', updatedAt: now() },
  { id: 'r-arxiv', name: 'arXiv', urlPattern: 'arxiv\\.org\\/abs\\/', active: true, kind: 'preset', presetId: 'arxiv', updatedAt: now() },
];

export function App() {
  return (
    <TaskStatusConfigContext.Provider value={useLiveTaskStatusConfig()}>
      <AppContent />
    </TaskStatusConfigContext.Provider>
  );
}

function AppContent() {
  const auth = useAuth();
  const { timerState, timerOccurrence, forgetOccurrence, detectedTicket, selectedText, clearSelection, loading: timerLoading, start, attachTask, detachTask, pausePomo, resumePomo, completePomo, startBreak, snooze, stop, clearPendingSegment, extendBreak, startNextPomo } = useTimerState();

  // ── Migration: chrome.storage.local → IndexedDB (runs once) ──────────────
  const [migrated, setMigrated] = useState(false);
  useEffect(() => {
    migrateFromChromeStorageIfNeeded().finally(() => setMigrated(true));
  }, []);

  // ── Dexie reactive queries ─────────────────────────────────────────────────
  const allTasksArr    = useLiveQuery(() => db.tasks.filter(t => !t.deletedAt).toArray(), [migrated]);
  const taskOrdersArr  = useLiveQuery(() => db.taskOrders.toArray(), [migrated]);
  const projectsArr    = useLiveQuery(() => db.projects.filter(p => !p.deletedAt).toArray(), [migrated]);
  const workspacesArr  = useLiveQuery(() => db.workspaces.filter(w => !w.deletedAt).toArray(), [migrated]);

  // ── Seed default workspace if none exist ──────────────────────────────────
  useEffect(() => {
    if (!migrated || workspacesArr === undefined) return;
    if (workspacesArr.length === 0) {
      // A live query can predate a cloud replacement (or another popup's seed).
      void db.transaction('rw', db.workspaces, async () => {
        if (await db.workspaces.filter(w => !w.deletedAt).first()) return;
        await db.workspaces.put({ ...DEFAULT_WORKSPACE, updatedAt: now() });
      });
    }
  }, [migrated, workspacesArr]);

  // ── Migrate 'default' workspace to a proper UUID (sync requires valid UUIDs) ──
  // Runs once when DB loads. Replaces the sentinel 'default' id with a real UUID
  // across all tables, then updates the persisted activeWsId.
  useEffect(() => {
    if (!migrated || workspacesArr === undefined) return;
    const defaultWs = workspacesArr.find(w => w.id === 'default');
    // Target: the 'default' workspace gets a fresh UUID; if there's no 'default'
    // workspace but stray 'default'-scoped rows exist (e.g. an older template
    // seed that orphaned its tasks/order), re-home them to the first real
    // workspace so they sync instead of getting stuck under a dead id.
    const firstReal = workspacesArr.find(w => !w.deletedAt && w.id !== 'default');
    if (!defaultWs && !firstReal) return;
    void (async () => {
      const targetId = defaultWs ? crypto.randomUUID() : firstReal!.id;
      // Nothing to do if there's no 'default' ws and no stray 'default' rows.
      if (!defaultWs) {
        const orphans = await db.tasks.where('workspaceId').equals('default').count();
        const orphanOrder = await db.taskOrders.get('default');
        if (orphans === 0 && !orphanOrder) return;
      }
      const migratedDefault = await db.transaction('rw', [db.workspaces, db.tasks, db.habits, db.meetings, db.taskOrders], async () => {
        // Never recreate a sentinel discarded by a concurrent cloud replacement.
        const current = await db.workspaces.get(defaultWs ? 'default' : targetId);
        if (!current || current.deletedAt) return false;
        if (defaultWs) await db.workspaces.put({ ...current, id: targetId, syncedAt: undefined });
        await db.tasks.filter(t => t.workspaceId === 'default').modify({ workspaceId: targetId, syncedAt: undefined });
        await db.habits.filter(h => h.workspaceId === 'default').modify({ workspaceId: targetId, syncedAt: undefined });
        await db.meetings.filter(m => m.workspaceId === 'default').modify({ workspaceId: targetId });
        const order = await db.taskOrders.get('default');
        if (order) {
          const existing = await db.taskOrders.get(targetId);
          await putWsOrder(targetId, {
            priorityIds: [...new Set([...(existing?.priorityIds ?? []), ...order.priorityIds])],
            todayIds:    [...new Set([...(existing?.todayIds ?? []), ...order.todayIds])],
            backlogIds:  [...new Set([...(existing?.backlogIds ?? []), ...(order.backlogIds ?? [])])],
          });
          await db.taskOrders.delete('default');
        }
        if (defaultWs) await db.workspaces.delete('default');
        return Boolean(defaultWs);
      });
      if (migratedDefault) setActiveWsId(targetId);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [migrated, workspacesArr]);
  const rulesArr       = useLiveQuery(() => db.detectionRules.filter(r => !r.deletedAt).toArray(), [migrated]);
  const timerSettingsRow    = useLiveQuery(() => db.settings.get('timer_settings'), [migrated]);
  const soundSettingsRow    = useLiveQuery(() => db.settings.get('sound_settings'), [migrated]);
  const timezoneRow         = useLiveQuery(() => db.settings.get('timezone'), [migrated]);
  const maxPrioritiesRow    = useLiveQuery(() => db.settings.get('max_priorities'), [migrated]);
  const autoSortRow         = useLiveQuery(() => db.settings.get('auto_sort_by_status'), [migrated]);
  const weekStartRow        = useLiveQuery(() => db.settings.get('week_start'), [migrated]);
  const workDaysRow         = useLiveQuery(() => db.settings.get('work_days'), [migrated]);

  // ── Derive plain objects from query results ────────────────────────────────
  const allTasks: Record<string, TaskRow> = {};
  for (const t of allTasksArr ?? []) allTasks[t.id] = t;
  // Observe the live row: a pull can remove the rule without opening detail.
  const trackedTask = timerState.taskId ? allTasks[timerState.taskId] : undefined;
  useEffect(() => {
    if (timerOccurrence && trackedTask && !trackedTask.recurrence) void forgetOccurrence(trackedTask.id);
  }, [timerOccurrence, trackedTask, forgetOccurrence]);

  const wsOrdersMap: Record<string, WorkspaceOrder> = {};
  for (const o of taskOrdersArr ?? []) {
    wsOrdersMap[o.wsId] = { priorityIds: o.priorityIds, todayIds: o.todayIds, backlogIds: o.backlogIds ?? [] };
  }

  const projects    = projectsArr   ?? [DEFAULT_WORKSPACE as unknown as ProjectRow];
  const workspaces  = workspacesArr ?? [DEFAULT_WORKSPACE];
  const rules       = rulesArr      ?? INITIAL_RULES;
  const timerSettings: TimerSettings  = (timerSettingsRow?.value as TimerSettings  | undefined) ?? { ...DEFAULT_TIMER_SETTINGS };
  const soundSettings: SoundSettings = (soundSettingsRow?.value as SoundSettings | undefined) ?? { ...DEFAULT_SOUND_SETTINGS };
  const timezone: string = (timezoneRow?.value as string | undefined) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const maxPriorities: number = (maxPrioritiesRow?.value as number | undefined) ?? 3;
  // On by default: reordering Today as work resolves is the behaviour people
  // expect, so the setting exists to switch it off rather than on.
  const autoSortByStatus: boolean = (autoSortRow?.value as boolean | undefined) ?? true;
  // 0=Mon…6=Sun convention (matches habit days). Defaults: week starts Monday, work days Mon–Fri.
  const weekStart: number   = (weekStartRow?.value as number | undefined) ?? 0;
  const workDays: number[]  = (workDaysRow?.value as number[] | undefined) ?? [0, 1, 2, 3, 4];
  const taskStatusConfig = useTaskStatusConfig();

  // ── Local (device-only) state ──────────────────────────────────────────────
  const [activeWsId, setActiveWsId]             = useLocalStorage<string>('pom_active_ws', 'default');
  const [lastSeenDate, setLastSeenDate, lastSeenDateLoading] = useLocalStorage<string>('pom_last_seen_date', '');
  const [onboarded, setOnboarded, onboardedLoading] = useLocalStorage<boolean>('pom_onboarded', false);

  // ── Loading state ──────────────────────────────────────────────────────────
  const dbLoading = !migrated || allTasksArr === undefined || taskOrdersArr === undefined ||
    projectsArr === undefined || workspacesArr === undefined || rulesArr === undefined;
  const loading = timerLoading || dbLoading || lastSeenDateLoading || onboardedLoading || auth.loading;

  // ── Active workspace vanished (merged into a duplicate / deleted remotely) ──
  useEffect(() => {
    if (dbLoading || workspacesArr === undefined) return;
    if (activeWsId === 'all') return; // a real selection, not a stale id
    if (workspacesArr.some(w => w.id === activeWsId)) return;
    // 'default' is the pre-migration sentinel. Once the default->UUID migration
    // has run it names a workspace that no longer exists, and since every list
    // filters on it, Today and the Backlog both render empty — which is exactly
    // what a new user saw right after picking "Use template": their habits
    // appeared (those are user-global) and all five sample tasks did not.
    //
    // This branch used to be exempted here, so nothing ever corrected it. Fall
    // back to "All workspaces" rather than guessing at a workspace: it shows the
    // data wherever the migration moved it, and with one workspace it reads the
    // same as picking that workspace.
    if (activeWsId === 'default') { setActiveWsId('all'); return; }
    const first = workspacesArr[0];
    if (first) setActiveWsId(first.id);
  }, [dbLoading, activeWsId, workspacesArr, setActiveWsId]);

  // ── First-launch onboarding ────────────────────────────────────────────────
  // Signed-in users (and anyone who already has local data, e.g. an imported
  // backup) skip the welcome choice entirely — their data arrives via sync, so
  // seeding would duplicate samples. Signed-out first-timers pick template vs
  // empty in the WelcomeScreen below.
  useEffect(() => {
    if (onboarded || dbLoading || onboardedLoading || auth.loading) return;
    if (auth.session) { setOnboarded(true); return; }
    void (async () => {
      if ((await db.tasks.count()) > 0) setOnboarded(true);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onboarded, dbLoading, onboardedLoading, auth.loading, auth.session]);

  // Seed the sample tasks/habits + preset detection rules when the user picks
  // "Use template" on first launch.
  const seedTemplate = useCallback(async () => {
    // Use the real workspace, not the 'default' sentinel — by the time the
    // welcome screen shows, the default workspace has already been migrated to a
    // UUID (and 'default' deleted), so seeding under 'default' would orphan the
    // tasks/order and they'd never sync. Fall back to the first real workspace.
    const realWs = workspacesArr?.find(w => !w.deletedAt && w.id !== 'default');
    const wsId = (activeWsId !== 'all' && activeWsId !== 'default') ? activeWsId : (realWs?.id ?? 'default');
    const t1 = crypto.randomUUID(), t2 = crypto.randomUUID();
    const t3 = crypto.randomUUID(), t4 = crypto.randomUUID(), t5 = crypto.randomUUID();
    const h1 = crypto.randomUUID(), h2 = crypto.randomUUID(), h3 = crypto.randomUUID();
    const ts = now();
    await db.transaction('rw', [db.tasks, db.taskOrders, db.habits, db.detectionRules], async () => {
      await db.tasks.bulkPut([
        {
          id: t1, title: 'Set up your workspace', status: 'todo', workspaceId: wsId, ticketId: null, projectId: null, updatedAt: ts,
          description: '- Open **Settings → Workspaces** (gear icon in the header)\n- Rename "Personal" to your main context (e.g. Work, Study…)\n- Add extra workspaces if you juggle multiple contexts\n- Switch between them from the header — each has its own tasks, habits, and calendar',
        },
        {
          id: t2, title: 'Try your first pomodoro', status: 'todo', workspaceId: wsId, ticketId: null, projectId: null, updatedAt: ts,
          description: '- Click ▶ next to any task in the Today tab\n- Choose **Pomodoro** (25 min focus) or **Log time** (stopwatch)\n- When the session ends you\'ll be prompted to take a break\n- Your time is logged automatically on the task — check it in the task detail',
        },
        {
          id: t3, title: 'Connect Google Calendar', status: 'todo', workspaceId: wsId, ticketId: null, projectId: null, updatedAt: ts,
          description: '- Open **Settings → Calendar**\n- Click **Connect Google Calendar** and sign in\n- Select which calendars to sync\n- Today\'s meetings will appear in the **Schedule** tab and in the Today view\n- Click ▶ on a meeting to log time against it',
        },
        {
          id: t4, title: 'Customize your habits', status: 'todo', workspaceId: wsId, ticketId: null, projectId: null, updatedAt: ts,
          description: '- Go to the **Habits** tab\n- Edit the sample habits (Drink Water, Read, Exercise) or delete them\n- Add your own with **+ Add** — choose between counter (e.g. glasses of water) or checkbox habits\n- Set which days each habit should appear so it only shows when relevant',
        },
        {
          id: t5, title: 'Add tasks from your backlog', status: 'todo', workspaceId: wsId, ticketId: null, projectId: null, updatedAt: ts,
          description: '- Go to **Tasks → Backlog**\n- Create tasks with the **+ Add task** button or the **+** in the header\n- Press **★** to pin a task as a priority for today (max 3)\n- Press **+ Today** to add it to your regular task list\n- Open any page on Linear, GitHub, Jira or arXiv — Pomodoso will detect the ticket automatically',
        },
      ]);
      await putWsOrder(wsId, { priorityIds: [t1, t2], todayIds: [t3, t4, t5] });
      // Habits are user-global → no workspace.
      await db.habits.bulkPut([
        { id: h1, name: 'Drink Water', kind: 'counter', icon: 'water',   goal: 8,  unit: 'glasses', unitAmount: 1, streakLabel: 'New habit', days: [], workspaceId: null, createdAt: ts, updatedAt: ts },
        { id: h2, name: 'Read',        kind: 'counter', icon: 'book',    goal: 20, unit: 'min',     unitAmount: 1, streakLabel: 'New habit', days: [], workspaceId: null, createdAt: ts, updatedAt: ts },
        { id: h3, name: 'Exercise',    kind: 'boolean', icon: 'fitness',                                           streakLabel: 'New habit', days: [], workspaceId: null, createdAt: ts, updatedAt: ts },
      ]);
      await db.detectionRules.bulkPut(INITIAL_RULES.map(r => ({ ...r, updatedAt: ts })));
    });
    setOnboarded(true);
  }, [setOnboarded, activeWsId, workspacesArr]);

  // ── Calendar sync on popup open ───────────────────────────────────────────
  useEffect(() => {
    if (!migrated) return;
    void syncAllConnectedWorkspaces(timezone);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [migrated]);

  // Recurrence is a projection, never membership in a synced order.
  const [, setMinute] = useState(0);
  useEffect(() => {
    const refresh = () => setMinute(Math.floor(Date.now() / 60000));
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      refresh();
      timer = setTimeout(tick, 60000 - Date.now() % 60000);
    }
    tick();
    document.addEventListener('visibilitychange', refresh);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  const { today: localToday, minutes: localMinutes } = recurrenceClock(new Date(), timezone);

  // ── Move scheduled tasks into Today when their day arrives ────────────────
  // On or after the day (see taskScheduleDue), so a day the popup wasn't
  // opened doesn't lose the task. The date is cleared once it's in, so taking
  // the task back out of Today afterwards sticks.
  //
  // Keyed on whether any task is due rather than only on popup open: a task
  // scheduled on another device can arrive with the initial sync, after the
  // open has passed.
  const hasDueScheduled = (allTasksArr ?? []).some(t =>
    !t.recurrence && taskScheduleDue(t.scheduledFor, t.status, localToday));
  useEffect(() => {
    if (!migrated || !hasDueScheduled) return;
    void (async () => {
      const today = localDate(timezone);
      const due = await db.tasks
        .filter(t => !t.deletedAt && !t.recurrence && taskScheduleDue(t.scheduledFor, t.status, today))
        .toArray();
      for (const task of due) {
        const wsId = task.workspaceId ?? 'default';
        // One transaction per task: the order append and clearing the date
        // land together or not at all.
        await db.transaction('rw', [db.tasks, db.taskOrders], async () => {
          const fresh = await db.tasks.get(task.id);
          if (!fresh?.scheduledFor || fresh.recurrence) return; // handled meanwhile
          const order = await db.taskOrders.get(wsId);
          const inToday = (order?.priorityIds ?? []).includes(task.id) || (order?.todayIds ?? []).includes(task.id);
          // A due task often arrives with a pull, and the hook that stamps order
          // changes stands down while one is applying.
          if (!inToday) await putWsOrder(wsId, { todayIds: [...(order?.todayIds ?? []), task.id], updatedAt: now() });
          await db.tasks.update(task.id, { scheduledFor: undefined, thisWeekAt: undefined, updatedAt: now() });
        });
      }
      if (due.length > 0) triggerSync();
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [migrated, hasDueScheduled]);

  // ── Transient UI state ─────────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<Tab>('today');
  const [selectedTask, setSelectedTask] = useState<(TaskRow & { detailOccurrence?: string }) | null>(null);
  const [draftTask, setDraftTask] = useState<TaskRow | null>(null);
  const [draftProjects, setDraftProjects] = useState<ProjectRow[]>([]);
  const [draftPlacement, setDraftPlacement] = useState<TaskPlacement>('backlog');
  const discardDraft = () => { setDraftTask(null); setDraftProjects([]); };
  const [showSettings, setShowSettings] = useState(false);
  const [settingsInitialPage, setSettingsInitialPage] = useState<'main' | 'calendar' | 'account'>('main');
  const [linkingTicket, setLinkingTicket] = useState<TicketRef | null>(null);
  const [addingNoteText, setAddingNoteText] = useState<string | null>(null);

  // ── Sync ──────────────────────────────────────────────────────────────────────
  // Sync is user-global: every workspace and its data syncs, regardless of which
  // workspace is active in the UI (including the "All" view).
  const API_URL = import.meta.env.VITE_API_URL as string | undefined;
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('disconnected');

  const syncMode = syncModeFor(auth.entitlements.features);
  const canSync = Boolean(auth.session && syncMode !== 'off' && API_URL);
  // Paid users (any plan with sync) don't see the Ko-fi tip jar.
  const isPro = auth.entitlements.features.sync;

  useEffect(() => {
    // The first-sign-in question (SyncChoiceDialog) only means something while
    // syncing. Signing out, or entitlements arriving without sync (e.g. cached
    // Pro replaced by a fresh Free), closes it: left open, its answer would
    // have no sync to run.
    if (!auth.session) { setSyncStatus('disconnected'); clearSync(); clearPendingSyncChoice(); return; }
    if (!canSync) { setSyncStatus('connected'); clearPendingSyncChoice(); return; }
    if (typeof navigator !== 'undefined' && !navigator.onLine) { setSyncStatus('offline'); }

    initSync(auth.session.access_token, API_URL!, auth.session.user.id, syncMode, setSyncStatus);
    syncNow();

    return () => clearSync();
  }, [auth.session?.access_token, canSync, syncMode]);

  // Live offline/online transitions while the popup is open
  useEffect(() => {
    const onOffline = () => setSyncStatus(s => (s === 'disconnected' ? s : 'offline'));
    const onOnline = () => { if (canSync) syncNow(); };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [canSync]);

  // ── After a fresh calendar connect: open Settings > Calendar so the user can select calendars
  useEffect(() => {
    if (!migrated) return;
    chrome.storage.local.get('calendar_just_connected').then(result => {
      const wsId = result['calendar_just_connected'] as string | undefined;
      if (!wsId) return;
      chrome.storage.local.remove('calendar_just_connected');
      setActiveWsId(wsId);
      setSettingsInitialPage('calendar');
      setShowSettings(true);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [migrated]);

  // ── Day rollover: clean up Today for the new day ──────────────────────────
  useEffect(() => {
    if (dbLoading || lastSeenDateLoading) return;
    const today = localDate(timezone);
    if (lastSeenDate === today) return;
    setLastSeenDate(today);
    if (!lastSeenDate) return; // first run — just record today, don't purge
    void (async () => {
      const wsIds = (await db.taskOrders.toArray()).map(o => o.wsId);
      for (const wsId of wsIds) {
        // Read, check and write in one transaction: the scheduled-task step
        // appends to these same lists on popup open, and a cleanup that read
        // the order before it and wrote after would drop that addition.
        await db.transaction('rw', [db.tasks, db.taskOrders], async () => {
        const order = await db.taskOrders.get(wsId);
        if (!order) return;
        const shouldRemove = async (id: string) => {
          const t = await db.tasks.get(id);
          if (!t) return true;
          if (t.recurrence) return true;
          return t.status === 'done' || t.status === 'cancelled';
        };
        const newPriorityIds = (await Promise.all(order.priorityIds.map(async id => ({ id, remove: await shouldRemove(id) })))).filter(x => !x.remove).map(x => x.id);
        const newTodayIds    = (await Promise.all(order.todayIds.map(async id => ({ id, remove: await shouldRemove(id) })))).filter(x => !x.remove).map(x => x.id);
        if (newPriorityIds.length !== order.priorityIds.length || newTodayIds.length !== order.todayIds.length) {
          await putWsOrder(order.wsId, { priorityIds: newPriorityIds, todayIds: newTodayIds, updatedAt: now() });
        }
        });
      }
    })();
  }, [dbLoading, lastSeenDateLoading, localToday]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Pending segment handler ────────────────────────────────────────────────
  // Use a stable key instead of the object reference as the dep — the 1-second poller
  // returns a new object each tick, so depending on the object would log the same
  // segment twice (once from the message response, once from the next poll hit before
  // clearPendingSegment round-trips back to storage).
  const pendingSegmentKey = timerState.pendingSegment
    ? `${timerState.pendingSegment.taskId}:${timerState.pendingSegment.startedAt}`
    : null;
  useEffect(() => {
    if (!pendingSegmentKey) return;
    const seg = timerState.pendingSegment!;
    void logTimeSegment(seg.taskId, seg.durationSeconds, seg.startedAt);
    void clearPendingSegment();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSegmentKey]);

  // ── Workspace key ──────────────────────────────────────────────────────────
  const wsKey = activeWsId;

  // ── Derived list data (for rendering) ────────────────────────────────────
  const wsOrders = wsOrdersMap;

  const mergedAllOrder = (): WorkspaceOrder => {
    // Always derive IDs from individual workspace orders — never stale.
    const fromWorkspaces = (pick: (o: WorkspaceOrder) => string[]) => [...new Set(
      Object.entries(wsOrders).filter(([k]) => k !== 'all').flatMap(([, o]) => pick(o)),
    )];
    const priorityIds = fromWorkspaces(o => o.priorityIds);
    const todayIds    = fromWorkspaces(o => o.todayIds);
    const backlogIds  = fromWorkspaces(o => o.backlogIds);
    // Apply any user-defined ordering from the 'all' key (drag-drop in 'all' mode).
    const saved = wsOrders['all'];
    if (!saved) return { priorityIds, todayIds, backlogIds };
    return {
      priorityIds: applySavedOrder(priorityIds, saved.priorityIds),
      todayIds:    applySavedTodayOrder(todayIds, saved.todayIds, id => allTasks[id]?.status),
      backlogIds:  applySavedOrder(backlogIds, saved.backlogIds),
    };
  };

  const activeWsOrder: WorkspaceOrder = activeWsId === 'all'
    ? mergedAllOrder()
    : (wsOrders[activeWsId] ?? INITIAL_WS_ORDER);

  const priorityIds = activeWsOrder.priorityIds.filter(id => !allTasks[id]?.recurrence);
  const todayIds = activeWsOrder.todayIds.filter(id => !allTasks[id]?.recurrence);
  const backlogIds  = activeWsOrder.backlogIds;

  // The priorities cap is GLOBAL (max across all workspaces, not per-workspace).
  // Count the union of priority ids over every real workspace order regardless
  // of which view is active. Only count ids that map to an existing, still-open
  // task: deleted/orphaned ids and completed (done/cancelled) tasks shouldn't
  // occupy a slot, otherwise the cap fills up and blocks adding new priorities
  // even though the user sees fewer than the max.
  const totalPriorities = new Set(
    Object.entries(wsOrders)
      .filter(([k]) => k !== 'all')
      .flatMap(([, o]) => o.priorityIds)
      .filter(id => {
        const t = allTasks[id];
        return !!t && !t.recurrence && t.status !== 'done' && t.status !== 'cancelled';
      }),
  ).size;
  const prioritiesFull = totalPriorities >= maxPriorities;

  const todayPriorities = priorityIds.map(id => allTasks[id]).filter((t): t is TaskRow => !!t);
  const todayTasks      = todayIds.map(id => allTasks[id]).filter((t): t is TaskRow => !!t);

  const inWs = (t: TaskRow) =>
    activeWsId === 'all' || t.workspaceId === activeWsId || t.workspaceId == null;

  const recurringTemplates = Object.values(allTasks).filter(t =>
    !!t.recurrence && !t.deletedAt && inWs(t),
  );

  const occurrences = recurringTemplates.flatMap(task =>
    recurringToday(task.recurrence!, task.completedDates ?? [], localToday, localMinutes,
      timerState.taskId === task.id ? timerOccurrence : undefined).map(row => ({ ...row, task })),
  ).sort(pendingFirst);
  const occurrenceIds = occurrences.map(row => row.task.id);

  const thisWeek = thisWeekTasks(Object.values(allTasks).filter(t => t.thisWeekAt && !t.deletedAt && inWs(t)), t => ({
    thisWeekAt: t.thisWeekAt,
    scheduledFor: t.scheduledFor,
    recurring: !!t.recurrence,
    inPriorities: priorityIds.includes(t.id),
    inToday: todayIds.includes(t.id),
    status: t.status,
    thisWeekResolvedAt: t.thisWeekResolvedAt,
  }), at => recurrenceClock(new Date(at), timezone).today === localToday);
  const thisWeekIds = new Set(thisWeek.map(t => t.id));

  const backlogUnordered = Object.values(allTasks).filter(t => {
    if (t.status === 'done' || t.status === 'cancelled') return false;
    if (priorityIds.includes(t.id) || todayIds.includes(t.id) || thisWeekIds.has(t.id)) return false;
    if (t.recurrence) return false; // templates live in Recurring section, not backlog
    return inWs(t);
  });
  // Manual order first; anything the saved order doesn't know about (created on
  // another device, or before backlog ordering existed) keeps the natural order
  // behind it rather than jumping to the front.
  const backlogById = new Map(backlogUnordered.map(t => [t.id, t]));
  const backlog = applySavedOrder(backlogUnordered.map(t => t.id), backlogIds)
    .map(id => backlogById.get(id))
    .filter((t): t is TaskRow => !!t);

  const [tabUrl, setTabUrl] = useState('');
  const [tabTitle, setTabTitle] = useState('');
  useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (tab?.url) setTabUrl(tab.url);
      if (tab?.title) setTabTitle(tab.title);
    });
  }, []);

  // Rule-driven detection: custom rules (and presets without a native content
  // script, e.g. Jira/Notion) match the tab URL generically. Native provider
  // detections (Linear, GitHub…) take precedence — they extract richer data.
  const ruleTicket = !detectedTicket && tabUrl
    ? detectTicketFromRules(rules, tabUrl, tabTitle)
    : null;
  const activeTicket = detectedTicket ?? ruleTicket;

  // Whether the current page is already covered by an existing detection rule
  // (any active rule, including native presets like Linear/GitHub). When true we
  // don't offer to add a rule for it.
  const urlMatchesRule = useMemo(
    () => /^https?:/i.test(tabUrl) && rules.some(r => {
      if (!r.active || r.deletedAt) return false;
      try { return new RegExp(r.urlPattern, 'i').test(tabUrl); } catch { return false; }
    }),
    [tabUrl, rules],
  );

  const detectedExistingTasks = activeTicket
    ? Object.values(allTasks).filter(t => {
        if (t.deletedAt) return false;
        return taskMatchesTicket(t, activeTicket);
      })
    : [];

  const detectedIds = new Set(detectedExistingTasks.map(t => t.id));
  const linkedTasks = tabUrl
    ? Object.values(allTasks).filter(t => {
        if (t.deletedAt) return false;
        if (detectedIds.has(t.id) || occurrenceIds.includes(t.id)) return false;
        if (priorityIds.includes(t.id) || todayIds.includes(t.id) || thisWeekIds.has(t.id)) return false;
        return t.links?.some(l => urlsMatch(l.url, tabUrl)) ?? false;
      })
    : [];

  // Today's tasks that belong to the tab the user is on: the detected ticket,
  // or a task whose links point at this page. Every match is highlighted;
  // several tasks can share a link.
  const onPageTaskIds = useMemo(() => {
    const ids = new Set<string>();
    if (!tabUrl && !activeTicket) return ids;
    for (const id of [...priorityIds, ...todayIds, ...thisWeekIds, ...occurrenceIds]) {
      const t = allTasks[id];
      if (!t || t.deletedAt) continue;
      const ticketMatch = activeTicket && taskMatchesTicket(t, activeTicket);
      const linkMatch = tabUrl && t.links?.some(l => urlsMatch(l.url, tabUrl));
      if (ticketMatch || linkMatch) ids.add(id);
    }
    return ids;
  }, [tabUrl, activeTicket, priorityIds, todayIds, thisWeekIds, occurrenceIds, allTasks]);

  const isInToday = (id: string) => priorityIds.includes(id) || todayIds.includes(id);

  // ── Task mutations ─────────────────────────────────────────────────────────

  // In 'all' mode a task's order lives in its own workspace. Re-read the task
  // from the DB so we pick up a workspaceId that was just auto-assigned (the
  // selectedTask prop can still be the stale null-workspace object a task is
  // created with in 'all' view). Never fall back to the orphaned 'default'
  // order — use the first real workspace, matching TaskDetailState's auto-assign.
  const orderWsFor = useCallback((task: TaskRow, existing?: TaskRow): string => {
    if (wsKey !== 'all') return wsKey;
    const realWs = workspacesArr?.find(w => !w.deletedAt && w.id !== 'default');
    return existing?.workspaceId ?? task.workspaceId ?? realWs?.id ?? 'default';
  }, [wsKey, workspacesArr]);

  const addToPriorities = useCallback(async (task: TaskRow) => {
    if (task.recurrence || prioritiesFull || priorityIds.includes(task.id)) return;
    await db.transaction('rw', [db.tasks, db.taskOrders], async () => {
      const existing = await db.tasks.get(task.id);
      if (existing?.recurrence) return;
      if (!existing) await db.tasks.put({ ...task, updatedAt: now() });
      else await leaveWaiting(existing, 'priority');
      await insertIntoPriorities(orderWsFor(task, existing), task.id);
    });
    triggerSync();
  }, [prioritiesFull, priorityIds, orderWsFor]);

  const addToTasks = useCallback(async (task: TaskRow) => {
    if (task.recurrence || isInToday(task.id)) return;
    await db.transaction('rw', [db.tasks, db.taskOrders], async () => {
      const existing = await db.tasks.get(task.id);
      if (existing?.recurrence) return;
      if (!existing) await db.tasks.put({ ...task, updatedAt: now() });
      else await leaveWaiting(existing, 'today');
      await insertIntoToday(orderWsFor(task, existing), task.id);
    });
    triggerSync();
  }, [isInToday, orderWsFor]);

  const removeFromToday = useCallback(async (taskId: string) => {
    // To the Backlog, from This week too.
    await takeOutOfToday(taskId, 'backlog');
    triggerSync();
  }, []);

  const addToThisWeek = useCallback(async (task: TaskRow) => {
    if (task.recurrence || task.status === 'done' || task.status === 'cancelled') return;
    await takeOutOfToday(task.id, 'week');
    triggerSync();
  }, []);

  // Schedule a task for a day, or clear it (null). A future day takes the task
  // out of Today: it's planned for then, not now. Today or earlier puts it in
  // right away, since waiting for the next popup open would only confuse.
  const scheduleTask = useCallback(async (task: TaskRow, date: string | null) => {
    if (task.recurrence) return;
    const today = localDate(timezone);
    if (date && date <= today) {
      await db.tasks.update(task.id, { scheduledFor: undefined, updatedAt: now() });
      setSelectedTask(prev => prev?.id === task.id ? { ...prev, scheduledFor: undefined } : prev);
      if (!isInToday(task.id)) await addToTasks(task);
      triggerSync();
      return;
    }
    // A day takes it out of This week; clearing the date leaves it where it is.
    const week = date ? { thisWeekAt: undefined } : {};
    await db.tasks.update(task.id, { scheduledFor: date ?? undefined, ...week, updatedAt: now() });
    setSelectedTask(prev => prev?.id === task.id ? { ...prev, scheduledFor: date ?? undefined, ...week } : prev);
    if (date && isInToday(task.id)) await removeFromToday(task.id);
    triggerSync();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timezone, removeFromToday, addToTasks, priorityIds, todayIds]);

  const reorderToday = useCallback(async (newPriorityIds: string[], newTodayIds: string[]) => {
    if (wsKey !== 'all') {
      await putWsOrder(wsKey, { priorityIds: newPriorityIds, todayIds: newTodayIds });
      triggerSync();
      return;
    }
    // In 'all' mode the 'all' key only controls display order within each section.
    // Section membership (priority vs tasks) lives in individual workspace orders,
    // so cross-section drags must update those directly.
    const allOrders = await db.taskOrders.filter(o => o.wsId !== 'all').toArray();
    const currentPrioritySet = new Set(allOrders.flatMap(o => o.priorityIds));
    const currentTaskSet = new Set(allOrders.flatMap(o => o.todayIds));
    const movedToPriority = newPriorityIds.filter(id => currentTaskSet.has(id));
    const movedToTasks = newTodayIds.filter(id => currentPrioritySet.has(id));
    if (movedToPriority.length > 0 || movedToTasks.length > 0) {
      for (const order of allOrders) {
        let pIds = [...order.priorityIds];
        let tIds = [...order.todayIds];
        let changed = false;
        for (const id of movedToPriority) {
          if (tIds.includes(id)) { tIds = tIds.filter(i => i !== id); if (!pIds.includes(id)) pIds = [...pIds, id]; changed = true; }
        }
        for (const id of movedToTasks) {
          if (pIds.includes(id)) { pIds = pIds.filter(i => i !== id); if (!tIds.includes(id)) tIds = [...tIds, id]; changed = true; }
        }
        if (changed) await putWsOrder(order.wsId, { priorityIds: pIds, todayIds: tIds });
      }
    }
    await putWsOrder('all', { priorityIds: newPriorityIds, todayIds: newTodayIds });
    triggerSync();
  }, [wsKey]);

  // Backlog membership isn't stored — the Backlog is "every open task not in
  // Today" — so unlike reorderToday there's nothing to move between sections.
  // Both the per-workspace and the 'all' case are a plain order write; in 'all'
  // it lands on the 'all' key, which mergedAllOrder layers over the union.
  const reorderBacklog = useCallback(async (newBacklogIds: string[]) => {
    await putWsOrder(wsKey, { backlogIds: newBacklogIds });
    triggerSync();
  }, [wsKey]);

  const changeRecurring = useCallback(async (id: string, action: 'done' | 'cancelled' | 'undo', occurrence: string) => {
    const patch = await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(id);
      if (!task?.recurrence || task.deletedAt) return;
      const { today, minutes } = recurrenceClock(new Date(), timezone);
      const tracked = timerState.taskId === id ? timerOccurrence : undefined;
      const change = changeOccurrence(task.recurrence, task.completedDates ?? [], today, occurrence, action, minutes, tracked);
      if (!change) return;
      const reset = action === 'undo' ? {} : {
        status: 'todo' as const, statusId: statusIdForSystemChange('todo', task.statusId, taskStatusConfig),
      };
      const updates = { ...change, ...reset, updatedAt: now() };
      await db.tasks.update(id, updates);
      return updates;
    });
    if (!patch) return;
    setSelectedTask(prev => prev?.id === id ? { ...prev, ...patch } : prev);
    triggerSync();
  }, [timezone, taskStatusConfig, timerState.taskId, timerOccurrence]);

  const updateTask = useCallback(async (id: string, updates: Partial<TaskRow>, occurrence?: string) => {
    if (updates.status && occurrence && !allTasks[id]?.recurrence) return;
    if (updates.status && allTasks[id]?.recurrence) {
      if (!occurrence) return; // A template has no implicit completion target.
      if (updates.status === 'done' || updates.status === 'cancelled') {
        await changeRecurring(id, updates.status, occurrence);
        return;
      }
    }
    // A status change that doesn't name a custom status came from the app (the
    // timer, a quick check), not from a picker: keep a custom status that still
    // fits, or stand in for a hidden default.
    if (updates.status !== undefined && !('statusId' in updates)) {
      updates = { ...updates, statusId: statusIdForSystemChange(updates.status, allTasks[id]?.statusId, taskStatusConfig) };
    }
    if (updates.recurrence) updates = { ...updates, scheduledFor: undefined, thisWeekAt: undefined };
    if (updates.status !== undefined) {
      const current = await db.tasks.get(id);
      if (current) updates = { ...updates, ...weekStatusUpdates(current, updates.status, timezone) };
    }
    await db.tasks.update(id, { ...updates, updatedAt: now() });
    triggerSync();
    const removedRule = 'recurrence' in updates && !updates.recurrence;
    setSelectedTask(prev => {
      if (prev?.id !== id) return prev;
      const next = { ...prev, ...updates };
      if (removedRule) delete next.detailOccurrence;
      return next;
    });

    // Today reorders itself as work resolves: finished and cancelled sink,
    // in-progress rises. Each section is sorted on its own, so a priority never
    // leaves Priorities by being completed — only its place within them moves.
    // Applied to whichever workspace's order actually holds the task, so it
    // works the same from the Today list, the task detail, or "all".
    // Only when the built-in status moves: switching between two custom
    // statuses on the same base (In review → QA) must not undo a manual order.
    if (!allTasks[id]?.recurrence && updates.status !== undefined && updates.status !== allTasks[id]?.status && autoSortByStatus) {
      const status = updates.status;
      await db.transaction('rw', [db.taskOrders], async () => {
        for (const order of await db.taskOrders.toArray()) {
          const priorityIds = applyStatusPlacement(order.priorityIds, id, status);
          const todayIds    = applyStatusPlacement(order.todayIds, id, status);
          // applyStatusPlacement returns the same reference when nothing moved.
          if (priorityIds === order.priorityIds && todayIds === order.todayIds) continue;
          await putWsOrder(order.wsId, { priorityIds, todayIds });
        }
      });
      triggerSync();
    }

    if (updates.workspaceId !== undefined || updates.recurrence) {
      const recurring = updates.recurrence ?? allTasks[id]?.recurrence;
      const newWsId = updates.workspaceId ?? 'default';
      await db.transaction('rw', [db.taskOrders], async () => {
        // Scan every order — remove the task from any workspace that isn't the new one
        const allOrders = await db.taskOrders.toArray();
        let wasInPriorities = false;
        let wasInToday = false;
        for (const order of allOrders) {
          if (!recurring && order.wsId === newWsId) continue;
          const inP = order.priorityIds.includes(id);
          const inT = order.todayIds.includes(id);
          if (!inP && !inT && !(recurring && order.backlogIds?.includes(id))) continue;
          wasInPriorities = wasInPriorities || inP;
          wasInToday = wasInToday || inT;
          await putWsOrder(order.wsId, {
            priorityIds: order.priorityIds.filter(i => i !== id),
            todayIds:    order.todayIds.filter(i => i !== id),
            backlogIds:  (order.backlogIds ?? []).filter(i => i !== id),
          });
        }
        if (recurring || (!wasInPriorities && !wasInToday)) return;
        const newOrder = await db.taskOrders.get(newWsId);
        await putWsOrder(newWsId, {
          ...(wasInPriorities ? { priorityIds: [...(newOrder?.priorityIds ?? []), id] } : {}),
          ...(wasInToday ? { todayIds: [...(newOrder?.todayIds ?? []), id] } : {}),
        });
      });
    }
  }, [allTasks, autoSortByStatus, taskStatusConfig, changeRecurring, timezone]);

  const deleteTask = useCallback(async (id: string) => {
    await db.transaction('rw', [db.tasks, db.taskOrders], async () => {
      await db.tasks.update(id, { deletedAt: now(), updatedAt: now() });
      const orders = await db.taskOrders.toArray();
      for (const order of orders) {
        const inBacklog = (order.backlogIds ?? []).includes(id);
        if (order.priorityIds.includes(id) || order.todayIds.includes(id) || inBacklog) {
          await putWsOrder(order.wsId, {
            priorityIds: order.priorityIds.filter(i => i !== id),
            todayIds:    order.todayIds.filter(i => i !== id),
            backlogIds:  (order.backlogIds ?? []).filter(i => i !== id),
          });
        }
      }
    });
    triggerSync();
  }, []);

  // ── Time logging ───────────────────────────────────────────────────────────

  const addManualTime = useCallback(async (taskId: string, entry: TimeLogEntry) => {
    await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(taskId);
      if (!task || task.deletedAt) return;
      await db.tasks.update(taskId, { timeLogs: [...(task.timeLogs ?? []), entry], updatedAt: now() });
    });
    triggerSync();
  }, []);

  const deleteTimeEntry = useCallback(async (taskId: string, entryId: string) => {
    const changed = await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(taskId);
      if (!task || task.deletedAt || !task.timeLogs?.some(log => log.id === entryId)) return false;
      const deletes = task.deletedTimeLogs ?? [];
      await db.tasks.update(taskId, {
        timeLogs: task.timeLogs.filter(log => log.id !== entryId),
        deletedTimeLogs: deletes.some(log => log.id === entryId) ? deletes : [...deletes, { id: entryId, deletedAt: now() }],
      });
      return true;
    });
    if (changed) triggerSync();
  }, []);
  const logTimeSegment = useCallback(async (taskId: string, durationSeconds: number, startedAt: string) => {
    if (durationSeconds <= 0) return;
    await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(taskId);
      if (!task) return;
      const newEntry = { id: crypto.randomUUID(), startedAt, durationSeconds, mode: timerState.mode };
      await db.tasks.update(taskId, { timeLogs: [...(task.timeLogs ?? []), newEntry], updatedAt: now() });
    });
    triggerSync();
  }, [timerState.mode]);

  // ── Session actions ────────────────────────────────────────────────────────

  // Row, global Pomodoro and stopwatch controls share the same target. If a
  // newer segment replaced the one on screen, never infer a date from now.
  const finishTrackedTask = useCallback(async (id: string) => {
    const stored = await chrome.storage.local.get(['timerState', 'timerOccurrence']);
    const current = stored['timerState'] as typeof timerState | undefined;
    if (!current || current.taskId !== id || current.sessionId !== timerState.sessionId
      || current.taskSegmentStartedAt !== timerState.taskSegmentStartedAt) return;
    const task = await db.tasks.get(id);
    if (!task || task.deletedAt) return;
    // The local binding can outlive a synced rule. Only a still-recurring
    // task needs an exact occurrence; a removed rule is an ordinary Done.
    if (task.recurrence) {
      const binding = stored['timerOccurrence'] as TimerOccurrence | undefined;
      if (timerOccurrence && segmentOccurrence(current, binding) === timerOccurrence) {
        await changeRecurring(id, 'done', timerOccurrence);
      }
      return;
    }
    const statusId = statusIdForSystemChange('done', task.statusId, taskStatusConfig);
    const updates = { status: 'done' as const, statusId, ...weekStatusUpdates(task, 'done', timezone) };
    await db.tasks.update(id, { ...updates, updatedAt: now() });
    setSelectedTask(prev => prev?.id === id ? { ...prev, ...updates } : prev);
  }, [timerState, timerOccurrence, changeRecurring, taskStatusConfig, timezone]);

  const handleDoneTask = useCallback(async () => {
    const { taskId, taskSegmentStartedAt } = timerState;
    if (!taskId) { await detachTask(); return; }
    const elapsed = taskSegmentStartedAt ? Math.floor((Date.now() - taskSegmentStartedAt) / 1000) : 0;
    // Log the elapsed time first
    if (elapsed > 0 && taskSegmentStartedAt) {
      await db.transaction('rw', db.tasks, async () => {
        const task = await db.tasks.get(taskId);
        if (!task) return;
        const entry = { id: crypto.randomUUID(), startedAt: new Date(taskSegmentStartedAt).toISOString(), durationSeconds: elapsed, mode: timerState.mode };
        await db.tasks.update(taskId, { timeLogs: [...(task.timeLogs ?? []), entry], updatedAt: now() });
      });
    }
    await finishTrackedTask(taskId);
    playSound('task-done', soundSettings);
    await detachTask();
    await clearPendingSegment();
    triggerSync();
  }, [timerState, detachTask, clearPendingSegment, soundSettings, finishTrackedTask]);

  const handleDetachTask = useCallback(async () => {
    await detachTask();
  }, [detachTask]);

  const handleFinishStopwatch = useCallback(async (closeTask: boolean) => {
    const { taskId, taskSegmentStartedAt } = timerState;
    if (taskId) {
      const elapsed = taskSegmentStartedAt ? Math.floor((Date.now() - taskSegmentStartedAt) / 1000) : 0;
      await db.transaction('rw', db.tasks, async () => {
        const task = await db.tasks.get(taskId);
        if (!task) return;
        const timeLogs = elapsed > 0 && taskSegmentStartedAt
          ? [...(task.timeLogs ?? []), { id: crypto.randomUUID(), startedAt: new Date(taskSegmentStartedAt).toISOString(), durationSeconds: elapsed, mode: timerState.mode }]
          : task.timeLogs;
        await db.tasks.update(taskId, { timeLogs, updatedAt: now() });
      });
      if (closeTask) await finishTrackedTask(taskId);
    }
    // The worker updates the live-timer beacon inside the timer queue.
    await stop();
    triggerSync();
  }, [timerState, stop, finishTrackedTask]);

  const handleStartTimer = useCallback(async (payload: TimerStartPayload, occurrence?: string) => {
    if (timerState.status === 'active' && timerState.mode === 'pomodoro' && payload.mode === 'pomodoro') {
      // A start payload's taskId is nullable and this branch forwards it to an
      // attach payload, whose taskId is not — starting a task-less pomodoro
      // while one was already running used to attach a null task (and then
      // updateTask(null)). Attaching only means something with a task; without
      // one, keep the existing "already running, don't restart" behaviour and
      // do nothing. The non-attach path below already guards taskId the same way.
      if (payload.taskId && payload.taskTitle) {
        await handleAttachTask({ taskId: payload.taskId, taskTitle: payload.taskTitle, ticketId: payload.ticketId, ticketExternalId: payload.ticketExternalId }, occurrence);
      }
      return;
    }
    await start(payload, occurrence);
    if (payload.mode === 'pomodoro') playSound('focus-start', soundSettings);
    if (payload.taskId) await updateTask(payload.taskId, { status: 'in_progress' }, occurrence);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timerState, start, soundSettings, updateTask, timerSettings]);

  const handleAttachTask = useCallback(async (payload: TimerAttachPayload, occurrence?: string) => {
    await attachTask(payload, occurrence);
    await updateTask(payload.taskId, { status: 'in_progress' }, occurrence);
  }, [attachTask, updateTask]);

  const handleCancelTimer = useCallback(async () => {
    await stop();
  }, [stop]);

  // ── Project mutations ──────────────────────────────────────────────────────
  const addProject = useCallback(async (project: Omit<ProjectRow, keyof import('../db').SyncMeta>) => {
    await db.projects.put({ ...project, updatedAt: now() } as ProjectRow);
    triggerSync();
  }, []);

  const updateProject = useCallback(async (id: string, updates: Partial<ProjectRow>) => {
    await db.projects.update(id, { ...updates, updatedAt: now() });
    triggerSync();
  }, []);

  const deleteProject = useCallback(async (id: string) => {
    await db.projects.update(id, { deletedAt: now(), updatedAt: now() });
    triggerSync();
  }, []);

  // ── Workspace mutations ────────────────────────────────────────────────────
  const addWorkspace = useCallback(async (name: string, color: string): Promise<WorkspaceRow> => {
    const ws: WorkspaceRow = { id: crypto.randomUUID(), name, color, updatedAt: now() };
    await db.workspaces.put(ws);
    triggerSync();
    return ws;
  }, []);

  const deleteWorkspace = useCallback(async (id: string) => {
    await db.transaction('rw', [db.workspaces, db.tasks, db.taskOrders, db.settings], async () => {
      await db.workspaces.update(id, { deletedAt: now(), updatedAt: now() });
      // Or a later workspace of the same name would inherit the Google account.
      await forgetCalendar(id);
      await db.taskOrders.delete(id);
      // Unassign tasks from this workspace
      const affected = await db.tasks.where('workspaceId').equals(id).toArray();
      for (const t of affected) {
        await db.tasks.update(t.id, { workspaceId: null, updatedAt: now() });
      }
    });
    if (activeWsId === id) setActiveWsId('default');
    triggerSync();
  }, [activeWsId, setActiveWsId]);

  const updateWorkspace = useCallback(async (id: string, name: string, color: string) => {
    await db.workspaces.update(id, { name, color, updatedAt: now() });
    triggerSync();
  }, []);

  // ── Rule mutations ─────────────────────────────────────────────────────────
  const addRule = useCallback(async (rule: DetectionRuleRow) => {
    await db.detectionRules.put({ ...rule, updatedAt: now() });
  }, []);

  const toggleRule = useCallback(async (id: string) => {
    const rule = await db.detectionRules.get(id);
    if (!rule) return;
    await db.detectionRules.update(id, { active: !rule.active, updatedAt: now() });
  }, []);

  const deleteRule = useCallback(async (id: string) => {
    await db.detectionRules.update(id, { deletedAt: now(), updatedAt: now() });
  }, []);

  const updateRule = useCallback(async (id: string, name: string, urlPattern: string) => {
    await db.detectionRules.update(id, { name, urlPattern, updatedAt: now() });
  }, []);

  // ── Settings mutations ─────────────────────────────────────────────────────
  const updateTimerSettings = useCallback(async (updates: Partial<TimerSettings>) => {
    await db.transaction('rw', db.settings, async () => {
      const current = (await db.settings.get('timer_settings'))?.value as TimerSettings ?? { ...DEFAULT_TIMER_SETTINGS };
      await saveSyncedSetting('timer_settings', { ...current, ...updates });
    });
    triggerSync();
  }, []);

  const updateSoundSettings = useCallback(async (updates: Partial<SoundSettings>) => {
    await db.transaction('rw', db.settings, async () => {
      const current = (await db.settings.get('sound_settings'))?.value as SoundSettings ?? { ...DEFAULT_SOUND_SETTINGS };
      await saveSyncedSetting('sound_settings', { ...current, ...updates });
    });
    triggerSync();
  }, []);

  const updateTimezone = useCallback(async (tz: string) => {
    await saveSyncedSetting('timezone', tz);
    triggerSync();
  }, []);

  const updateMaxPriorities = useCallback(async (n: number) => {
    await saveSyncedSetting('max_priorities', n);
    triggerSync();
  }, []);

  const updateAutoSortByStatus = useCallback(async (on: boolean) => {
    await saveSyncedSetting('auto_sort_by_status', on);
    triggerSync();
  }, []);

  const updateWeekStart = useCallback(async (day: number) => {
    await saveSyncedSetting('week_start', day);
    triggerSync();
  }, []);

  const updateWorkDays = useCallback(async (days: number[]) => {
    await saveSyncedSetting('work_days', days);
    triggerSync();
  }, []);

  // ── Ticket / selection actions ─────────────────────────────────────────────
  const linkTicketToTask = useCallback(async (ticket: TicketRef, task: TaskRow) => {
    const existing = allTasks[task.id];
    if (!existing) return;
    const link = { url: ticket.external_url, label: ticket.external_id || ticket.title };
    const newLinks = [...(existing.links ?? []).filter(l => l.url !== link.url), link];
    await updateTask(task.id, { links: newLinks });
    setLinkingTicket(null);
    setSelectedTask({ ...existing, links: newLinks });
  }, [allTasks, updateTask]);

  const addToBacklog = useCallback(async (ticket: TicketRef) => {
    // Rule-detected tickets may have no id — dedupe by link URL instead
    const existing = Object.values(allTasks).find(t => !t.deletedAt && (
      (ticket.external_id && t.ticketId === ticket.external_id) ||
      t.links?.some(l => l.url === ticket.external_url)
    ));
    if (existing) { setSelectedTask(existing); return; }
    const newTask: TaskRow = {
      id: crypto.randomUUID(),
      title: ticket.title,
      ticketId: ticket.external_id || null,
      projectId: null,
      workspaceId: activeWsId === 'all' ? null : activeWsId,
      status: 'todo',
      // Stands in for Todo when the user has hidden it.
      statusId: statusIdForSystemChange('todo', null, taskStatusConfig),
      links: [{ url: ticket.external_url, label: ticket.external_id || ticket.title }],
      updatedAt: now(),
    };
    await db.tasks.put(newTask);
    triggerSync();
    setSelectedTask(newTask);
  }, [allTasks, activeWsId, taskStatusConfig]);

  const createFollowup = useCallback(async (parentId: string) => {
    const parent = allTasks[parentId];
    const newTask: TaskRow = {
      id: crypto.randomUUID(),
      title: '',
      ticketId: parent?.ticketId ?? null,
      projectId: parent?.projectId ?? null,
      workspaceId: parent?.workspaceId ?? null,
      status: 'todo',
      // Stands in for Todo when the user has hidden it.
      statusId: statusIdForSystemChange('todo', null, taskStatusConfig),
      parentId,
      updatedAt: now(),
    };
    await db.tasks.put(newTask);
    triggerSync();
    setSelectedTask(newTask);
  }, [allTasks, taskStatusConfig]);

  const beginCreate = useCallback((placement: TaskPlacement) => {
    setDraftProjects([]);
    setDraftPlacement(placement);
    setDraftTask({
      id: crypto.randomUUID(),
      title: '',
      ticketId: null,
      projectId: null,
      workspaceId: activeWsId === 'all' ? null : activeWsId,
      status: 'todo',
      statusId: statusIdForSystemChange('todo', null, taskStatusConfig),
      updatedAt: now(),
    });
  }, [activeWsId, taskStatusConfig]);

  const saveDraft = useCallback(async (patch: Partial<TaskRow>) => {
    if (!draftTask) return;
    const title = (patch.title ?? '').trim();
    const workspaceId = patch.workspaceId ?? draftTask.workspaceId ?? (activeWsId === 'all' ? null : activeWsId);
    if (!title || !workspaceId) return;
    const ts = now();
    // A project replaced or unselected in the draft must not become an orphan.
    const project = draftProjects.find(p => p.id === patch.projectId);
    const task = { ...draftTask, ...patch, title, workspaceId, updatedAt: ts };
    const placement = resolveTaskPlacement(draftPlacement, {
      status: task.status, prioritiesFull, scheduledFor: task.scheduledFor, recurring: !!task.recurrence,
    });
    await db.transaction('rw', [db.projects, db.tasks, db.taskOrders], async () => {
      if (project) await db.projects.add({ ...project, workspaceId, updatedAt: ts });
      const resolved = task.status === 'done' || task.status === 'cancelled';
      await db.tasks.put(placement === 'week'
        ? { ...task, thisWeekAt: ts, ...(resolved ? { thisWeekResolvedAt: ts } : {}) }
        : task);
      // The order of the workspace picked in the draft, not the one on screen.
      if (placement === 'priority') await insertIntoPriorities(workspaceId, task.id);
      else if (placement === 'today') await insertIntoToday(workspaceId, task.id);
    });
    triggerSync();
    discardDraft();
  }, [draftTask, draftProjects, draftPlacement, prioritiesFull, activeWsId]);

  const TITLE_MAX = 128;

  const createFromText = useCallback(async (text: string) => {
    const truncated = text.length > TITLE_MAX;
    const newTask: TaskRow = {
      id: crypto.randomUUID(),
      title: truncated ? text.slice(0, TITLE_MAX) + '…' : text,
      ticketId: null,
      projectId: null,
      workspaceId: activeWsId === 'all' ? null : activeWsId,
      status: 'todo',
      // Stands in for Todo when the user has hidden it.
      statusId: statusIdForSystemChange('todo', null, taskStatusConfig),
      updatedAt: now(),
      ...(truncated ? { description: text } : {}),
    };
    await db.tasks.put(newTask);
    triggerSync();
    setSelectedTask(newTask);
    clearSelection();
  }, [activeWsId, clearSelection, taskStatusConfig]);

  const addTextToNotes = useCallback(async (task: TaskRow, text: string) => {
    const existing = allTasks[task.id];
    if (!existing) return;
    const ts = new Date().toLocaleString('sv-SE', { timeZone: timezone, hour12: false }).slice(0, 16);
    const entry = `[${ts}] ${text}`;
    const newDescription = existing.description ? `${existing.description}\n\n${entry}` : entry;
    await updateTask(task.id, { description: newDescription });
    setAddingNoteText(null);
    setSelectedTask({ ...existing, description: newDescription });
    clearSelection();
  }, [allTasks, updateTask, clearSelection]);

  if (loading) {
    return (
      <PopupShell center isPro={isPro}>
        <span style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>Loading…</span>
      </PopupShell>
    );
  }

  // Signed-out first-timers choose template vs empty. Signed-in users skip this
  // (the effect above marks them onboarded — their data arrives via sync).
  if (!onboarded && !auth.session) {
    return (
      <PopupShell center isPro={isPro}>
        <WelcomeScreen
          onUseTemplate={() => void seedTemplate()}
          onStartEmpty={() => setOnboarded(true)}
          onSignIn={() => { setSettingsInitialPage('account'); setShowSettings(true); setOnboarded(true); }}
        />
      </PopupShell>
    );
  }

  if (addingNoteText) {
    return (
      <PopupShell isPro={isPro}>
        <NotePickerState
          text={addingNoteText}
          allTasks={allTasks}
          onAdd={(task) => void addTextToNotes(task, addingNoteText)}
          onBack={() => setAddingNoteText(null)}
        />
      </PopupShell>
    );
  }

  if (linkingTicket) {
    return (
      <PopupShell isPro={isPro}>
        <LinkPickerState
          ticket={linkingTicket}
          allTasks={allTasks}
          todayPriorities={todayPriorities}
          todayTasks={[...occurrences.filter(o => !o.resolved).map(o => o.task), ...todayTasks]}
          thisWeek={thisWeek}
          backlog={backlog}
          onLink={(task) => void linkTicketToTask(linkingTicket, task)}
          onBack={() => setLinkingTicket(null)}
        />
      </PopupShell>
    );
  }

  if (showSettings) {
    return (
      <PopupShell isPro={isPro}>
        <SettingsState
          rules={rules}
          timerSettings={timerSettings}
          workspaces={workspaces}
          soundSettings={soundSettings}
          timezone={timezone}
          maxPriorities={maxPriorities}
          autoSortByStatus={autoSortByStatus}
          activeWsId={activeWsId}
          initialPage={settingsInitialPage}
          onBack={() => { setShowSettings(false); setSettingsInitialPage('main'); }}
          onAddRule={(rule) => void addRule(rule as DetectionRuleRow)}
          onToggleRule={(id) => void toggleRule(id)}
          onDeleteRule={(id) => void deleteRule(id)}
          onUpdateRule={(id, name, urlPattern) => void updateRule(id, name, urlPattern)}
          onUpdateTimerSettings={(updates) => void updateTimerSettings(updates)}
          onAddWorkspace={(name, color) => { void addWorkspace(name, color); }}
          onUpdateWorkspace={(id, name, color) => void updateWorkspace(id, name, color)}
          onDeleteWorkspace={(id) => void deleteWorkspace(id)}
          projects={projects}
          onAddProject={(p) => void addProject(p)}
          onUpdateProject={(id, updates) => void updateProject(id, updates)}
          onDeleteProject={(id) => void deleteProject(id)}
          onUpdateSoundSettings={(updates) => void updateSoundSettings(updates)}
          onUpdateTimezone={(tz) => void updateTimezone(tz)}
          onUpdateMaxPriorities={(n) => void updateMaxPriorities(n)}
          onUpdateAutoSortByStatus={(on) => void updateAutoSortByStatus(on)}
          weekStart={weekStart}
          workDays={workDays}
          onUpdateWeekStart={(d) => void updateWeekStart(d)}
          onUpdateWorkDays={(d) => void updateWorkDays(d)}
          entitlements={auth.entitlements}
          auth={auth}
          onSyncNow={canSync ? syncNow : undefined}
        />
      </PopupShell>
    );
  }

  if (draftTask) {
    return (
      <PopupShell isPro={isPro}>
        <TaskDetailState
          key={draftTask.id}
          creating
          pendingOccurrence={undefined}
          task={draftTask}
          projects={[...projects, ...draftProjects]}
          workspaces={workspaces}
          activeWsId={activeWsId}
          timezone={timezone}
          onBack={discardDraft}
          onDelete={discardDraft}
          onUpdateTask={(updates) => setDraftTask(prev => prev ? {
            ...prev, ...updates,
            ...(updates.recurrence ? { scheduledFor: undefined } : {}),
          } : prev)}
          onSave={(updates) => void saveDraft(updates)}
          onAddTime={async () => {}}
          onDeleteTime={async () => {}}
          onSchedule={(date) => {
            setDraftTask(prev => prev ? { ...prev, scheduledFor: date ?? undefined } : prev);
            if (date) setDraftPlacement('backlog');
          }}
          placement={draftPlacement}
          onPlacementChange={(placement) => {
            setDraftPlacement(placement);
            // Brought in by hand: the date is done, same as addToTasks.
            if (placement !== 'backlog') setDraftTask(prev => prev ? { ...prev, scheduledFor: undefined } : prev);
          }}
          prioritiesFull={prioritiesFull}
          maxPriorities={maxPriorities}
          onAddProject={(p) => setDraftProjects(prev => [...prev, { ...p, updatedAt: now() }])}
          onUpdateProject={(id, updates) => setDraftProjects(prev => prev.map(p => p.id === id ? { ...p, ...updates, updatedAt: now() } : p))}
          onDeleteProject={(id) => setDraftProjects(prev => prev.filter(p => p.id !== id))}
          editableProjectIds={draftProjects.map(p => p.id)}
          onStart={async () => {}}
        />
      </PopupShell>
    );
  }

  if (selectedTask) {
    const liveTask = allTasks[selectedTask.id];
    const detailOccurrence = liveTask?.recurrence ? selectedTask.detailOccurrence : undefined;
    return (
      <PopupShell isPro={isPro}>
        <TaskDetailState
          key={selectedTask.id}
          pendingOccurrence={occurrences.some(row => row.task.id === selectedTask.id && row.occurrence === detailOccurrence && !row.resolved)
            ? detailOccurrence : undefined}
          task={liveTask ? { ...selectedTask, timeLogs: liveTask.timeLogs, ticketId: liveTask.ticketId, recurrence: liveTask.recurrence, completedDates: liveTask.completedDates } : selectedTask}
          projects={projects}
          workspaces={workspaces}
          activeWsId={activeWsId}
          timezone={timezone}
          isInToday={isInToday(selectedTask.id)}
          isInPriorities={priorityIds.includes(selectedTask.id)}
          isInThisWeek={thisWeekIds.has(selectedTask.id)}
          prioritiesFull={prioritiesFull}
          onBack={() => setSelectedTask(null)}
          onDelete={() => { void deleteTask(selectedTask.id); setSelectedTask(null); }}
          onMoveToBacklog={() => { void removeFromToday(selectedTask.id); setSelectedTask(null); }}
          onAddToPriorities={() => { void addToPriorities(selectedTask); setSelectedTask(null); }}
          onAddToTasks={() => { void addToTasks(selectedTask); setSelectedTask(null); }}
          onAddToThisWeek={() => { void addToThisWeek(selectedTask); setSelectedTask(null); }}
          onUpdateTask={(updates) => void updateTask(selectedTask.id, updates, detailOccurrence)}
          onAddTime={(entry) => addManualTime(selectedTask.id, entry)}
          onDeleteTime={(id) => deleteTimeEntry(selectedTask.id, id)}
          onSchedule={(date) => void scheduleTask(selectedTask, date)}
          onAddProject={(p) => void addProject(p)}
          onUpdateProject={(id, updates) => void updateProject(id, updates)}
          onDeleteProject={(id) => void deleteProject(id)}
          onStart={async (payload) => { setSelectedTask(null); await handleStartTimer(payload, detailOccurrence); }}
          onSelectTask={setSelectedTask}
          onCreateFollowup={(parentId) => void createFollowup(parentId)}
        />
      </PopupShell>
    );
  }

  return (
    <PopupShell isPro={isPro}>
      <HomeState
        timerState={timerState}
        timerOccurrence={timerOccurrence}
        timerSettings={timerSettings}
        detectedTicket={activeTicket}
        detectedExistingTasks={detectedExistingTasks}
        onPageTaskIds={onPageTaskIds}
        linkedTasks={linkedTasks}
        onSelectLinkedTask={setSelectedTask}
        todayPriorities={todayPriorities}
        todayTasks={todayTasks}
        thisWeek={thisWeek}
        backlog={backlog}
        recurringTemplates={recurringTemplates}
        occurrences={occurrences}
        onOccurrence={(id, date, action) => void changeRecurring(id, action, date)}
        projects={projects}
        prioritiesFull={prioritiesFull}
        workspaces={workspaces}
        activeWsId={activeWsId}
        timezone={timezone}
        maxPriorities={maxPriorities}
        weekStart={weekStart}
        workDays={workDays}
        onSetActiveWs={setActiveWsId}
        onAddToPriorities={(task) => void addToPriorities(task)}
        onAddToTasks={(task) => void addToTasks(task)}
        onAddToThisWeek={(task) => void addToThisWeek(task)}
        onRemoveFromToday={(id) => void removeFromToday(id)}
        onSelectTask={(task, occurrence) => setSelectedTask(occurrence ? { ...task, detailOccurrence: occurrence } : task)}
        onStartTimer={handleStartTimer}
        onAttachTask={handleAttachTask}
        onDoneTask={handleDoneTask}
        onDetachTask={handleDetachTask}
        onFinishStopwatch={(closeTask) => handleFinishStopwatch(closeTask)}
        onPausePomo={pausePomo}
        onResumePomo={resumePomo}
        onCompletePomo={completePomo}
        onStartBreak={startBreak}
        onSnooze={snooze}
        onExtendBreak={extendBreak}
        onStartNextPomo={startNextPomo}
        onCancelTimer={handleCancelTimer}
        onUpdateTaskStatus={(taskId, status, statusId, occurrence) => void updateTask(taskId, statusId === undefined ? { status } : { status, statusId }, occurrence)}
        onAddToBacklog={(ticket) => void addToBacklog(ticket)}
        onLinkToTask={(ticket) => setLinkingTicket(ticket)}
        onOpenSettings={() => setShowSettings(true)}
        onOpenCalendarSettings={() => { setSettingsInitialPage('calendar'); setShowSettings(true); }}
        currentUrl={tabUrl}
        currentTitle={tabTitle}
        urlMatchesRule={urlMatchesRule}
        onAddDetectionRule={(name, urlPattern) => void addRule({ id: crypto.randomUUID(), name, urlPattern, active: true, kind: 'custom', updatedAt: now() })}
        onOpenAccount={() => { setSettingsInitialPage('account'); setShowSettings(true); }}
        onSignOut={() => void auth.signOut()}
        onSyncNow={canSync ? syncNow : undefined}
        isSignedIn={Boolean(auth.session)}
        syncStatus={syncStatus}
        onUseThisDevice={syncMode === 'agent' ? () => {
          if (!window.confirm('Sync with this browser instead? The previous device will keep its local data, but its future changes won’t sync.')) return;
          void useThisDeviceForAgentSync().catch((err: unknown) => window.alert(
            err instanceof Error && err.message === 'device_switch_limit'
              ? 'You can switch the agent sync device once every 24 hours.'
              : 'Unable to switch the agent sync device. Your local data hasn’t changed.',
          ));
        } : undefined}
        selectedText={selectedText}
        onCreateFromText={(text) => void createFromText(text)}
        onAddTextToNotes={(text) => setAddingNoteText(text)}
        onBeginCreate={beginCreate}
        onCreateFollowup={(parentId) => void createFollowup(parentId)}
        onReorderToday={(p, t) => void reorderToday(p, t)}
        onReorderBacklog={(ids) => void reorderBacklog(ids)}
        activeTab={activeTab}
        onSetActiveTab={setActiveTab}
      />
    </PopupShell>
  );
}

function WelcomeScreen({ onUseTemplate, onStartEmpty, onSignIn }: { onUseTemplate: () => void; onStartEmpty: () => void; onSignIn: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const logoUrl = typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL('icons/icon-128.png')
    : '';

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportError(null);
    const reader = new FileReader();
    reader.onload = (ev) => {
      void (async () => {
        try {
          await importDb(ev.target?.result as string);
          window.location.reload();
        } catch (err) {
          setImportError(err instanceof Error ? err.message : 'Import failed');
          setImporting(false);
          // Clear the input so re-selecting the same file fires onChange again.
          if (fileRef.current) fileRef.current.value = '';
        }
      })();
    };
    reader.readAsText(file);
  };

  return (
    <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 20, maxWidth: 320 }}>
      <div style={{ textAlign: 'center' }}>
        {logoUrl
          ? <img src={logoUrl} alt="Pomodoso" width={40} height={40} style={{ marginBottom: 8 }} />
          : <div style={{ fontSize: 28, marginBottom: 8 }}>⏱️</div>}
        <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--color-text)', marginBottom: 6 }}>Welcome to Pomodoso!</div>
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
          Start with a few sample tasks &amp; habits, or a clean slate.
        </div>
      </div>

      <div style={{ width: '100%', display: 'flex', gap: 10 }}>
        {/* Habits */}
        <div style={{ flex: 1, background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '10px 12px' }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: 8 }}>Habits</div>
          {[['💧', 'Drink Water'], ['📖', 'Read'], ['🏃', 'Exercise']].map(([icon, name]) => (
            <div key={name} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--color-text)', marginBottom: 5 }}>
              <span>{icon}</span><span>{name}</span>
            </div>
          ))}
        </div>

        {/* Tasks */}
        <div style={{ flex: 1, background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '10px 12px' }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: 8 }}>Today</div>
          {[['★', 'Set up workspace'], ['★', 'First pomodoro'], ['·', 'Add Calendar'], ['·', 'Edit habits'], ['·', 'Explore backlog']].map(([bullet, name], i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: bullet === '★' ? 'var(--color-accent)' : 'var(--color-text-muted)', marginBottom: 5 }}>
              <span style={{ fontSize: 10, flexShrink: 0 }}>{bullet}</span><span style={{ color: 'var(--color-text)' }}>{name}</span>
            </div>
          ))}
        </div>
      </div>

      <div style={{ fontSize: 11, color: 'var(--color-text-faint)', textAlign: 'center', lineHeight: 1.5 }}>
        With the template you can edit, add, or delete anything — these are just examples.
      </div>

      <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button
          onClick={onUseTemplate}
          style={{
            width: '100%', padding: '10px 0', fontSize: 14, fontWeight: 600, cursor: 'pointer',
            background: 'var(--color-accent)', color: '#fff', border: 'none',
            borderRadius: 'var(--radius-md)',
          }}
        >
          Use template →
        </button>
        <button
          onClick={onStartEmpty}
          style={{
            width: '100%', padding: '9px 0', fontSize: 13, fontWeight: 600, cursor: 'pointer',
            background: 'transparent', color: 'var(--color-text-muted)',
            border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)',
          }}
        >
          Start empty
        </button>
      </div>

      {/* Returning users: sync down or restore a backup instead of starting fresh */}
      <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, height: 1, background: 'var(--color-border)' }} />
        <span style={{ fontSize: 10, color: 'var(--color-text-faint)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          already using Pomodoso?
        </span>
        <div style={{ flex: 1, height: 1, background: 'var(--color-border)' }} />
      </div>

      <div style={{ width: '100%', display: 'flex', gap: 8 }}>
        <button
          onClick={onSignIn}
          style={{
            flex: 1, padding: '8px 0', fontSize: 12, fontWeight: 600, cursor: 'pointer',
            background: 'transparent', color: 'var(--color-text)',
            border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)',
          }}
        >
          Sign in to sync
        </button>
        <button
          onClick={() => fileRef.current?.click()}
          disabled={importing}
          style={{
            flex: 1, padding: '8px 0', fontSize: 12, fontWeight: 600,
            cursor: importing ? 'default' : 'pointer',
            background: 'transparent', color: 'var(--color-text)',
            border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)',
            opacity: importing ? 0.6 : 1,
          }}
        >
          {importing ? 'Importing…' : 'Import backup'}
        </button>
      </div>
      {importError && (
        <div style={{ fontSize: 11, color: 'var(--color-danger, #C8553D)', textAlign: 'center' }}>{importError}</div>
      )}
      <input ref={fileRef} type="file" accept=".json" onChange={handleFile} style={{ display: 'none' }} />
    </div>
  );
}

function KofiFooter() {
  return (
    <div style={{ flexShrink: 0, padding: '5px 0 6px', borderTop: '1px solid var(--color-border)', textAlign: 'center' }}>
      <button
        onClick={() => void chrome.tabs.create({ url: 'https://ko-fi.com/carpedev' })}
        style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 10, color: 'var(--color-text-faint)', fontFamily: 'inherit' }}
      >
        ☕ Buy me a coffee
      </button>
    </div>
  );
}

function PopupShell({ children, center, isPro }: { children: React.ReactNode; center?: boolean; isPro?: boolean }) {
  return (
    <div className="popup-root">
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', ...(center ? { alignItems: 'center', justifyContent: 'center' } : {}) }}>
        {children}
      </div>
      {!isPro && <KofiFooter />}
      {/* Here rather than in App's return, which has seven early-return
          branches — the shell is the one thing every one of them renders.
          Draws nothing unless there's a decision outstanding. */}
      <SyncChoiceDialog />
    </div>
  );
}
