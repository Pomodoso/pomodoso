import { pullScope, readSyncChoice, SYNC_EPOCH_KEY, writeSyncChoice, type PendingSyncChoice, type SyncChoice, type SyncMode } from '@pomodoso/types';
import { eq, inArray, not } from 'drizzle-orm';

import { db } from '@/db/client';
import { forgetHabitClock } from '@/hooks/useHabitTimer';
import { cancelScheduledNotification } from '@/notifications';
import { hasUserData } from '@/utils/seed';
import { achievements, habits, habitHistory, meeting, plugin, pluginRecord, pomodoroSession, project, settings, task, taskOrder, timerPrefs, workspace, SEED_IDS_KEY, WELCOME_SEEN_KEY } from '@/db/schema';

// What happens the first time an account signs in on a device that already
// has data of its own.
//
// Sync is Last-Write-Wins at the record level, so without asking, the two
// sets simply union: whatever was on the device is pushed into the account
// and whatever was in the account is pulled onto the device. That is right
// when the device was already yours and wrong in every other case — a
// borrowed phone, a shared laptop, or (the case that prompted this) a
// device carrying throwaway test data signing into a real account. The
// merge is unremarkable while it happens and tedious to undo afterwards,
// because by then both sides look identical and there is no record of which
// rows came from where.
//
// So it is asked once per (account, backend), the same pair the pull cursor
// is scoped to — signing into a different account asks again, and signing
// back into the same one does not.

const SYNC_CHOICE_KEY = 'sync_choice';
// Mirrors utils/sync.ts's own key — the one setting discardLocalData keeps.
const DEVICE_ID_KEY = 'device_id';
const CAN_SYNC_KEY = 'can_sync';

export type { SyncChoice };

function getSetting(key: string): string | undefined {
  return db.select().from(settings).where(eq(settings.key, key)).all()[0]?.value;
}

function putSetting(key: string, value: string): void {
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

/** The (account, backend) pair a choice applies to. Deliberately the same
 *  scope the pull cursor uses, so the two can never disagree about which
 *  account a device is currently talking to. */
export { pullScope as syncScope };

export function getSyncChoice(scope: string): SyncChoice | undefined {
  const raw = getSetting(SYNC_CHOICE_KEY);
  if (!raw) return undefined;
  // Unlike the extension, which keeps native objects in IndexedDB, mobile
  // stores JSON in a TEXT column — so the parse is this client's business
  // and only the shape is shared.
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return readSyncChoice(parsed, scope);
}

export function recordSyncChoice(scope: string, choice: SyncChoice): void {
  putSetting(SYNC_CHOICE_KEY, JSON.stringify(writeSyncChoice(scope, choice)));
}

/** Whether this device has anything of its own to lose.
 *
 *  Counting rows was wrong: initDb seeds a workspace, four habits with a
 *  fortnight of history and seven demo tasks on first launch, so every
 *  install answered yes and the question was unskippable — the opposite of
 *  what the original comment here claimed. utils/seed.ts knows which rows
 *  the app wrote to itself and which the user made. */
export function hasLocalData(): boolean {
  return hasUserData();
}

/** Remembers whether this account is entitled to sync at all.
 *
 *  syncNow() runs from five triggers that have no access to React state, so
 *  the answer from /me is cached here for them to read. */
export function recordSyncEntitlement(mode: SyncMode): void {
  putSetting(CAN_SYNC_KEY, mode === 'full' ? '1' : mode === 'agent' ? 'agent' : '0');
}

/** Whether the account may sync. Unknown counts as no.
 *
 *  Defaulting to no costs a Pro user nothing — /me answers within a moment of
 *  signing in and the sync runs then. Defaulting to yes cost a Free user the
 *  "This device already has data" dialog, followed by a 403 from the backend
 *  and a "Sync failed" alert: a question they were asked, answered, and could
 *  never have acted on. */
export function getSyncMode(): SyncMode {
  const stored = getSetting(CAN_SYNC_KEY);
  return stored === '1' ? 'full' : stored === 'agent' ? 'agent' : 'off';
}

/** True when sync must not run yet because the user hasn't answered.
 *
 *  Checked inside syncNow() rather than at its call sites: triggerSync fires
 *  on a 1.5s debounce from every mutation, plus foreground, cold start and a
 *  60s poll. Gating anywhere but the single choke point would leave one of
 *  those quietly merging while the dialog is still on screen. */
export function needsSyncChoice(scope: string): boolean {
  return getSyncChoice(scope) === undefined && hasLocalData();
}

/** Erases every local row so the account can be pulled fresh.
 *
 *  Hard deletes, not the usual `deleted_at` tombstones. A tombstone means
 *  "this record was deleted, propagate that" and would push the deletions up
 *  into the account — destroying exactly the data the user just chose to
 *  keep. The rows are being abandoned, not deleted.
 *
 *  Settings and timer prefs go too. An earlier version kept them as "device
 *  preferences", which left the device holding timer durations, week start
 *  and a Google Calendar connection belonging to whatever was here before —
 *  a half-wipe that reads as a bug when the answer given was "use my account
 *  only". The rule is simpler: config comes from the account, data is either
 *  merged or replaced.
 *
 *  `device_id` is the one survivor. It identifies this install rather than
 *  describing any content, and regenerating it would register a second
 *  device server-side for the same phone.
 *
 *  Mobile can afford to clear settings because the Supabase session lives in
 *  SecureStore (lib/supabase.ts), not here — the extension keeps its session
 *  in the equivalent table and must exclude it, or answering the question
 *  signs you out mid-answer.
 *
 *  A pomodoro running at this moment does stop, because the running session
 *  *is* a pomodoro_session row and useTimer derives `active` from that table.
 *  That's the honest outcome — the session is local data and the user chose
 *  to discard local data — and it leaves nothing dangling, which keeping the
 *  row while deleting its task would not. */
export function replaceLocalData(applySnapshot: () => void): void {
  // All statements in this callback (including applySnapshot's existing
  // sync writers) run synchronously on the same Expo SQLite connection.
  // Network or notification APIs must stay outside the transaction.
  const active = db.select({ id: pomodoroSession.notificationId }).from(pomodoroSession)
    .where(inArray(pomodoroSession.status, ['active', 'paused'])).all();
  const clockNotification = db.transaction(tx => {
    const notification = forgetHabitClock();
    tx.delete(task).run();
    tx.delete(project).run();
    tx.delete(workspace).run();
    tx.delete(habits).run();
    tx.delete(habitHistory).run();
    tx.delete(achievements).run();
    tx.delete(pomodoroSession).run();
    tx.delete(meeting).run();
    tx.delete(taskOrder).run();
    tx.delete(pluginRecord).run();
    tx.delete(plugin).run();
    tx.delete(timerPrefs).run();
    // Sync capability and seed registry describe this install, not the data
    // being abandoned. Keep them so sync resumes without re-seeding demos.
    tx.delete(settings)
      .where(not(inArray(settings.key, [DEVICE_ID_KEY, CAN_SYNC_KEY, SEED_IDS_KEY, WELCOME_SEEN_KEY, SYNC_EPOCH_KEY])))
      .run();
    applySnapshot();
    return notification;
  });
  void cancelScheduledNotification(clockNotification);
  for (const { id } of active) void cancelScheduledNotification(id);
}

// ─── Prompting ────────────────────────────────────────────────────────────────

// syncNow() is a plain function and the dialog is a component, so the gate
// publishes the pending scope and the UI subscribes. A module-level store
// rather than context: syncNow() is called from background-fetch and the
// foreground poll as well as from React, and none of those have a provider
// above them.

type Listener = (choice: PendingSyncChoice | null) => void;

let _pending: PendingSyncChoice | null = null;
const _listeners = new Set<Listener>();

export function requestSyncChoice(scope: string, canReplace: boolean): void {
  if (_pending?.scope === scope && _pending.canReplace === canReplace) return;
  _pending = { scope, canReplace };
  for (const listener of _listeners) listener(_pending);
}

export function resolveSyncChoice(): void {
  if (_pending === null) return;
  _pending = null;
  for (const listener of _listeners) listener(null);
}

export function getPendingSyncChoice(): PendingSyncChoice | null {
  return _pending;
}

export function subscribeSyncChoice(listener: Listener): () => void {
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}
