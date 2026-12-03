// The day at the top of Habits and in Today's habit section: "2 of 4 done",
// the streak of days with every habit met, and the week as circles that fill
// slice by slice as habits are met (a full circle with a check once a day is
// complete). The numbers come from @pomodoso/types' habit-week, shared with
// mobile (mobile/components/HabitDay.tsx).

import { useEffect, useRef, useState } from 'react';
import {
  archivedHabitRules,
  habitDayProgress,
  habitDayState,
  weekOf,
  type HabitDayRules,
  type HabitLogOf,
} from '@pomodoso/types';
import type { HabitRow as HabitDef } from '../db';

const WEEK_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;

/** A timestamp's local day in `timezone`, or null when it can't be read. */
function localDayOfIso(iso: string | undefined, timezone: string): string | null {
  // An unreadable date would sort after every day and hide the habit: no limit instead.
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  try {
    return new Date(iso).toLocaleDateString('en-CA', { timeZone: timezone });
  } catch {
    return null;
  }
}

/**
 * The day rules of an extension habit; `createdOn` is its local creation day.
 * An archived one ends the day before it was archived (archivedHabitRules), so
 * past days keep counting it.
 */
export function habitDayRules(h: HabitDef, timezone: string): HabitDayRules {
  const rules: HabitDayRules = { id: h.id, kind: h.kind, goal: h.goal ?? null, days: h.days, createdOn: localDayOfIso(h.createdAt, timezone), endDate: h.endDate ?? null };
  return archivedHabitRules(rules, localDayOfIso(h.archivedAt, timezone));
}

/**
 * Ids just met keep their place for a moment, so the tick shows where it was
 * pressed before the row moves down to Done. Each id has its own timer, so
 * ticking down a list quickly moves every one of them in turn. Until `ready`
 * (the day's data has loaded) nothing counts as just met: what's already done
 * when the screen opens is simply under Done.
 */
export function useSettlingDone(doneIds: readonly string[], ready: boolean, ms = 650): Set<string> {
  const prev = useRef<Set<string> | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [settling, setSettling] = useState<Set<string>>(() => new Set());
  // doneIds' contents: a new array of the same ids is no change.
  const key = [...doneIds].sort().join(',');
  useEffect(() => {
    if (!ready) return;
    const now = new Set(key ? key.split(',') : []);
    const before = prev.current;
    prev.current = now;
    if (!before) return;
    for (const id of now) {
      if (before.has(id) || timers.current.has(id)) continue;
      setSettling((s) => new Set(s).add(id));
      timers.current.set(id, setTimeout(() => {
        timers.current.delete(id);
        setSettling((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        });
      }, ms));
    }
  }, [key, ready, ms]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending.values()) clearTimeout(t);
      pending.clear();
    };
  }, []);
  return settling;
}

function wedge(cx: number, cy: number, r: number, from: number, to: number): string {
  const a0 = (from - 0.25) * 2 * Math.PI;
  const a1 = (to - 0.25) * 2 * Math.PI;
  const large = to - from > 0.5 ? 1 : 0;
  return `M${cx},${cy} L${cx + r * Math.cos(a0)},${cy + r * Math.sin(a0)} A${r},${r} 0 ${large} 1 ${cx + r * Math.cos(a1)},${cy + r * Math.sin(a1)} Z`;
}

/** One day: grey until habits are met, a slice per habit due, green and ticked when all are. */
export function DayCircle({ due, met, state, isToday, size }: { due: number; met: number; state: ReturnType<typeof habitDayState>; isToday: boolean; size: number }) {
  // Today wears a ring, with a gap so the slices inside still read at small sizes.
  const ring = isToday ? (size >= 28 ? 2.5 : 2) : 0;
  const r = size / 2 - (isToday ? ring + (size >= 28 ? 2 : 1) : 0);
  const c = size / 2;
  const grey = 'var(--color-border)';
  const green = 'var(--color-success)';
  const showTick = state === 'complete' && !isToday;
  const slices = state === 'partial' || (isToday && due > 0 && met > 0);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" style={{ display: 'block' }}>
      {isToday ? <circle cx={c} cy={c} r={size / 2 - ring / 2} fill="none" stroke="var(--color-text)" strokeWidth={ring - 1} /> : null}
      <circle cx={c} cy={c} r={r} fill={showTick ? green : grey} opacity={state === 'future' ? 0.45 : 1} />
      {slices && due > 1
        ? Array.from({ length: due }, (_, i) => (
            <path key={i} d={wedge(c, c, r, i / due, (i + 1) / due)} fill={i < met ? green : grey} stroke="var(--color-surface)" strokeWidth={1.5} />
          ))
        : null}
      {slices && due === 1 ? <circle cx={c} cy={c} r={r} fill={green} /> : null}
      {showTick ? (
        <path d={`M${c - r * 0.38},${c + r * 0.02} L${c - r * 0.1},${c + r * 0.3} L${c + r * 0.4},${c - r * 0.28}`} fill="none" stroke="#fff" strokeWidth={Math.max(1.6, size / 14)} strokeLinecap="round" strokeLinejoin="round" />
      ) : null}
    </svg>
  );
}

export function HabitWeek({ habits, logOf, today, weekStart, size = 30 }: { habits: readonly HabitDayRules[]; logOf: HabitLogOf; today: string; weekStart: number; size?: number }) {
  const days = weekOf(today, weekStart);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
      {days.map((date, i) => {
        const p = habitDayProgress(habits, logOf, date);
        const state = habitDayState(p, today);
        const isToday = date === today;
        const label = WEEK_LETTERS[(i + weekStart) % 7];
        const title = state === 'future' ? date : p.due === 0 ? `${date}: nothing due` : `${date}: ${p.met} of ${p.due} done`;
        return (
          <div key={date} title={title} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 10, fontWeight: isToday ? 700 : 500, color: isToday ? 'var(--color-text)' : 'var(--color-text-faint)' }}>{label}</span>
            <DayCircle due={p.due} met={p.met} state={state} isToday={isToday} size={size} />
          </div>
        );
      })}
    </div>
  );
}

/** The streak, when there is one: 🔥 12 days. */
export function HabitStreak({ days, compact = false }: { days: number; compact?: boolean }) {
  if (days <= 0) return null;
  if (compact) {
    return <span title={`${days}-day streak: every habit done`} style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>🔥 {days}</span>;
  }
  return (
    <div style={{ textAlign: 'right', lineHeight: 1.2 }} title="Days in a row with every habit done">
      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text)', whiteSpace: 'nowrap' }}>🔥 {days} {days === 1 ? 'day' : 'days'}</div>
      <div style={{ fontSize: 10, color: 'var(--color-text-muted)' }}>Streak</div>
    </div>
  );
}

/** Habits tab: the day card. */
export function HabitDayCard({ habits, logOf, today, weekStart, streak }: { habits: readonly HabitDayRules[]; logOf: HabitLogOf; today: string; weekStart: number; /** perfectDayStreak, worked out (and kept) by the screen. */ streak: number }) {
  const p = habitDayProgress(habits, logOf, today);
  const dateLabel = new Date(`${today}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return (
    <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '12px 14px', marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text)' }}>Today</div>
          <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>
            {dateLabel} · {p.due === 0 ? 'nothing due' : `${p.met} of ${p.due} done`}
          </div>
        </div>
        <HabitStreak days={streak} />
      </div>
      <HabitWeek habits={habits} logOf={logOf} today={today} weekStart={weekStart} />
    </div>
  );
}

/** "▾ Done (3)": a folding group inside the habit list (Done, Challenges). */
export function DoneToggle({ count, open, onToggle, label = 'Done', note }: { count: number; open: boolean; onToggle: () => void; label?: string; note?: string | undefined }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'none', border: 'none', padding: '6px 2px 2px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)' }}
    >
      <span style={{ fontSize: 9, display: 'inline-block', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 120ms' }}>▶</span>
      {label} ({count})
      {note ? <span style={{ color: 'var(--color-warning)', fontWeight: 600 }}>· {note}</span> : null}
    </button>
  );
}
