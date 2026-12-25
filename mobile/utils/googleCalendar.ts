import * as AuthSession from 'expo-auth-session';
import {
  calendarRange, createImportCache, moveCalendarRecords, workspaceSuccessor, recordSeenEvents, SEEN_EVENTS_KEY, planMeetingImport, shiftDay,
  type FetchedCalendar, type GoogleCalendarEvent, type ImportResult, type SeenEvents,
} from '@pomodoso/types';
import { eq } from 'drizzle-orm';

import { db } from '@/db/client';
import { meeting, settings, workspace } from '@/db/schema';
import { getChunkedItem, removeChunkedItem, setChunkedItem } from '@/utils/secureStore';
import { uid } from '@/utils/id';
import { onWorkspacesMerged, triggerSync } from '@/utils/sync';

// Mirrors extension/src/calendarSync.ts's client-side-direct-to-Google
// approach — mobile's OAuth client is an "iOS" application type (PKCE, no
// secret; Google doesn't issue one for native app client types, unlike the
// extension's "Desktop app" client which does), registered in the same
// Google Cloud project. See ADR 0002 (docs/decisions/, corrected 2026-08-20
// — the calendar CONNECTION itself is deliberately per-device, never
// synced; only the resulting `meeting` rows are, via utils/sync.ts, shipped
// in Fase B6a).
const CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
// Google's documented redirect scheme for iOS-type OAuth clients — the
// reverse-DNS form of the client id, registered as an additional app.json
// `scheme` entry so ASWebAuthenticationSession can catch the redirect
// before it ever reaches expo-router's own linking. Derived rather than
// duplicated as a second hardcoded literal/env var — the transformation is
// Google's own fixed convention, not something that can drift on its own.
const REVERSED_CLIENT_ID = CLIENT_ID ? `com.googleusercontent.apps.${CLIENT_ID.replace('.apps.googleusercontent.com', '')}` : undefined;

const CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/userinfo.email'];

const discovery: AuthSession.DiscoveryDocument = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};

export interface CalendarInfo {
  id: string;
  summary: string;
  primary?: boolean;
  backgroundColor?: string;
}

export interface CalendarConnection {
  email: string;
  connectedAt: string;
  selectedCalendarIds: string[];
  accessToken: string;
  refreshToken: string;
  tokenExpiry: number; // Unix ms
}

// ─── Storage — deliberately local-only, never synced (see file header) ────────

async function readRecord<T>(key: string): Promise<Record<string, T>> {
  const raw = await getChunkedItem(key);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, T>;
  } catch {
    return {};
  }
}

// SecureStore has no transactions, so every read-then-write of these records
// goes through one queue: a token refresh can't undo a disconnect or a new
// selection made while it ran.
let writes: Promise<unknown> = Promise.resolve();
function queued<T>(task: () => Promise<T>): Promise<T> {
  const result = writes.then(task);
  writes = result.catch(() => {});
  return result;
}

/** Writes what `change` makes of the current value, or nothing when it answers
 *  undefined. The check and the write are one step of the queue. */
function updateRecord<T>(key: string, wsId: string, change: (current: T | undefined) => T | undefined): Promise<boolean> {
  return queued(async () => {
    const record = await readRecord<T>(key);
    const next = change(record[wsId]);
    if (next === undefined) return false;
    record[wsId] = next;
    await setChunkedItem(key, JSON.stringify(record));
    return true;
  });
}

async function writeRecord<T>(key: string, wsId: string, value: T): Promise<void> {
  await updateRecord<T>(key, wsId, () => value);
}

function deleteFromRecord(key: string, wsId: string): Promise<void> {
  return queued(async () => {
    const record = await readRecord(key);
    delete record[wsId];
    if (Object.keys(record).length === 0) {
      await removeChunkedItem(key);
    } else {
      await setChunkedItem(key, JSON.stringify(record));
    }
  });
}

function seenEventsRow() {
  return db.select().from(settings).where(eq(settings.key, SEEN_EVENTS_KEY)).all()[0];
}

function readSeenEvents(): Record<string, SeenEvents> {
  const row = seenEventsRow();
  return row ? (JSON.parse(row.value) as Record<string, SeenEvents>) : {};
}

/** This device's record of what its selected calendars returned, in the
 *  settings table (excluded from backups). Synchronous, like the meetings. */
function writeSeenEvents(wsId: string, change: (seen: SeenEvents) => SeenEvents | undefined): void {
  const row = seenEventsRow();
  const all = readSeenEvents();
  const next = change(all[wsId] ?? {});
  if (next) all[wsId] = next;
  else delete all[wsId];
  const value = JSON.stringify(all);
  if (value === row?.value) return;
  db.insert(settings).values({ key: SEEN_EVENTS_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

const WS_RECORD_KEYS = ['calendar_lists', 'calendar_last_synced', 'calendar_connections'] as const;

const movedListeners = new Set<() => void>();

/** For screens holding a connection or selection: they changed workspace. */
export function onCalendarsMoved(listener: () => void): () => void {
  movedListeners.add(listener);
  return () => {
    movedListeners.delete(listener);
  };
}

function notifyMoved(): void {
  for (const listener of movedListeners) listener();
}

/**
 * Hands the calendar records of merged-away workspaces to the workspace that
 * took their place (the extension's WS_KEYED_SETTINGS), and imports there.
 * Also repairs a merge that already happened.
 */
async function adoptMergedCalendars(): Promise<void> {
  const destinations = await moveMergedRecords();
  if (destinations.length === 0) return;
  notifyMoved();
  // Not awaited: callers import too, and requests for the same day are shared.
  // It finds nothing left to move, so it ends here.
  void Promise.allSettled(destinations.map(wsId => syncTodayMeetings(wsId))).then(notifyMoved);
}

/** One step of the queue, so it reads and writes directly; the connections are
 *  written last, so an interrupted run repeats. Answers where records went. */
function moveMergedRecords(): Promise<string[]> {
  return queued(async () => {
    const records = {
      calendar_lists: await readRecord<unknown>('calendar_lists'),
      calendar_last_synced: await readRecord<unknown>('calendar_last_synced'),
      calendar_connections: await readRecord<unknown>('calendar_connections'),
    };
    const workspaces = db.select().from(workspace).all();
    const destinations = new Set<string>();
    for (const from of Object.keys(records.calendar_connections)) {
      const to = workspaceSuccessor(workspaces, from);
      if (!to) continue;
      const kept = records.calendar_connections[to] !== undefined;
      Object.assign(records, moveCalendarRecords(records, 'calendar_connections', from, to));
      // What was seen lives in the settings table, under the same ids.
      const heard = readSeenEvents()[from];
      if (heard && !kept) writeSeenEvents(to, () => heard);
      writeSeenEvents(from, () => undefined);
      for (const key of WS_RECORD_KEYS) await setChunkedItem(key, JSON.stringify(records[key]));
      destinations.add(to);
    }
    return [...destinations];
  });
}

onWorkspacesMerged(() => {
  adoptMergedCalendars().catch(err => console.warn('[calendar] could not move the merged workspace', err));
});

/** A connection whose workspace is gone stays where it is and imports nothing. */
function isLiveWorkspace(wsId: string): boolean {
  const row = db.select().from(workspace).where(eq(workspace.id, wsId)).all()[0];
  return !!row && !row.deletedAt;
}

export async function getCalendarConnection(wsId: string): Promise<CalendarConnection | null> {
  const record = await queued(() => readRecord<CalendarConnection>('calendar_connections'));
  return record[wsId] ?? null;
}

export async function getAllCalendarConnections(): Promise<Record<string, CalendarConnection>> {
  return queued(() => readRecord<CalendarConnection>('calendar_connections'));
}

export async function getCalendarList(wsId: string): Promise<CalendarInfo[]> {
  const record = await queued(() => readRecord<CalendarInfo[]>('calendar_lists'));
  return record[wsId] ?? [];
}

export async function updateSelectedCalendars(wsId: string, ids: string[]): Promise<void> {
  await updateRecord<CalendarConnection>('calendar_connections', wsId, conn => conn && { ...conn, selectedCalendarIds: ids });
}

export async function getCalendarLastSynced(wsId: string): Promise<string | null> {
  const record = await queued(() => readRecord<string>('calendar_last_synced'));
  return record[wsId] ?? null;
}

// ─── OAuth2 — expo-auth-session, PKCE ──────────────────────────────────────────

function redirectUri(): string {
  return AuthSession.makeRedirectUri({ scheme: REVERSED_CLIENT_ID });
}

// Returns a valid access token for the given workspace, refreshing if
// needed. Returns null if no connection exists or refresh fails (the caller
// should treat this the same as "not connected" — the UI's reconnect button
// is the recovery path, matching extension's own silent-abort-on-refresh-
// failure behavior).
async function getValidToken(wsId: string): Promise<string | null> {
  if (!CLIENT_ID) return null;
  const conn = await getCalendarConnection(wsId);
  if (!conn) return null;

  if (conn.tokenExpiry > Date.now() + 60_000) {
    return conn.accessToken;
  }

  try {
    const refreshed = await AuthSession.refreshAsync({ clientId: CLIENT_ID, refreshToken: conn.refreshToken }, discovery);
    // Only the token fields, onto the connection as it is now: a disconnect or
    // a new selection made meanwhile must survive this write.
    const written = await updateRecord<CalendarConnection>('calendar_connections', wsId, current =>
      current?.connectedAt === conn.connectedAt
        ? { ...current, accessToken: refreshed.accessToken, tokenExpiry: Date.now() + (refreshed.expiresIn ?? 3600) * 1000 }
        : undefined,
    );
    return written ? refreshed.accessToken : null;
  } catch {
    return null;
  }
}

export async function connectCalendar(wsId: string): Promise<{ workspaceId: string; connection: CalendarConnection; calendars: CalendarInfo[] }> {
  if (!CLIENT_ID) throw new Error('Google Calendar is not configured on this build.');

  const request = new AuthSession.AuthRequest({
    clientId: CLIENT_ID,
    scopes: CALENDAR_SCOPES,
    redirectUri: redirectUri(),
    responseType: AuthSession.ResponseType.Code,
    usePKCE: true,
    // access_type=offline is required to get a refresh_token at all;
    // prompt forces the account picker + consent screen every time (rather
    // than silently reusing a prior grant) so re-running connect always
    // yields a fresh refresh_token even if the user connected before and
    // later disconnected — same combination extension's own connectCalendar
    // uses (calendarSync.ts).
    extraParams: { access_type: 'offline' },
    prompt: [AuthSession.Prompt.Consent, AuthSession.Prompt.SelectAccount],
  });

  const result = await request.promptAsync(discovery);
  if (result.type !== 'success') {
    throw new Error(result.type === 'error' ? (result.error?.message ?? 'Authorization failed.') : 'Authorization cancelled.');
  }
  const code = result.params.code;
  if (!code) throw new Error('No authorization code received.');

  const tokenResult = await AuthSession.exchangeCodeAsync(
    {
      clientId: CLIENT_ID,
      code,
      redirectUri: redirectUri(),
      extraParams: request.codeVerifier ? { code_verifier: request.codeVerifier } : undefined,
    },
    discovery,
  );

  if (!tokenResult.refreshToken) {
    throw new Error('Google did not grant offline access — try again and make sure to approve the full permission request.');
  }

  const [profileRes, calListRes] = await Promise.all([
    fetch('https://www.googleapis.com/oauth2/v2/userinfo', { headers: { Authorization: `Bearer ${tokenResult.accessToken}` } }),
    fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=100', {
      headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
    }),
  ]);

  if (!calListRes.ok) {
    throw new Error(`Google Calendar access was not granted (HTTP ${calListRes.status}). Please try again and make sure to check the calendar permission box.`);
  }

  const profile = (await profileRes.json()) as { email?: string };
  const calList = (await calListRes.json()) as { items?: CalendarInfo[] };
  const calendars: CalendarInfo[] = (calList.items ?? []).map(c => ({
    id: c.id,
    summary: c.summary,
    primary: c.primary,
    backgroundColor: c.backgroundColor,
  }));

  const connection: CalendarConnection = {
    email: profile.email ?? '',
    connectedAt: new Date().toISOString(),
    selectedCalendarIds: calendars.filter(c => c.primary).map(c => c.id),
    accessToken: tokenResult.accessToken,
    refreshToken: tokenResult.refreshToken,
    tokenExpiry: Date.now() + (tokenResult.expiresIn ?? 3600) * 1000,
  };

  // A sync may have merged the workspace away during the sign-in. Finding the
  // survivor and writing to it is one step of the queue (direct reads and
  // writes inside), so no move can land in between.
  const workspaceId = await queued(async () => {
    const target = workspaceSuccessor(db.select().from(workspace).all(), wsId) ?? wsId;
    const lists = await readRecord<CalendarInfo[]>('calendar_lists');
    await setChunkedItem('calendar_lists', JSON.stringify({ ...lists, [target]: calendars }));
    const connections = await readRecord<CalendarConnection>('calendar_connections');
    await setChunkedItem('calendar_connections', JSON.stringify({ ...connections, [target]: connection }));
    // What another account's calendars held says nothing about this one.
    writeSeenEvents(target, () => undefined);
    return target;
  });

  return { workspaceId, connection, calendars };
}

// Three sequential SecureStore writes, not atomic — unlike extension's
// equivalent (a single Dexie `db.transaction('rw', db.settings, ...)`
// across one table), SecureStore has no multi-key transaction primitive to
// wrap these in. A failure between deletes could in principle leave
// calendar_connections gone but calendar_lists/calendar_last_synced still
// present — harmless (they're only ever read alongside a connection that
// no longer exists, per getCalendarConnection/getCalendarList's callers)
// but a known, accepted gap rather than a silent one. The caller (UI) is
// responsible for surfacing a thrown error to the user; this function
// itself doesn't swallow anything.
export async function disconnectCalendar(wsId: string): Promise<void> {
  const conn = await getCalendarConnection(wsId);
  if (conn && CLIENT_ID) {
    AuthSession.revokeAsync({ token: conn.accessToken, clientId: CLIENT_ID }, discovery).catch(() => {});
  }
  await forgetCalendar(wsId);
}

/** Drops a workspace's calendar records from this device. Used alone when the
 *  workspace is deleted: revoking would also cut off other workspaces connected
 *  to the same Google account. A merge moves them instead. */
export async function forgetCalendar(wsId: string): Promise<void> {
  // All queued before the first await: nothing can be queued in between.
  const removed = Promise.all([
    deleteFromRecord('calendar_connections', wsId),
    deleteFromRecord('calendar_lists', wsId),
    deleteFromRecord('calendar_last_synced', wsId),
  ]);
  writeSeenEvents(wsId, () => undefined);
  await removed;
}

// ─── Sync ───────────────────────────────────────────────────────────────────

/** Every event of one calendar in the range. `failed` when a page didn't
 *  arrive: what did arrive is imported, and nothing of it is deleted. */
async function fetchEvents(
  calendarId: string,
  token: string,
  range: { timeMin: string; timeMax: string },
): Promise<{ events: GoogleCalendarEvent[]; failed: boolean }> {
  const events: GoogleCalendarEvent[] = [];
  let pageToken: string | undefined;
  try {
    do {
      const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
      url.searchParams.set('timeMin', range.timeMin);
      url.searchParams.set('timeMax', range.timeMax);
      url.searchParams.set('singleEvents', 'true');
      url.searchParams.set('orderBy', 'startTime');
      url.searchParams.set('maxResults', '50');
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const res = await fetch(url.toString(), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return { events, failed: true };
      const data = (await res.json()) as { items?: GoogleCalendarEvent[]; nextPageToken?: string };
      events.push(...(data.items ?? []));
      pageToken = data.nextPageToken;
    } while (pageToken);
  } catch {
    return { events, failed: true };
  }
  return { events, failed: false };
}

// Imports the days [from, to) of one workspace's calendars into the local
// `meeting` table, by the rules the extension shares (planMeetingImport).
// The device's time zone decides where a day starts: mobile has no timezone
// setting. `dropped` when nobody wants the answer any more, or the connection
// or its selection changed while asking.
async function importRange(wsId: string, from: string, to: string, asked: string, isWanted: () => boolean): Promise<ImportResult> {
  if (!isLiveWorkspace(wsId)) return 'dropped';
  const before = await getCalendarConnection(wsId);
  if (!before || before.selectedCalendarIds.length === 0) return 'done';
  const token = await getValidToken(wsId);
  // One read, after the token: what is asked for is what `asked` names.
  const conn = await getCalendarConnection(wsId);
  if (!conn || identity(wsId, conn) !== asked) return 'dropped';
  if (!token) return 'failed';

  const calList = await getCalendarList(wsId);
  const calInfo = new Map(calList.map(c => [c.id, c]));
  const range = calendarRange(from, to);

  const calendars: FetchedCalendar[] = [];
  for (const calendarId of conn.selectedCalendarIds) {
    const cal = calInfo.get(calendarId);
    calendars.push({
      id: calendarId,
      name: cal?.summary,
      color: cal?.backgroundColor,
      ...(await fetchEvents(calendarId, token, range)),
    });
  }
  // Disconnected or reselected meanwhile: this answer is for something else.
  if (await connectionKey(wsId) !== asked || !isWanted()) return 'dropped';
  // A sync may have merged the workspace away while Google was answering.
  if (!isLiveWorkspace(wsId)) return 'dropped';

  // Read and writes with no await between them, so two imports can't both
  // insert the same event. Scoped by workspace: the same calendar selected in
  // two workspaces gets a row in each.
  const rows = db.select().from(meeting).where(eq(meeting.workspaceId, wsId)).all();
  const plan = planMeetingImport({ rows, calendars, from, to });
  const nowIso = new Date().toISOString();
  for (const { id, fields } of plan.updates) {
    db.update(meeting).set({ ...fields, deletedAt: null, updatedAt: nowIso }).where(eq(meeting.id, id)).run();
  }
  for (const fields of plan.inserts) {
    db.insert(meeting)
      .values({
        calendarName: fields.calendarId,
        ...fields,
        id: uid(),
        workspaceId: wsId,
        logged: false,
        notes: '',
        projectId: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
  }
  for (const id of plan.deletes) {
    db.update(meeting).set({ deletedAt: nowIso, updatedAt: nowIso }).where(eq(meeting.id, id)).run();
  }
  writeSeenEvents(wsId, seen => recordSeenEvents(seen, { calendars, from, to }));
  if (plan.updates.length || plan.inserts.length || plan.deletes.length) triggerSync();

  return calendars.every(c => !c.failed) ? 'done' : 'failed';
}

const WEEK_TTL_MS = 5 * 60_000;
// A day's import is only shared while in flight: foregrounding always asks.
const loadDay = createImportCache(0);
const loadWeek = createImportCache(WEEK_TTL_MS);

/** The connection's identity: another account or selection is another request. */
function identity(wsId: string, conn: CalendarConnection | null): string {
  return `${wsId}|${conn?.connectedAt}|${conn?.selectedCalendarIds.join(',')}`;
}

async function connectionKey(wsId: string): Promise<string> {
  return identity(wsId, await getCalendarConnection(wsId));
}

async function markSynced(wsId: string): Promise<void> {
  const conn = await getCalendarConnection(wsId);
  if (!conn || conn.selectedCalendarIds.length === 0) return;
  await writeRecord('calendar_last_synced', wsId, new Date().toISOString());
}

// Callers include useSyncLifecycle's cold-start/foreground triggers,
// useGoogleCalendar's connect() and syncNow(): overlapping calls for the same
// workspace and day share one request.
export async function syncTodayMeetings(wsId: string): Promise<void> {
  await adoptMergedCalendars();
  const today = new Date().toLocaleDateString('en-CA');
  let asked = '';
  const result = await loadDay(
    async () => `${asked = await connectionKey(wsId)}|${today}`,
    async isWanted => {
      const imported = await importRange(wsId, today, shiftDay(today, 1), asked, isWanted);
      if (imported === 'done') await markSynced(wsId);
      return imported;
    },
  );
  if (result === 'failed') throw new Error("Couldn't update from Google Calendar.");
}

/**
 * The week being looked at, for the workspaces in view (`scopeId` null = all).
 * Asked on demand and remembered for a few minutes; `force` is the retry.
 * False on failure.
 */
export async function syncWeekMeetings(
  scopeId: string | null,
  weekFrom: string,
  { force = false, isCurrent = () => true }: { force?: boolean; isCurrent?: () => boolean } = {},
): Promise<boolean> {
  await adoptMergedCalendars();
  const wsIds = scopeId === null ? Object.keys(await getAllCalendarConnections()) : [scopeId];
  const results = await Promise.all(wsIds.map(wsId => {
    let asked = '';
    return loadWeek(
      async () => `${asked = await connectionKey(wsId)}|${weekFrom}`,
      isWanted => importRange(wsId, weekFrom, shiftDay(weekFrom, 7), asked, isWanted),
      { force, isCurrent },
    ).catch((): ImportResult => 'failed');
  }));
  return results.every(result => result !== 'failed');
}

// Syncs every workspace that has a calendar connection — call on app
// foreground/cold-start, mirroring extension's "popup open -> sync all
// connected workspaces" behavior (App.tsx).
export async function syncAllConnectedWorkspaces(): Promise<void> {
  await adoptMergedCalendars();
  const conns = await getAllCalendarConnections();
  await Promise.all(Object.keys(conns).map(wsId => syncTodayMeetings(wsId)));
}
