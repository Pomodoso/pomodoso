// The Schedule tab's week: the strip that picks a day, and the on-demand
// import of the week being looked at.
import { useCallback, useEffect, useRef, useState } from 'react';
import { dayLabel, shiftDay, weekOf } from '@pomodoso/types';
import { syncWeekMeetings } from '../calendarSync';

// The week last asked for: an answer for any other one is dropped.
let viewedWeek = '';

export function useWeekImport(weekFrom: string, wsIds: readonly string[], timezone: string) {
  const [status, setStatus] = useState<{ key: string; state: 'loading' | 'error' | 'done' }>({ key: '', state: 'done' });
  const ids = wsIds.join(',');
  const key = `${ids}|${weekFrom}|${timezone}`;

  const load = useCallback((force: boolean) => {
    viewedWeek = key;
    if (!ids) return;
    setStatus({ key, state: 'loading' });
    void syncWeekMeetings(ids.split(','), timezone, weekFrom, { force, isCurrent: () => viewedWeek === key })
      .then(ok => {
        if (viewedWeek === key) setStatus({ key, state: ok ? 'done' : 'error' });
      });
  }, [key, ids, timezone, weekFrom]);

  useEffect(() => load(false), [load]);

  return {
    loading: status.key === key && status.state === 'loading',
    failed: status.key === key && status.state === 'error',
    retry: () => load(true),
  };
}

const navButton: React.CSSProperties = {
  background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)',
  color: 'var(--color-text-muted)', cursor: 'pointer', fontSize: 12, padding: '2px 8px',
};

export function WeekStrip({ day, today, weekStart, markedDays, onSelectDay }: {
  day: string;
  today: string;
  weekStart: number;
  markedDays: ReadonlySet<string>;
  onSelectDay: (day: string) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  // Set by an arrow key, so focus follows the selection across weeks.
  const focusDay = useRef(false);
  useEffect(() => {
    if (!focusDay.current) return;
    focusDay.current = false;
    strip.current?.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)?.focus();
  }, [day]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    focusDay.current = true;
    onSelectDay(shiftDay(day, step));
  };

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
            {dayLabel(day, { month: 'long', year: 'numeric' })}
          </div>
          <div aria-live="polite" style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text)' }}>
            {day === today ? 'Today · ' : ''}{dayLabel(day)}
          </div>
        </div>
        {day !== today && <button onClick={() => onSelectDay(today)} style={{ ...navButton, fontWeight: 600 }}>Today</button>}
        <button onClick={() => onSelectDay(shiftDay(day, -7))} aria-label="Previous week" title="Previous week" style={navButton}>‹</button>
        <button onClick={() => onSelectDay(shiftDay(day, 7))} aria-label="Next week" title="Next week" style={navButton}>›</button>
      </div>
      <div ref={strip} role="group" aria-label="Days of the week" onKeyDown={onKeyDown} style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
        {weekOf(day, weekStart).map(date => {
          const selected = date === day;
          const isToday = date === today;
          const marked = markedDays.has(date);
          return (
            <button
              key={date}
              data-day={date}
              onClick={() => onSelectDay(date)}
              aria-pressed={selected}
              aria-current={isToday ? 'date' : undefined}
              aria-label={`${dayLabel(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}${isToday ? ', today' : ''}${marked ? ', has meetings' : ''}`}
              style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                padding: '5px 0 4px', cursor: 'pointer', borderRadius: 'var(--radius-md)',
                border: `1px solid ${selected || isToday ? 'var(--color-accent)' : 'var(--color-border)'}`,
                background: selected ? 'var(--color-accent)' : 'var(--color-surface)',
                color: selected ? '#fff' : isToday ? 'var(--color-accent)' : 'var(--color-text)',
              }}
            >
              <span style={{ fontSize: 10, opacity: 0.8 }}>{dayLabel(date, { weekday: 'short' })}</span>
              <span style={{ fontSize: 13, fontWeight: 700 }}>{Number(date.slice(8))}</span>
              <span aria-hidden="true" style={{ width: 4, height: 4, borderRadius: '50%', background: marked ? 'currentColor' : 'transparent' }} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
