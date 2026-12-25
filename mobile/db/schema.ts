import type { PluginManifest } from '@pomodoso/types/plugins';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Mirrors extension/backend's workspace shape (db.ts WorkspaceRow / backend
// migration 002+005) minus owner_id — that's implicit for a single local
// device/user, added server-side once this actually syncs (Fase B4).
// task/project/pomodoroSession carry a workspaceId FK (CLAUDE.md rule 6);
// habits/habitHistory don't — user-scoped, sync globally. Exactly one
// workspace exists for now (seeded on first run, db/client.ts) — no
// switcher UI yet, that's next (Fase B3). Seeded with a real UUID from day
// one, not a sentinel string like extension's old 'default' — that sentinel
// was itself a migration scar (see ADR/research notes), not worth
// replicating deliberately.
export const workspace = sqliteTable('workspace', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

export type WorkspaceRow = typeof workspace.$inferSelect;

// Spike schema to validate the expo-sqlite + drizzle-orm combo (M0 backlog item
// in docs/mobile-app-plan.md). Mirrors the real shape from
// extension/src/db.ts's HabitRow/HabitHistoryRow split — habit *definition*
// (kind, goal, unit) separate from per-day *progress* (count/done), since
// "done" resets daily and isn't a property of the habit itself. Still a spike,
// not the real shared data model — that comes with the shared/core extraction.
// createdAt/updatedAt/deletedAt/syncedAt on habits+habitHistory are the
// CLAUDE.md rule 5 foundation for Fase B sync — habits sync user-global
// (rule 6), not workspace-scoped. updatedAt drives LWW; deletedAt is the
// tombstone; syncedAt marks what's already been pushed (see useHabits.ts's
// soft-delete conversion). createdAt on habits specifically mirrors
// extension's HabitRow.createdAt — immutable, separate from updatedAt.
// habitHistory has no createdAt: `date` already anchors "when" for a
// history row, an extra creation timestamp adds nothing extension's own
// HabitHistoryRow doesn't already skip either.
export const habits = sqliteTable('habits', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  icon: text('icon').notNull(),
  kind: text('kind', { enum: ['boolean', 'counter'] }).notNull(),
  goal: integer('goal'), // counter only — target step count for the day
  unit: text('unit'), // counter only — e.g. 'ml'
  unitAmount: integer('unit_amount'), // counter only — amount per step, e.g. 250
  // A time habit: count, goal and unitAmount are seconds, shown as m:ss.
  // Mirrors the extension's HabitRow.timeUnit.
  timeUnit: integer('time_unit', { mode: 'boolean' }).notNull().default(false),
  // A time habit with a clock: ▶ runs a stopwatch that adds to the day's
  // count (useHabitTimer). Mirrors the extension's HabitRow.timer.
  timer: integer('timer', { mode: 'boolean' }).notNull().default(false),
  // ISO time it was archived: out of Today, Habits and Challenges (listed
  // under Habits → Archived), history kept. null = active.
  archivedAt: text('archived_at'),
  // YYYY-MM-DD, the last day the habit is active; after it, it's closed
  // (habitClosed in @pomodoso/types). null = no end.
  endDate: text('end_date'),
  // JSON-stringified number[], matching extension/src/db.ts's HabitRow.days
  // exactly: 0=Mon..6=Sun, [] means "every day" (canonical form for daily —
  // the extension's own form always saves length-7 selections as []).
  days: text('days').notNull().default('[]'),
  // Set (preset 21, editable) to render this habit as a "Day N of length"
  // challenge card on the Habits tab instead of a plain streak. No separate
  // start-date bookkeeping — the displayed day count IS the habit's own
  // current streak (see useHabits.ts's daysDone), capped at this length.
  // Missing a scheduled day resets it to zero like any other streak.
  challengeLengthDays: integer('challenge_length_days'),
  // The run itself, so a missed day stops silently resetting progress and a
  // completed challenge stops un-completing itself. Mirrors the extension's
  // HabitRow and @pomodoso/types' ChallengeState.
  challengeStartedAt: text('challenge_started_at'),
  challengeCompletedAt: text('challenge_completed_at'),
  /** JSON-stringified string[] of forgiven missed days. */
  challengeSkippedDays: text('challenge_skipped_days').notNull().default('[]'),
  sortOrder: integer('sort_order').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

// Earned awards, stored rather than derived from completed challenges — "Go
// again" clears a run's completion so the habit can start another, which would
// quietly decrement a badge already earned. Mirrors the extension's
// AchievementRow and the backend's `achievement` table.
export const achievements = sqliteTable('achievements', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  /** YYYY-MM-DD local to the device that earned it. */
  earnedOn: text('earned_on').notNull(),
  /** The run that earned it. Survives that habit's deletion. */
  habitId: text('habit_id'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

export const habitHistory = sqliteTable('habit_history', {
  id: text('id').primaryKey(),
  habitId: text('habit_id').notNull(),
  date: text('date').notNull(), // YYYY-MM-DD, local
  count: integer('count').notNull().default(0),
  done: integer('done', { mode: 'boolean' }).notNull().default(false),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

// Mirrors the shape of the real spec's pomodoro_session entity (section 6.1)
// closely enough for a device-local mobile spike: one row per session,
// "active" is just the row with status active/paused. taskId is nullable —
// spec 6.1 says task association is mandatory, relaxed here since a session
// can be "unassigned time" (documented deviation, see useTimer.ts).
export const pomodoroSession = sqliteTable('pomodoro_session', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  // 'manual' mirrors extension's TimerMode (@pomodoso/types) — a retroactive
  // time-log entry with no live timer lifecycle, always inserted directly as
  // status='completed'/promptResolved=true (see useTasks.ts's addManualTime).
  mode: text('mode', { enum: ['pomodoro', 'stopwatch', 'manual'] }).notNull(),
  kind: text('kind', { enum: ['focus', 'short_break', 'long_break'] }).notNull(),
  taskId: text('task_id'),
  plannedDurationSeconds: integer('planned_duration_seconds'), // null for stopwatch
  // startedAt is shifted forward by the paused duration on every resume, so
  // "elapsed" is always just (now - startedAt) while active — no separate
  // accumulator to keep in sync.
  startedAt: text('started_at').notNull(),
  // When the currently-attached task was attached, which is not the same as
  // when the session began once a task can be swapped mid-pomodoro. Time is
  // credited to a task from here, so the stretch already credited to a
  // previously-attached task isn't counted twice. Null means "attached since
  // the session started", the only possible state before detach/attach
  // existed. Mirrors the extension's TimerState.taskSegmentStartedAt.
  taskSegmentStartedAt: text('task_segment_started_at'),
  pausedAt: text('paused_at'),
  endedAt: text('ended_at'),
  status: text('status', { enum: ['active', 'paused', 'completed', 'interrupted'] }).notNull(),
  notificationId: text('notification_id'),
  // Whether the post-session prompt (offer a break after a completed focus
  // pomodoro; offer the next focus after a completed break) has been acted
  // on — started or explicitly skipped/dismissed. Derived from real DB state
  // rather than an ephemeral in-memory "stage" flag (extension's TimerState
  // equivalent lives only in chrome.storage.local, see useTimer.ts), so the
  // prompt survives the app being killed and reopened.
  promptResolved: integer('prompt_resolved', { mode: 'boolean' }).notNull().default(false),
  // CLAUDE.md rule 5/7 foundation for Fase B sync — no separate createdAt,
  // startedAt already anchors "when" for a session the same way habitHistory's
  // `date` does. updatedAt must be bumped on every mutation (pause/resume/
  // complete/cancel), not just insert, since LWW compares it.
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

// Mirrors extension/src/db.ts's ProjectRow. workspaceId added for Fase B (was dropped entirely
// pre-workspace-model, see #31 — mobile only ever had one implicit
// workspace, now a real row it can point at).
export const project = sqliteTable('project', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  // YYYY-MM-DD, the last day the project is active; after it, it's archived
  // (projectArchived in @pomodoso/types). null = no end.
  endDate: text('end_date'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

export type ProjectRow = typeof project.$inferSelect;

// Status set matches extension/src/db.ts's TaskStatus exactly, so the
// mobile status picker mirrors the extension's semantics/UX (see
// STATUS_OPTIONS/STATUS_DOT_COLOR in extension/src/popup/HomeState.tsx).
export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'delayed' | 'cancelled';

// Mirrors extension's db.ts TaskLink/NoteEntry exactly — not exported from
// @pomodoso/types (extension-local types there too), so defined locally
// here alongside TaskStatus rather than duplicated per-consumer.
export interface TaskLink {
  url: string;
  label: string;
}

export interface NoteEntry {
  id: string;
  createdAt: string; // ISO
  content: string;
}

// Spike task model — enough to back Home's "Today's priorities" and the Tasks
// tab. pomodoroSession.taskId references this — meta is computed from
// completed sessions where possible (useTasks.ts), falling back to this
// stored string only for tasks with no real session history yet ("Not
// started"). updatedAt drives the "completed today stays visible in Today,
// rolls off the next day" rule the extension already has.
export const task = sqliteTable('task', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  title: text('title').notNull(),
  ticketRef: text('ticket_ref'),
  meta: text('meta'), // fallback placeholder for tasks with no sessions yet
  status: text('status', { enum: ['todo', 'in_progress', 'done', 'delayed', 'cancelled'] })
    .notNull()
    .default('todo'),
  // A user-defined status shown in place of `status`, which it maps to (see
  // @pomodoso/types task-status.ts). null = the default label.
  statusId: text('status_id'),
  projectId: text('project_id'),
  isPriority: integer('is_priority', { mode: 'boolean' }).notNull().default(false),
  // Mirrors extension's todayIds membership (db.ts TaskOrderRow) as a simple
  // per-task flag rather than a per-workspace ordered list — mobile has no
  // workspace concept, and display order already comes from sortOrder.
  // Mutually exclusive with isPriority, same as the extension's
  // addToPriorities/addToTasks (App.tsx) always clearing the other list.
  isToday: integer('is_today', { mode: 'boolean' }).notNull().default(false),
  // JSON-serialized RecurrenceRule (@pomodoso/types), null = not recurring.
  // Mirrors extension's Task.recurrence exactly — see utils/recurrence.ts
  // for the ported occurrence-calculation logic.
  recurrence: text('recurrence'),
  // JSON-serialized string[] of YYYY-MM-DD occurrence dates already
  // completed — mirrors extension's Task.completedDates. Recurring tasks
  // never reach status 'done' permanently: completing today's occurrence
  // (useTasks.ts's completeRecurringOccurrence) records the date here and
  // resets status back to 'todo' so the next occurrence starts clean.
  completedDates: text('completed_dates').notNull().default('[]'),
  // YYYY-MM-DD the task moves into Today; cleared when it does. Mirrors the
  // extension's Task.scheduledFor (see taskScheduleDue in @pomodoso/types).
  scheduledFor: text('scheduled_for'),
  // When the task was put in This week; also the section's order. Mirrors the
  // extension's Task.thisWeekAt (see taskPlacementOf in @pomodoso/types).
  thisWeekAt: text('this_week_at'),
  // When it was resolved while in This week; it shows there for that day.
  thisWeekResolvedAt: text('this_week_resolved_at'),
  description: text('description'),
  // JSON-serialized TaskLink[] — mirrors extension's Task.links.
  links: text('links').notNull().default('[]'),
  // JSON-serialized NoteEntry[] — mirrors extension's Task.noteEntries.
  // Mobile never had a legacy singular `notes` string field to migrate away
  // from, so unlike the extension there's no notes-vs-noteEntries split.
  noteEntries: text('note_entries').notNull().default('[]'),
  sortOrder: integer('sort_order').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  // When the task reached done/cancelled. Distinct from updatedAt, which moves
  // for any edit and for sync convergence — the web's Today view groups by
  // this, and using updatedAt instead made every finished task resurface on
  // whatever day it last synced.
  completedAt: text('completed_at'),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

// Single row (id always 'singleton'). Spec 6.1: "the last used mode is
// remembered... Starting a session is one click on the play button on any
// task. The mode used is the one currently selected on the toggle." — so any
// play button (Home's central Start, or a task row's play icon) starts a
// session in whatever mode is stored here, not a per-task choice.
export const timerPrefs = sqliteTable('timer_prefs', {
  id: text('id').primaryKey(),
  lastMode: text('last_mode', { enum: ['pomodoro', 'stopwatch'] }).notNull(),
});

export type MeetingTrackMode = 'once' | 'always' | 'off';

// Mirrors extension/src/db.ts's MeetingRow + backend migration 011 — the one
// part of Fase B6 (calendar) that's genuinely cross-device: a Google
// Calendar event imported by ANY client (extension or mobile) syncs to every
// other client via the normal push/pull engine, same as task/project. The
// OAuth CONNECTION itself (calendar_connections/calendar_lists) does NOT —
// per real (not ADR-0002-claimed) extension behavior, that's per-device
// local storage, never wired into SYNCED_SETTINGS. `past`/`minutesUntil`
// from extension's local row are deliberately NOT persisted here — they're
// pure functions of (time, durationMinutes) at read time, no reason to let
// them go stale between syncs. `description`/`recurringLabel` mirror what
// the backend folds into `extra` JSONB on the wire (see sync.ts's
// meetingExtra); calendarId/calendarName/calendarColor round-trip the same
// way but get their own columns here since mobile filters/displays by them.
export const meeting = sqliteTable('meeting', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  title: text('title').notNull(),
  time: text('time').notNull(), // ISO timestamp
  durationMinutes: integer('duration_minutes').notNull().default(0),
  // Set by the user (extension's Schedule tab equivalent, not built on
  // mobile yet in B6a) — 'off' means invisible on Home, matching a freshly
  // imported event's default. Never overwritten by a re-import.
  trackMode: text('track_mode', { enum: ['once', 'always', 'off'] }).notNull().default('off'),
  logged: integer('logged', { mode: 'boolean' }).notNull().default(false),
  loggedMinutes: integer('logged_minutes'),
  projectId: text('project_id'),
  notes: text('notes').notNull().default(''),
  description: text('description'),
  recurringLabel: text('recurring_label'),
  googleEventId: text('google_event_id'),
  recurringEventId: text('recurring_event_id'),
  calendarId: text('calendar_id'),
  calendarName: text('calendar_name'),
  calendarColor: text('calendar_color'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

export type MeetingRow = typeof meeting.$inferSelect;

// Generic key-value store, matching extension/src/db.ts's own `settings`
// table (SettingRow { key, value }) — same pattern, not a bespoke one.
// Values are JSON-stringified. Keys used: focus_seconds, short_break_seconds,
// long_break_seconds, long_break_every, daily_goal, max_priorities,
// week_start, work_days — see hooks/useSettings.ts for defaults.
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

// Today / Priorities membership, as the sync wire models it: one record per
// workspace holding two ordered id lists (extension's `taskOrders`, and the
// backend's `task_order` entity keyed by workspace id).
//
// Mobile's own source of truth stays `task.isToday` / `task.isPriority` —
// the booleans every screen reads. This table exists because those booleans
// alone cannot sync:
//
//   - There is nowhere to hang a timestamp. Sync is LWW per record, and
//     toggling Today deliberately does NOT bump `task.updatedAt` (PR #37
//     tried and reverted it: that field also drives useTaskHistory's
//     grouping date, so bumping it moved resolved tasks into today's
//     History and stranded them there). A per-workspace record carries its
//     own updatedAt without touching the task's.
//   - Order is not expressible. The wire sends ordered arrays; a boolean
//     per row has no position.
//
// So membership is derived from the booleans when pushing and applied back
// onto them when pulling; only the timestamps live here.
export const taskOrder = sqliteTable('task_order', {
  workspaceId: text('workspace_id').primaryKey(),
  updatedAt: text('updated_at').notNull(),
  syncedAt: text('synced_at'),
});

/** settings key under which initDb registers the ids of the demo rows it
 *  wrote, so the app can tell its own fixtures from the user's data.
 *  Declared here rather than beside the helpers in utils/seed.ts because
 *  db/client.ts writes it during module init — importing utils/seed.ts from
 *  there would close an import cycle before `db` itself exists. */
export const SEED_IDS_KEY = 'seed_row_ids';

/** settings key set once the welcome screen has been answered on this device
 *  (components/WelcomeModal.tsx). */
export const WELCOME_SEEN_KEY = 'welcome_seen';

/** Whether "This week" is unfolded: this device's, so it stays out of backups. */
export const THIS_WEEK_OPEN_KEY = 'this_week_open';

export interface SeedIds {
  workspace: string[];
  habits: string[];
  habitHistory: string[];
  task: string[];
}

// ─── Apps (plugins) ───────────────────────────────────────────────────────────
// Declarative YAML mini-apps (@pomodoso/types/plugins). Personal like habits:
// keyed by the user, no workspace (CLAUDE.md rule 6). Same fields as the
// extension's rows, which are shared with it as PluginRow / PluginRecordRow
// (@pomodoso/types/plugins/rows); utils/pluginStore.ts converts between
// these columns (nulls, JSON text) and that shape.
export const plugin = sqliteTable('plugin', {
  id: text('id').primaryKey(),
  /** manifest.id; one live install per slug. */
  slug: text('slug').notNull(),
  source: text('source', { enum: ['file', 'directory'] }).notNull().default('file'),
  directoryVersionId: text('directory_version_id'),
  manifest: text('manifest', { mode: 'json' }).$type<PluginManifest>().notNull(),
  settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  autoUpdate: integer('auto_update', { mode: 'boolean' }).notNull().default(false),
  installedOn: text('installed_on').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});

export const pluginRecord = sqliteTable('plugin_record', {
  /** UUID; for daily collections derived by dailyRecordId(). */
  id: text('id').primaryKey(),
  pluginId: text('plugin_id').notNull(),
  collection: text('collection').notNull(),
  day: text('day'),
  occurredAt: text('occurred_at'),
  data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  syncedAt: text('synced_at'),
});
