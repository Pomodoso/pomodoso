import type { RecurrenceRule } from '@pomodoso/types';

// Mobile's one-line version of a schedule, for task rows. The full wording
// (formatRecurrenceLabel) stays in the editor and in the extension.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]!);
}

function frequency(rule: RecurrenceRule): string {
  const n = Math.max(1, Math.floor(rule.interval ?? 1));
  switch (rule.freq) {
    case 'daily':
      return n > 1 ? `Every ${n} days` : 'Every day';
    case 'weekly': {
      const days = [...(rule.weekdays ?? [])].sort((a, b) => a - b);
      const key = days.join('');
      const names = key === '12345' ? 'Weekdays' : key === '06' ? 'Weekends' : days.map(d => DAYS[d] ?? '').join(', ');
      if (n > 1) return [`Every ${n} weeks`, names].filter(Boolean).join(' · ');
      if (key === '0123456') return 'Every day';
      return names || 'Every week';
    }
    case 'monthly':
      return `${n > 1 ? `Every ${n} months` : 'Monthly'} · ${ordinal(rule.monthDay ?? 1)}`;
    case 'yearly':
      return `${n > 1 ? `Every ${n} years` : 'Yearly'} · ${MONTHS[(rule.yearMonth ?? 1) - 1] ?? ''} ${rule.yearDay ?? 1}`;
  }
}

/** "Weekdays · 9:30", "Every day". */
export function shortRecurrenceLabel(rule: RecurrenceRule): string {
  return [frequency(rule), rule.time?.replace(/^0/, '')].filter(Boolean).join(' · ');
}

/** "from yesterday", "from Fri, Dec 25"; the year only when it isn't this one. */
export function fromDayLabel(date: string, today: string): string {
  const day = new Date(`${date}T00:00:00`);
  const yesterday = new Date(`${today}T00:00:00`);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day.getTime() === yesterday.getTime()) return 'from yesterday';
  const year = date.slice(0, 4) === today.slice(0, 4) ? '' : `, ${day.getFullYear()}`;
  return `from ${DAYS[day.getDay()]}, ${MONTHS[day.getMonth()]} ${day.getDate()}${year}`;
}

/** A row in Today: the schedule, plus the day it was due when that isn't today. */
export function shortOccurrenceLabel(rule: RecurrenceRule, occurrence: string, today: string): string {
  const label = shortRecurrenceLabel(rule);
  return occurrence === today ? label : `${label} · ${fromDayLabel(occurrence, today)}`;
}
