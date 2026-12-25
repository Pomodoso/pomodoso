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

// ─── Recurring series ─────────────────────────────────────────────────────────

/** A new occurrence is tracked when the latest one before it is "always". */
export function inheritedTrackMode(
  rows: readonly StoredMeeting[],
  occurrence: { recurringEventId?: string | undefined; time: string },
): CalendarTrackMode {
  if (!occurrence.recurringEventId) return 'off';
  const start = meetingMs(occurrence.time);
  let latest: StoredMeeting | undefined;
  for (const m of rows) {
    if (m.deletedAt || m.recurringEventId !== occurrence.recurringEventId || !(meetingMs(m.time) < start)) continue;
    if (!latest || meetingMs(m.time) > meetingMs(latest.time)) latest = m;
  }
  return latest?.trackMode === 'always' ? 'always' : 'off';
}

/**
 * Every row a tracking change writes: the meeting (and its duplicates), and,
 * when "always" is set or removed, the later occurrences already imported in
 * the same workspace. Occurrences the user set to "once" keep it, and earlier
 * ones are never touched.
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
    } else if (
      cascade && m.recurringEventId === target.recurringEventId && m.workspaceId === target.workspaceId
      && meetingMs(m.time) > meetingMs(target.time) && m.trackMode !== 'once'
    ) {
      const next = mode === 'always' ? 'always' : 'off';
      if (m.trackMode !== next) changes.push({ id: m.id, trackMode: next });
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

  const incoming = new Map<string, ImportedMeetingFields>();
  for (const calendar of calendars) {
    for (const item of calendar.events) {
      const time = item.start?.dateTime ?? item.start?.date;
      // The same event shows up in every calendar it was shared to.
      if (item.status === 'cancelled' || !time || incoming.has(item.id)) continue;
      const end = item.end?.dateTime ?? item.end?.date ?? time;
      incoming.set(item.id, {
        title: item.summary ?? '(no title)',
        time,
        durationMinutes: Math.round((meetingMs(end) - meetingMs(time)) / 60_000),
        description: item.description ?? '',
        ...(item.recurringEventId ? { recurringEventId: item.recurringEventId } : {}),
        calendarId: calendar.id,
        // Left out when unresolved, so a good cached name isn't overwritten.
        ...(calendar.name !== undefined ? { calendarName: calendar.name } : {}),
        ...(calendar.color ? { calendarColor: calendar.color } : {}),
      });
    }
  }

  const byEvent = new Map<string, StoredMeeting[]>();
  for (const row of rows) {
    if (!row.googleEventId) continue;
    const list = byEvent.get(row.googleEventId);
    if (list) list.push(row);
    else byEvent.set(row.googleEventId, [row]);
  }

  // Oldest first, so an occurrence can inherit from one inserted just before.
  const series: StoredMeeting[] = [...rows];
  const ordered = [...incoming].sort((a, b) => meetingMs(a[1].time) - meetingMs(b[1].time));
  for (const [googleEventId, fields] of ordered) {
    const matches = byEvent.get(googleEventId) ?? [];
    const live = matches.filter(m => !m.deletedAt);
    const targets = live.length ? live : matches.slice(0, 1);
    if (targets.length) {
      for (const row of targets) {
        if (differs(row, fields)) plan.updates.push({ id: row.id, fields });
      }
      continue;
    }
    const trackMode = inheritedTrackMode(series, fields);
    plan.inserts.push({ ...fields, googleEventId, trackMode });
    series.push({ ...fields, id: googleEventId, trackMode, logged: false, notes: '', projectId: null });
  }

  const failed = new Set(calendars.filter(c => c.failed).map(c => c.id));
  for (const m of rows) {
    if (m.deletedAt || !m.googleEventId || incoming.has(m.googleEventId) || meetingHasUserData(m)) continue;
    // Which calendar an old row came from is unknown: any failure spares it.
    if (m.calendarId ? failed.has(m.calendarId) : failed.size > 0) continue;
    const day = meetingDay(m.time, timeZone);
    if (day >= from && day < to) plan.deletes.push(m.id);
  }

  return plan;
}

// ─── Request cache ────────────────────────────────────────────────────────────

/**
 * Keeps one range from being asked for on every tap: a request in flight is
 * shared, and a complete answer is good for `ttlMs`. `run` answers false when
 * it was partial or dropped, so the next call asks again.
 */
export function createImportCache(ttlMs: number, now: () => number = Date.now) {
  const inFlight = new Map<string, Promise<boolean>>();
  const fresh = new Map<string, number>();
  return function load(key: string, run: () => Promise<boolean>, force = false): Promise<boolean> {
    const pending = inFlight.get(key);
    if (pending) return pending;
    if (!force && now() - (fresh.get(key) ?? -Infinity) < ttlMs) return Promise.resolve(true);
    const request = run()
      .then(complete => {
        if (complete) fresh.set(key, now());
        return complete;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, request);
    return request;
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
