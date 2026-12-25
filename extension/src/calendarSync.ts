import {
  calendarRange, createImportCache, recordSeenEvents, SEEN_EVENTS_KEY, meetingEnded, planMeetingImport, shiftDay, trackModeChanges,
  type FetchedCalendar, type GoogleCalendarEvent, type ImportResult, type SeenEvents,
} from '@pomodoso/types';
import { db, now, type MeetingTrackMode } from './db';
import { localDate } from './dates';

// The OAuth client's id is public and opens Google's consent screen from here.
// Its secret never ships in the extension (the Web Store zip is public, and
// Google flags a secret found in it): the two token calls that need it go
// through the backend, POST /calendar/token, which adds the secret and keeps
// nothing. The tokens themselves stay in this device's storage, as before.
const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
const API_URL = import.meta.env.VITE_API_URL as string | undefined;

const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
];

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

// ─── Storage helpers ──────────────────────────────────────────────────────────

async function readRecord<T>(key: string): Promise<Record<string, T>> {
  const row = await db.settings.get(key);
  return (row?.value as Record<string, T> | undefined) ?? {};
}

async function writeRecord<T>(key: string, wsId: string, value: T): Promise<void> {
  const record = await readRecord<T>(key);
  record[wsId] = value;
  await db.settings.put({ key, value: record });
}

async function deleteFromRecord(key: string, wsId: string): Promise<void> {
  const record = await readRecord(key);
  delete record[wsId];
  await db.settings.put({ key, value: record });
}

// ─── OAuth2 — launchWebAuthFlow ───────────────────────────────────────────────

interface TokenAnswer {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
}

/**
 * Google's token endpoint, by way of the backend (which adds the client
 * secret). Only an answer with a usable access token counts: anything else
 * throws, so a broken answer never overwrites a working connection.
 */
async function tokenRequest(body: Record<string, string>): Promise<TokenAnswer> {
  if (!API_URL) throw new Error('No server configured for Google Calendar');
  const res = await fetch(`${API_URL}/calendar/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as Partial<TokenAnswer> & { error?: string } | null;
  if (!res.ok) throw new Error(data?.error ?? `Google Calendar sign-in failed (${res.status})`);
  if (!data || typeof data.access_token !== 'string' || !data.access_token || typeof data.expires_in !== 'number' || !(data.expires_in > 0)) {
    throw new Error('Google Calendar sign-in returned an unusable answer');
  }
  return {
    access_token: data.access_token,
    expires_in: data.expires_in,
    ...(typeof data.refresh_token === 'string' && data.refresh_token ? { refresh_token: data.refresh_token } : {}),
  };
}

async function exchangeCodeForTokens(code: string, codeVerifier: string): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
  const redirectUri = `https://${chrome.runtime.id}.chromiumapp.org`;
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier });
  // Without a refresh token the connection would die within the hour.
  if (!t.refresh_token) throw new Error('Google did not grant offline access. Please try connecting again.');
  return { access_token: t.access_token, refresh_token: t.refresh_token, expires_in: t.expires_in };
}

function refreshAccessToken(refreshToken: string): Promise<TokenAnswer> {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
}

/** base64url without padding (RFC 7636). */
function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A random value for PKCE's verifier and the sign-in's `state`: 32 bytes, 43 characters. */
function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

// Returns a valid access token for the given workspace, refreshing if needed.
// Returns null if no connection exists or refresh fails (user must reconnect).
async function getValidToken(wsId: string): Promise<string | null> {
  const conn = await getCalendarConnection(wsId);
  if (!conn) return null;

  // Token still valid with 60s buffer
  if (conn.tokenExpiry > Date.now() + 60_000) {
    return conn.accessToken;
  }

  try {
    const { access_token, expires_in, refresh_token } = await refreshAccessToken(conn.refreshToken);
    // Only the token fields, onto the connection as it is now: a disconnect or
    // a new selection made meanwhile must survive this write.
    return await db.transaction('rw', db.settings, async () => {
      const current = await getCalendarConnection(wsId);
      if (!current || current.connectedAt !== conn.connectedAt) return null;
      await writeRecord('calendar_connections', wsId, {
        ...current,
        accessToken: access_token,
        // Google rarely rotates it; when it does, the new one replaces the old.
        refreshToken: refresh_token ?? current.refreshToken,
        tokenExpiry: Date.now() + expires_in * 1000,
      });
      return access_token;
    });
  } catch {
    return null;
  }
}

// ─── Per-workspace API ────────────────────────────────────────────────────────

export async function connectCalendar(wsId: string): Promise<{ connection: CalendarConnection; calendars: CalendarInfo[] }> {
  const redirectUri = `https://${chrome.runtime.id}.chromiumapp.org`;
  // PKCE: the code Google returns is only exchangeable with this verifier,
  // which never leaves this function until the exchange. `state` ties the
  // answer to this request.
  const codeVerifier = randomToken();
  const state = randomToken();

  const authUrl = new URL('https://accounts.google.com/o/oauth2/auth');
  authUrl.searchParams.set('client_id', CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', CALENDAR_SCOPES.join(' '));
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'select_account consent');
  authUrl.searchParams.set('code_challenge', await pkceChallenge(codeVerifier));
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  const responseUrl = await new Promise<string>((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: authUrl.toString(), interactive: true }, url => {
      if (chrome.runtime.lastError || !url) {
        reject(new Error(chrome.runtime.lastError?.message ?? 'Authorization cancelled.'));
      } else {
        resolve(url);
      }
    });
  });

  const answer = new URL(responseUrl).searchParams;
  if (answer.get('state') !== state) throw new Error('Google Calendar sign-in did not match this request. Please try again.');
  const code = answer.get('code');
  if (!code) throw new Error('No authorization code received.');

  const tokens = await exchangeCodeForTokens(code, codeVerifier);

  const [profileRes, calListRes] = await Promise.all([
    fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    }),
    fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=100', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    }),
  ]);

  if (!calListRes.ok) {
    throw new Error(`Google Calendar access was not granted (HTTP ${calListRes.status}). Please try again and make sure to check the calendar permission box.`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const profile: any = await profileRes.json();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const calList: any = await calListRes.json();

  const email: string = profile.email ?? '';
  const calendars: CalendarInfo[] = (calList.items ?? []).map((c: { id: string; summary: string; primary?: boolean; backgroundColor?: string }) => ({
    id: c.id,
    summary: c.summary,
    primary: c.primary,
    backgroundColor: c.backgroundColor,
  }));

  const connection: CalendarConnection = {
    email,
    connectedAt: now(),
    selectedCalendarIds: calendars.filter(c => c.primary).map(c => c.id),
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    tokenExpiry: Date.now() + tokens.expires_in * 1000,
  };

  await db.transaction('rw', db.settings, async () => {
    await writeRecord('calendar_connections', wsId, connection);
    await writeRecord('calendar_lists', wsId, calendars);
    // What another account's calendars held says nothing about this one.
    await deleteFromRecord(SEEN_EVENTS_KEY, wsId);
  });

  return { connection, calendars };
}

export async function getCalendarConnection(wsId: string): Promise<CalendarConnection | null> {
  const record = await readRecord<CalendarConnection>('calendar_connections');
  return record[wsId] ?? null;
}

export async function getAllCalendarConnections(): Promise<Record<string, CalendarConnection>> {
  return readRecord<CalendarConnection>('calendar_connections');
}

export async function getCalendarList(wsId: string): Promise<CalendarInfo[]> {
  const record = await readRecord<CalendarInfo[]>('calendar_lists');
  return record[wsId] ?? [];
}

export async function updateSelectedCalendars(wsId: string, ids: string[]): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const conn = await getCalendarConnection(wsId);
    if (conn) await writeRecord('calendar_connections', wsId, { ...conn, selectedCalendarIds: ids });
  });
}

export async function disconnectCalendar(wsId: string): Promise<void> {
  const conn = await getCalendarConnection(wsId);
  if (conn) {
    fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(conn.accessToken)}`).catch(() => {});
  }

  await forgetCalendar(wsId);
}

/** Drops a workspace's calendar settings from this device. Used alone when the
 *  workspace is deleted: revoking would also cut off other workspaces connected
 *  to the same Google account. A merge moves them instead (db.ts). */
export async function forgetCalendar(wsId: string): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    await deleteFromRecord('calendar_connections', wsId);
    await deleteFromRecord('calendar_lists', wsId);
    await deleteFromRecord('calendar_last_synced', wsId);
    await deleteFromRecord(SEEN_EVENTS_KEY, wsId);
  });
}

// ─── Sync ──────────────────────────────────────────────────────────────────────

/** Every event of one calendar in the range. `failed` when a page didn't arrive. */
async function fetchEvents(
  calendarId: string, token: string, range: { timeMin: string; timeMax: string },
): Promise<{ events: GoogleCalendarEvent[]; failed: boolean }> {
  const events: GoogleCalendarEvent[] = [];
  let pageToken: string | undefined;
  try {
    do {
      const url = new URL(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`
      );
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

/**
 * Imports the days [from, to) of one workspace's calendars. `dropped` when
 * nobody wants the answer any more, or the connection or its selection changed
 * while asking.
 */
async function importRange(
  wsId: string, timezone: string, from: string, to: string, asked: string, isWanted: () => boolean,
): Promise<ImportResult> {
  const before = await getCalendarConnection(wsId);
  if (!before || before.selectedCalendarIds.length === 0) return 'done';
  const token = await getValidToken(wsId);
  // One read, after the token: what is asked for is what `asked` names.
  const conn = await getCalendarConnection(wsId);
  if (!conn || identity(wsId, conn) !== asked) return 'dropped';
  if (!token) return 'failed';

  // Map calendar id → { name, color } so each meeting can carry its source
  // calendar for the badge. Falls back to the raw id if the list is missing.
  const calList = await getCalendarList(wsId);
  const calInfo = new Map(calList.map(c => [c.id, c]));
  const range = calendarRange(from, to, timezone);

  const calendars: FetchedCalendar[] = [];
  for (const calendarId of conn.selectedCalendarIds) {
    const cal = calInfo.get(calendarId);
    calendars.push({
      id: calendarId,
      name: cal?.summary,
      color: cal?.backgroundColor,
      ...await fetchEvents(calendarId, token, range),
    });
  }
  if (!isWanted()) return 'dropped';

  // One transaction for the read and the writes: the popup and the background
  // may be importing at once, and neither must insert what the other just did.
  const current = await db.transaction('rw', db.meetings, db.settings, async () => {
    // Disconnected or reselected meanwhile: this answer is for something else.
    if (await connectionKey(wsId) !== asked) return false;
    const rows = await db.meetings.where('workspaceId').equals(wsId).toArray();
    const plan = planMeetingImport({ rows, calendars, from, to, timeZone: timezone });
    const at = new Date();
    const ts = now();
    for (const { id, fields } of plan.updates) {
      await db.meetings.update(id, { ...fields, past: meetingEnded(fields, at, timezone), deletedAt: null, updatedAt: ts });
    }
    for (const fields of plan.inserts) {
      await db.meetings.put({
        calendarName: fields.calendarId,
        ...fields,
        id: crypto.randomUUID(),
        past: meetingEnded(fields, at, timezone),
        logged: false,
        notes: '',
        projectId: null,
        workspaceId: wsId,
        updatedAt: ts,
      });
    }
    for (const id of plan.deletes) {
      await db.meetings.update(id, { deletedAt: ts, updatedAt: ts });
    }
    const seen = await readRecord<SeenEvents>(SEEN_EVENTS_KEY);
    const heard = recordSeenEvents(seen[wsId] ?? {}, {
      calendars, from, to, timeZone: timezone,
    });
    if (JSON.stringify(heard) !== JSON.stringify(seen[wsId])) await writeRecord(SEEN_EVENTS_KEY, wsId, heard);
    return true;
  });

  if (!current) return 'dropped';
  return calendars.every(c => !c.failed) ? 'done' : 'failed';
}

const WEEK_TTL_MS = 5 * 60_000;
// A day's import is only shared while in flight: opening the popup always asks.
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

export async function syncTodayMeetings(wsId: string, timezone: string): Promise<void> {
  const today = localDate(timezone);
  let asked = '';
  const result = await loadDay(
    async () => `${asked = await connectionKey(wsId)}|${today}|${timezone}`,
    async isWanted => {
      const imported = await importRange(wsId, timezone, today, shiftDay(today, 1), asked, isWanted);
      if (imported === 'done') await markSynced(wsId);
      return imported;
    },
  );
  if (result === 'failed') throw new Error("Couldn't update from Google Calendar.");
}

/**
 * The week being looked at, for the workspaces in view. Asked on demand and
 * remembered for a few minutes; `force` is the retry. False on failure.
 */
export async function syncWeekMeetings(
  wsIds: readonly string[], timezone: string, weekFrom: string,
  { force = false, isCurrent = () => true }: { force?: boolean; isCurrent?: () => boolean } = {},
): Promise<boolean> {
  const results = await Promise.all(wsIds.map(wsId => {
    let asked = '';
    return loadWeek(
      async () => `${asked = await connectionKey(wsId)}|${weekFrom}|${timezone}`,
      isWanted => importRange(wsId, timezone, weekFrom, shiftDay(weekFrom, 7), asked, isWanted),
      { force, isCurrent },
    ).catch((): ImportResult => 'failed');
  }));
  return results.every(result => result !== 'failed');
}

// Syncs all workspaces that have a calendar connection. Called on popup open.
export async function syncAllConnectedWorkspaces(timezone: string): Promise<void> {
  const allConns = await getAllCalendarConnections();
  // Offline or signed out of Google: the stored meetings stay as they are.
  await Promise.allSettled(
    Object.keys(allConns).map(wsId => syncTodayMeetings(wsId, timezone))
  );
}

// ─── Tracking ──────────────────────────────────────────────────────────────────

/** Changes a meeting's tracking, and its series' later occurrences with "always". */
export async function setMeetingTrackMode(id: string, mode: MeetingTrackMode): Promise<void> {
  await db.transaction('rw', db.meetings, async () => {
    const target = await db.meetings.get(id);
    if (!target) return;
    const rows = target.workspaceId
      ? await db.meetings.where('workspaceId').equals(target.workspaceId).toArray()
      : [target];
    const ts = now();
    for (const change of trackModeChanges(rows, target, mode)) {
      await db.meetings.update(change.id, { trackMode: change.trackMode, updatedAt: ts });
    }
  });
}
