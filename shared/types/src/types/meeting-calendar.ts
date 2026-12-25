// Calendar meetings on any day: which day one belongs to, what to ask Google
// for, and what an import may write or delete. Both clients import Google events
// themselves, so the rules live here once.

import { shiftDay } from './habit-week.ts';

export type CalendarTrackMode = 'once' | 'always' | 'off';

/** The parts of a stored meeting these rules read, in either client's shape. */
export interface StoredMeeting {
  id: string;
  workspaceId?: string | null | undefined;
  googleEventId?: string | null | undefined;
  recurringEventId?: string | null | undefined;
  title: string;
  /** ISO datetime, or a bare YYYY-MM-DD for an all-day event. */
  time: string;
  durationMinutes: number;
  description?: string | null | undefined;
  trackMode: CalendarTrackMode;
  logged: boolean;
  loggedMinutes?: number | null | undefined;
  notes: string;
  projectId: string | null;
  calendarId?: string | null | undefined;
  calendarName?: string | null | undefined;
  calendarColor?: string | null | undefined;
  deletedAt?: string | null | undefined;
}

// ─── Days ─────────────────────────────────────────────────────────────────────

export function isAllDayMeetingTime(time: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(time);
}

/** YYYY-MM-DD of an instant in `timeZone` (the device's when omitted). */
function dayOfInstant(at: Date, timeZone?: string): string {
  return at.toLocaleDateString('en-CA', timeZone ? { timeZone } : undefined);
}

/** The calendar day a meeting is listed on. An all-day event's date is that
 *  day everywhere: it is never read as UTC midnight. */
export function meetingDay(time: string, timeZone?: string): string {
  return isAllDayMeetingTime(time) ? time : dayOfInstant(new Date(time), timeZone);
}

/** Milliseconds for ordering and comparing meeting times. */
export function meetingMs(time: string): number {
  return Date.parse(isAllDayMeetingTime(time) ? `${time}T00:00:00Z` : time);
}

/** Whether it is over. An all-day event lasts until its last day has passed. */
export function meetingEnded(m: { time: string; durationMinutes: number }, now: Date, timeZone?: string): boolean {
  if (isAllDayMeetingTime(m.time)) {
    const days = Math.max(1, Math.round(m.durationMinutes / 1440));
    return shiftDay(m.time, days) <= dayOfInstant(now, timeZone);
  }
  return meetingMs(m.time) + m.durationMinutes * 60_000 < now.getTime();
}

/** The first instant of `day` in `timeZone`, with that day's own UTC offset. */
export function zonedDayStart(day: string, timeZone?: string): Date {
  if (!timeZone) {
    const [y, m, d] = day.split('-').map(Number) as [number, number, number];
    return new Date(y, m - 1, d);
  }
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const offsetAt = (ms: number): number => {
    const p: Record<string, number> = {};
    for (const part of format.formatToParts(new Date(ms))) p[part.type] = Number(part.value);
    return Date.UTC(p['year']!, p['month']! - 1, p['day']!, p['hour']!, p['minute']!, p['second']!) - ms;
  };
  const utc = Date.parse(`${day}T00:00:00Z`);
  // The offsets on either side of a clock change; the earliest instant that
  // lands on `day` is its start (some zones skip or repeat midnight).
  const candidates = [utc - offsetAt(utc - 86_400_000), utc - offsetAt(utc + 86_400_000)].sort((a, b) => a - b);
  const start = candidates.find(ms => dayOfInstant(new Date(ms), timeZone) === day) ?? candidates[1]!;
  return new Date(start);
}

/** Google's timeMin/timeMax for the days [from, to). */
export function calendarRange(from: string, to: string, timeZone?: string): { timeMin: string; timeMax: string } {
  return { timeMin: zonedDayStart(from, timeZone).toISOString(), timeMax: zonedDayStart(to, timeZone).toISOString() };
}

// ─── Lists ────────────────────────────────────────────────────────────────────

/** Time, notes or a project: the user's own data, which an import never deletes. */
export function meetingHasUserData(m: StoredMeeting): boolean {
  return m.logged || (m.loggedMinutes ?? 0) > 0 || m.notes.trim() !== '' || m.projectId !== null;
}

function sameEventKey(m: StoredMeeting): string {
  return m.googleEventId ? `${m.workspaceId ?? ''} ${m.googleEventId}` : m.id;
}

function preference(m: StoredMeeting): number {
  return (m.logged ? 8 : 0) + (m.notes.trim() ? 4 : 0) + (m.projectId ? 2 : 0) + (m.trackMode !== 'off' ? 1 : 0);
}

/** One row per Google event and workspace. Two devices that imported the same
 *  event before syncing hold a row each; show the one the user has used. */
export function dedupeMeetings<T extends StoredMeeting>(rows: readonly T[]): T[] {
  const byEvent = new Map<string, T>();
  for (const row of rows) {
    const key = sameEventKey(row);
    const kept = byEvent.get(key);
    if (!kept || preference(row) > preference(kept) || (preference(row) === preference(kept) && row.id < kept.id)) {
      byEvent.set(key, row);
    }
  }
  return [...byEvent.values()];
}

/** This device's calendar connections, by workspace id. */
export type CalendarSelections = Readonly<Record<string, { selectedCalendarIds: readonly string[] } | undefined>>;

/**
 * Which calendars returned each event of one workspace, as this device last
 * heard. A row keeps the `calendarId` it was filed under (rewriting it would
 * ping-pong between devices), so this is how an event that a selected calendar
 * also holds is known. Device-local: never synced or backed up.
 */
export type SeenEvents = Readonly<Record<string, { day: string; calendarIds: readonly string[] }>>;

/** Stored under this settings key, by workspace id. */
export const SEEN_EVENTS_KEY = 'calendar_seen_events';

const SEEN_MAX = 3000;

/**
 * `seen` after importing the days [from, to). Nothing is forgotten for being
 * deselected or old: a week still cached as fresh isn't asked for again, and
 * `shownBySelection` checks the selection as it is now. Only the count is
 * bounded, dropping the oldest days, never what was just heard.
 */
export function recordSeenEvents(
  seen: SeenEvents,
  input: { calendars: readonly FetchedCalendar[]; from: string; to: string; timeZone?: string | undefined },
): SeenEvents {
  const { calendars, from, to, timeZone } = input;
  const answered = new Set(calendars.filter(c => !c.failed).map(c => c.id));
  const next = new Map<string, { day: string; calendarIds: Set<string> }>();
  for (const [id, entry] of Object.entries(seen)) {
    const inRange = entry.day >= from && entry.day < to;
    // In the range, what an answered calendar holds is replaced by its answer.
    const calendarIds = entry.calendarIds.filter(c => !(inRange && answered.has(c)));
    next.set(id, { day: entry.day, calendarIds: new Set(calendarIds) });
  }
  const heard = new Set<string>();
  for (const calendar of calendars) {
    for (const item of calendar.events) {
      const time = item.start?.dateTime ?? item.start?.date;
      if (item.status === 'cancelled' || !time) continue;
      const day = meetingDay(time, timeZone);
      const calendarIds = next.get(item.id)?.calendarIds ?? new Set<string>();
      next.set(item.id, { day, calendarIds: calendarIds.add(calendar.id) });
      heard.add(item.id);
    }
  }
  return Object.fromEntries(
    [...next]
      .filter(([, e]) => e.calendarIds.size > 0)
      .sort((a, b) => Number(heard.has(b[0])) - Number(heard.has(a[0])) || b[1].day.localeCompare(a[1].day) || a[0].localeCompare(b[0]))
      .slice(0, Math.max(SEEN_MAX, heard.size))
      .map(([id, e]) => [id, { day: e.day, calendarIds: [...e.calendarIds].sort() }]),
  );
}

/**
 * Whether a meeting is listed on this device. Deselecting a calendar hides its
 * untouched meetings without deleting them: another device may still select it.
 * Display only, nothing is written.
 */
export function shownBySelection(
  m: StoredMeeting,
  selections: CalendarSelections,
  seen: Readonly<Record<string, SeenEvents | undefined>> = {},
): boolean {
  const selected = selections[m.workspaceId ?? '']?.selectedCalendarIds;
  if (!selected || !m.googleEventId || !m.calendarId) return true;
  return selected.includes(m.calendarId)
    || !!seen[m.workspaceId ?? '']?.[m.googleEventId]?.calendarIds.some(c => selected.includes(c))
    || meetingHasUserData(m) || m.trackMode !== 'off';
}

// ─── Recurring series ─────────────────────────────────────────────────────────

/** A new occurrence is tracked when the latest one before it is "always".
 *  "Once" speaks for that occurrence only, so it doesn't interrupt the series. */
export function inheritedTrackMode(
  rows: readonly StoredMeeting[],
  occurrence: { recurringEventId?: string | undefined; time: string },
): CalendarTrackMode {
  if (!occurrence.recurringEventId) return 'off';
  const start = meetingMs(occurrence.time);
  let latest: StoredMeeting | undefined;
  for (const m of rows) {
    if (m.deletedAt || m.trackMode === 'once' || m.recurringEventId !== occurrence.recurringEventId || !(meetingMs(m.time) < start)) continue;
    if (!latest || meetingMs(m.time) > meetingMs(latest.time)) latest = m;
  }
  return latest?.trackMode === 'always' ? 'always' : 'off';
}

/**
 * Every row a tracking change writes: the meeting (and its duplicates), and,
 * when "always" is set or removed, the other occurrences already imported in
 * the same workspace. Later ones follow, except those the user set to "once".
 * Earlier ones are only touched on removal: their "always" becomes "once", so
 * they stay tracked but no longer pass it on to the next occurrence.
 */
export function trackModeChanges(
  rows: readonly StoredMeeting[],
  target: StoredMeeting,
  mode: CalendarTrackMode,
): { id: string; trackMode: CalendarTrackMode }[] {
  const key = sameEventKey(target);
  const changes = [{ id: target.id, trackMode: mode }];
  const cascade = !!target.recurringEventId && (mode === 'always' || target.trackMode === 'always');
  for (const m of rows) {
    if (m.id === target.id || m.deletedAt) continue;
    if (sameEventKey(m) === key) {
      changes.push({ id: m.id, trackMode: mode });
    } else if (cascade && m.recurringEventId === target.recurringEventId && m.workspaceId === target.workspaceId) {
      const at = meetingMs(m.time) - meetingMs(target.time);
      if (at > 0 && m.trackMode !== 'once') {
        const next = mode === 'always' ? 'always' : 'off';
        if (m.trackMode !== next) changes.push({ id: m.id, trackMode: next });
      } else if (at < 0 && mode !== 'always' && m.trackMode === 'always') {
        changes.push({ id: m.id, trackMode: 'once' });
      }
    }
  }
  return changes;
}

// ─── Import ───────────────────────────────────────────────────────────────────

export interface GoogleCalendarEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  recurringEventId?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

/** What Google answered for one selected calendar. */
export interface FetchedCalendar {
  id: string;
  /** From the calendar list; absent when it couldn't be resolved. */
  name?: string | undefined;
  color?: string | undefined;
  events: GoogleCalendarEvent[];
  /** Some page didn't arrive: nothing of this calendar may be deleted. */
  failed: boolean;
}

/** The fields an import owns. Everything else on a row is the user's. */
export interface ImportedMeetingFields {
  title: string;
  time: string;
  durationMinutes: number;
  description: string;
  recurringEventId?: string;
  calendarId: string;
  calendarName?: string;
  calendarColor?: string;
}

export interface MeetingImportPlan {
  inserts: (ImportedMeetingFields & { googleEventId: string; trackMode: CalendarTrackMode })[];
  /** Only rows whose data changed; an update also revives a deleted row. */
  updates: { id: string; fields: ImportedMeetingFields }[];
  deletes: string[];
}

function differs(row: StoredMeeting, next: ImportedMeetingFields): boolean {
  return !!row.deletedAt
    || row.title !== next.title
    // Sync hands the same instant back in another offset.
    || isAllDayMeetingTime(row.time) !== isAllDayMeetingTime(next.time)
    || meetingMs(row.time) !== meetingMs(next.time)
    || row.durationMinutes !== next.durationMinutes
    || (row.description ?? '') !== next.description
    || row.calendarId !== next.calendarId
    || (next.recurringEventId !== undefined && row.recurringEventId !== next.recurringEventId)
    || (next.calendarName !== undefined && row.calendarName !== next.calendarName)
    || (next.calendarColor !== undefined && row.calendarColor !== next.calendarColor);
}

/**
 * What importing the days [from, to) of one workspace writes. `rows` are that
 * workspace's meetings, deleted ones included.
 */
export function planMeetingImport(input: {
  rows: readonly StoredMeeting[];
  calendars: readonly FetchedCalendar[];
  from: string;
  to: string;
  timeZone?: string | undefined;
}): MeetingImportPlan {
  const { rows, calendars, from, to, timeZone } = input;
  const plan: MeetingImportPlan = { inserts: [], updates: [], deletes: [] };

  // The same event shows up in every calendar it was shared to: one copy each.
  const incoming = new Map<string, ImportedMeetingFields[]>();
  for (const calendar of calendars) {
    for (const item of calendar.events) {
      const time = item.start?.dateTime ?? item.start?.date;
      if (item.status === 'cancelled' || !time) continue;
      const end = item.end?.dateTime ?? item.end?.date ?? time;
      const copy: ImportedMeetingFields = {
        title: item.summary ?? '(no title)',
        time,
        durationMinutes: Math.round((meetingMs(end) - meetingMs(time)) / 60_000),
        description: item.description ?? '',
        ...(item.recurringEventId ? { recurringEventId: item.recurringEventId } : {}),
        calendarId: calendar.id,
        // Left out when unresolved, so a good cached name isn't overwritten.
        ...(calendar.name !== undefined ? { calendarName: calendar.name } : {}),
        ...(calendar.color ? { calendarColor: calendar.color } : {}),
      };
      const copies = incoming.get(item.id);
      if (copies) copies.push(copy);
      else incoming.set(item.id, [copy]);
    }
  }
  // Only these can speak for their rows: another device may select others.
  const answered = new Set(calendars.filter(c => !c.failed).map(c => c.id));

  const byEvent = new Map<string, StoredMeeting[]>();
  for (const row of rows) {
    if (!row.googleEventId) continue;
    const list = byEvent.get(row.googleEventId);
    if (list) list.push(row);
    else byEvent.set(row.googleEventId, [row]);
  }

  /** What this import says about a stored row. */
  const fieldsFor = (row: StoredMeeting, copies: ImportedMeetingFields[]): ImportedMeetingFields => {
    const own = copies.find(c => c.calendarId === row.calendarId);
    if (own) return own;
    const first = copies[0]!;
    if (row.deletedAt || !row.calendarId || answered.has(row.calendarId)) return first;
    // Its calendar wasn't heard from: another copy (maybe one with fewer
    // details) may move it, but not rename it or take it over.
    return {
      title: row.title,
      description: row.description ?? '',
      calendarId: row.calendarId,
      time: first.time,
      durationMinutes: first.durationMinutes,
      ...(first.recurringEventId ? { recurringEventId: first.recurringEventId } : {}),
    };
  };

  // Oldest first, so an occurrence can inherit from one inserted just before.
  const series: StoredMeeting[] = [...rows];
  const ordered = [...incoming].sort((a, b) => meetingMs(a[1][0]!.time) - meetingMs(b[1][0]!.time));
  for (const [googleEventId, copies] of ordered) {
    const matches = byEvent.get(googleEventId) ?? [];
    const live = matches.filter(m => !m.deletedAt);
    const targets = live.length ? live : matches.slice(0, 1);
    if (targets.length) {
      for (const row of targets) {
        const fields = fieldsFor(row, copies);
        if (differs(row, fields)) plan.updates.push({ id: row.id, fields });
      }
      continue;
    }
    const fields = copies[0]!;
    const trackMode = inheritedTrackMode(series, fields);
    plan.inserts.push({ ...fields, googleEventId, trackMode });
    series.push({ ...fields, id: googleEventId, trackMode, logged: false, notes: '', projectId: null });
  }

  for (const m of rows) {
    if (m.deletedAt || !m.googleEventId || incoming.has(m.googleEventId) || meetingHasUserData(m)) continue;
    // A deletion syncs, so only the calendar it came from can remove it: a
    // calendar not asked for, failed or unknown leaves the row alone.
    if (!m.calendarId || !answered.has(m.calendarId)) continue;
    const day = meetingDay(m.time, timeZone);
    if (day >= from && day < to) plan.deletes.push(m.id);
  }

  return plan;
}

// ─── Merged workspaces ────────────────────────────────────────────────────────

interface MergeableWorkspace {
  id: string;
  name: string;
  createdAt: string;
  deletedAt?: string | null | undefined;
}

// The two instants compared below can come from different clocks: a pulled
// row's createdAt is the server's, deletedAt the merging device's. Without some
// slack a device running slightly behind would reject real merges.
const CLOCK_SKEW_MS = 60_000;

/** The living workspace that took over `wsId` when same-named ones were merged
 *  (the smallest id, as in the merge itself). Null when `wsId` is alive, or
 *  nothing took its place: a merge needs both, so one created after `wsId` was
 *  deleted is a new workspace, not its successor. */
export function workspaceSuccessor(workspaces: readonly MergeableWorkspace[], wsId: string): string | null {
  const gone = workspaces.find(w => w.id === wsId);
  if (!gone?.deletedAt) return null;
  const key = gone.name.trim().toLowerCase();
  const deletedAt = Date.parse(gone.deletedAt);
  const living = workspaces
    .filter(w => !w.deletedAt && w.name.trim().toLowerCase() === key && Date.parse(w.createdAt) <= deletedAt + CLOCK_SKEW_MS)
    .map(w => w.id);
  return living.sort((a, b) => a.localeCompare(b))[0] ?? null;
}

/**
 * Moves one workspace's entry in each `Record<wsId, …>` of calendar settings.
 * A destination with its own connection keeps everything of its own, so one
 * account's calendar list is never paired with another's connection.
 */
export function moveCalendarRecords<K extends string>(
  records: Readonly<Record<K, Readonly<Record<string, unknown>>>>,
  connectionsKey: NoInfer<K>,
  from: string,
  to: string,
): Record<K, Record<string, unknown>> {
  const destinationWins = records[connectionsKey][to] !== undefined;
  const moved = {} as Record<K, Record<string, unknown>>;
  for (const key of Object.keys(records) as K[]) {
    const { [from]: source, ...rest } = records[key];
    moved[key] = source === undefined || destinationWins ? rest : { ...rest, [to]: source };
  }
  return moved;
}

// ─── Request cache ────────────────────────────────────────────────────────────

/** `dropped`: nobody wanted the answer any more, or the connection changed. */
export type ImportResult = 'done' | 'failed' | 'dropped';

/**
 * Keeps one range from being asked for on every tap: a request in flight is
 * shared, and a complete answer is good for `ttlMs`. The request is wanted
 * while any of its callers still is (`isCurrent`), and a caller who is gets one
 * more go if the answer was dropped before it joined.
 */
export function createImportCache(ttlMs: number, now: () => number = Date.now) {
  const inFlight = new Map<string, { request: Promise<ImportResult>; waiters: (() => boolean)[] }>();
  const fresh = new Map<string, number>();
  return async function load(
    keyOf: () => string | Promise<string>,
    run: (isWanted: () => boolean) => Promise<ImportResult>,
    { force = false, isCurrent = () => true, retry = true }: { force?: boolean; isCurrent?: () => boolean; retry?: boolean } = {},
  ): Promise<ImportResult> {
    const key = await keyOf();
    let pending = inFlight.get(key);
    if (!pending) {
      if (!force && now() - (fresh.get(key) ?? -Infinity) < ttlMs) return 'done';
      const waiters: (() => boolean)[] = [];
      const request = Promise.resolve()
        .then(() => run(() => waiters.some(wanted => wanted())))
        .then(result => {
          if (result === 'done') fresh.set(key, now());
          return result;
        })
        .finally(() => inFlight.delete(key));
      pending = { request, waiters };
      inFlight.set(key, pending);
    }
    pending.waiters.push(isCurrent);
    return pending.request.then(result =>
      result === 'dropped' && retry && isCurrent() ? load(keyOf, run, { isCurrent, retry: false }) : result,
    );
  };
}

// ─── Labels ───────────────────────────────────────────────────────────────────

/** "Thursday, January 15" for a YYYY-MM-DD, whatever the device's time zone. */
export function dayLabel(
  day: string,
  options: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' },
): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}
