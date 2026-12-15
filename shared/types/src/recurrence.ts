import type { RecurrenceRule } from './types/index';
import type { BaseTaskStatus } from './types/task-status';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]!);
}

export function formatRecurrenceLabel(rule: RecurrenceRule): string {
  const n = Math.max(1, Math.floor(rule.interval ?? 1));
  const time = rule.time ? ` at ${rule.time}` : ' · All day';
  switch (rule.freq) {
    case 'daily':
      return (n > 1 ? `Every ${n} days` : 'Every day') + time;
    case 'weekly': {
      const days = (rule.weekdays ?? []).map(d => DAY_NAMES[d] ?? '').filter(Boolean).join(', ');
      if (n > 1) return `Every ${n} weeks${days ? ' on ' + days : ''}${time}`;
      return `Every ${days || 'week'}${time}`;
    }
    case 'monthly':
      return (n > 1
        ? `Every ${n} months on the ${ordinal(rule.monthDay ?? 1)}`
        : `Every ${ordinal(rule.monthDay ?? 1)} of the month`) + time;
    case 'yearly': {
      const month = MONTH_NAMES[(rule.yearMonth ?? 1) - 1] ?? '';
      return (n > 1
        ? `Every ${n} years on ${month} ${rule.yearDay ?? 1}`
        : `Every ${month} ${rule.yearDay ?? 1}`) + time;
    }
  }
}

function parseYmd(s: string): Date {
  return new Date(s + 'T00:00:00');
}
function toYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function dayBefore(date: string): string {
  const d = parseYmd(date);
  d.setDate(d.getDate() - 1);
  return toYmd(d);
}
function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}

// True if the rule has an occurrence on `date` (YYYY-MM-DD). Respects `interval`
// (every N units), counting periods from `startDate`.
export function shouldOccurOn(rule: RecurrenceRule, date: string): boolean {
  if (date < rule.startDate) return false;
  if (rule.endDate && date > rule.endDate) return false;

  const n = Math.max(1, Math.floor(rule.interval ?? 1));
  const d = parseYmd(date);
  const start = parseYmd(rule.startDate);

  switch (rule.freq) {
    case 'daily':
      return daysBetween(start, d) % n === 0;
    case 'weekly': {
      if (!(rule.weekdays ?? []).includes(d.getDay())) return false;
      if (n === 1) return true;
      // Week index relative to the start date's week (weeks anchored to Sunday).
      const startWeek = new Date(start);
      startWeek.setDate(start.getDate() - start.getDay());
      const dWeek = new Date(d);
      dWeek.setDate(d.getDate() - d.getDay());
      return Math.round(daysBetween(startWeek, dWeek) / 7) % n === 0;
    }
    case 'monthly': {
      if (d.getDate() !== (rule.monthDay ?? 1)) return false;
      if (n === 1) return true;
      const months =
        (d.getFullYear() - start.getFullYear()) * 12 + (d.getMonth() - start.getMonth());
      return months % n === 0;
    }
    case 'yearly': {
      if (!(d.getMonth() + 1 === (rule.yearMonth ?? 1) && d.getDate() === (rule.yearDay ?? 1)))
        return false;
      if (n === 1) return true;
      return (d.getFullYear() - start.getFullYear()) % n === 0;
    }
  }
}

// Occurs on `date` AND the scheduled time has already passed (all-day appears
// immediately). Shares the date logic with shouldOccurOn.
export function shouldBeInTodayNow(rule: RecurrenceRule, date: string): boolean {
  if (!shouldOccurOn(rule, date)) return false;
  if (rule.time) {
    const [hStr, mStr] = rule.time.split(':');
    const scheduledMinutes = parseInt(hStr ?? '0', 10) * 60 + parseInt(mStr ?? '0', 10);
    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    if (currentMinutes < scheduledMinutes) return false;
  }
  return true;
}

// Latest occurrence date on or before `date` (YYYY-MM-DD), or null if none
// exists in range. Walks backwards day-by-day, bounded by the rule's startDate.
export function lastOccurrenceOnOrBefore(rule: RecurrenceRule, date: string): string | null {
  if (date < rule.startDate) return null;
  const cursor = parseYmd(date);
  const start = parseYmd(rule.startDate);
  // The startDate bound normally stops the walk quickly; the iteration cap is a
  // safety valve so a misconfigured long-interval rule can't loop unbounded.
  for (let i = 0; i < 366 * 20 && cursor.getTime() >= start.getTime(); i++) {
    const ymd = toYmd(cursor);
    if (shouldOccurOn(rule, ymd)) return ymd;
    cursor.setDate(cursor.getDate() - 1);
  }
  return null;
}

// The occurrence a recurring task should currently represent in Today, or null
// if it shouldn't be shown. For carry-over tasks, a missed past occurrence is
// surfaced until it's completed — so the task appears even if the app wasn't
// opened on the exact occurrence day. Non-carry-over tasks only ever surface
// today's occurrence (after its scheduled time).
export function activeOccurrence(rule: RecurrenceRule, today: string): string | null {
  if (shouldBeInTodayNow(rule, today)) return today;
  if (rule.carryOver === false) return null;
  return lastOccurrenceOnOrBefore(rule, dayBefore(today));
}

// Editors omit defaults, and JSONB may reorder keys. Saving the same schedule
// must not discard the current resolution or reset completion history.
export function sameRecurrenceSchedule(a: RecurrenceRule, b: RecurrenceRule): boolean {
  const key = (r: RecurrenceRule) => JSON.stringify([
    r.freq, r.interval ?? 1, r.carryOver !== false, r.startDate, r.endDate, r.time,
    r.freq === 'weekly' ? [...(r.weekdays ?? [])].sort() : null,
    r.freq === 'monthly' ? r.monthDay ?? 1 : null,
    r.freq === 'yearly' ? [r.yearMonth ?? 1, r.yearDay ?? 1] : null,
  ]);
  return key(a) === key(b);
}

export type OccurrenceRow = { occurrence: string; resolved: 'done' | 'cancelled' | null };

export function recurringToday(rule: RecurrenceRule, completed: readonly string[], today: string): OccurrenceRow[] {
  const active = activeOccurrence(rule, today);
  const rows: OccurrenceRow[] = [];
  if (active && !completed.includes(active)) rows.push({ occurrence: active, resolved: null });
  const day = rule.resolutionDay;
  if (day?.date === today && Array.isArray(day.entries)) {
    for (const entry of day.entries) {
      if (!entry || entry.occurrence > today || rows.some(r => r.occurrence === entry.occurrence)) continue;
      if (entry.status === 'todo' && !completed.includes(entry.occurrence)) {
        rows.push({ occurrence: entry.occurrence, resolved: null });
      } else if ((entry.status === 'done' || entry.status === 'cancelled') && completed.includes(entry.occurrence)) {
        rows.push({ occurrence: entry.occurrence, resolved: entry.status });
      }
    }
  }
  // Legacy clients didn't record resolution time. Only today's own date is unambiguous.
  if (active === today && completed.includes(today) && !rows.some(r => r.occurrence === today)) {
    rows.push({ occurrence: today, resolved: 'done' });
  }
  return rows;
}

// A legacy template may itself be marked cancelled. Only the occurrence's
// own completion should mark the row resolved or disable play.
export function occurrenceStatus(status: BaseTaskStatus, resolved: OccurrenceRow['resolved']): BaseTaskStatus {
  return resolved ?? (status === 'done' || status === 'cancelled' ? 'todo' : status);
}

export function occurrenceLabel(rule: RecurrenceRule, occurrence: string, today: string): string {
  const frequency = formatRecurrenceLabel(rule);
  return occurrence === today ? frequency : `${frequency} · ${occurrence}`;
}

export function pendingFirst(a: OccurrenceRow, b: OccurrenceRow): number {
  return Number(!!a.resolved) - Number(!!b.resolved);
}

// Call against a fresh row inside the client's write transaction. Never let a
// stale picker or Undo resolve a different period or resurrect yesterday's row.
export function changeOccurrence(rule: RecurrenceRule, completed: readonly string[], today: string,
  occurrence: string, action: 'done' | 'cancelled' | 'undo') {
  const rows = recurringToday(rule, completed, today);
  const target = rows.find(row => row.occurrence === occurrence);
  if (!target || !!target.resolved !== (action === 'undo')) return null;
  const completedDates = action === 'undo' ? completed.filter(d => d !== occurrence) : [...completed, occurrence];
  const entries: NonNullable<RecurrenceRule['resolutionDay']>['entries'] = [];
  const active = activeOccurrence(rule, today);
  for (const row of rows) {
    const status = row === target ? (action === 'undo' ? null : action) : row.resolved;
    // Keep an explicitly reopened carry-over if a newer occurrence is already due.
    if (status || row.occurrence !== active) {
      entries.push({ occurrence: row.occurrence, status: status ?? 'todo' });
    }
  }
  const recurrence = { ...rule };
  if (entries.length) recurrence.resolutionDay = { date: today, entries };
  else delete recurrence.resolutionDay;
  return { recurrence, completedDates };
}
