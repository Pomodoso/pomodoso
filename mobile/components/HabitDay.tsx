// The day at the top of Habits and in Home's habit section: "2 of 4 done",
// the streak of days with every habit met, and the week as circles that fill
// slice by slice as habits are met (a full circle with a check once a day is
// complete). The numbers come from @pomodoso/types' habit-week; the drawing is
// kept in step with the extension's popup/HabitDay.tsx.

import { Ionicons } from '@expo/vector-icons';
import {
  habitDayProgress,
  habitDayState,
  weekOf,
  type HabitDayRules,
  type HabitDayState,
  type HabitLogOf,
} from '@pomodoso/types';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { colors } from '@/constants/theme';

const WEEK_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;

/**
 * Ids just met keep their place for a moment, so the tick shows where it was
 * tapped before the row moves down to Done. Each id has its own timer, so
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
      setSettling(s => new Set(s).add(id));
      timers.current.set(id, setTimeout(() => {
        timers.current.delete(id);
        setSettling(s => {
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
export function DayCircle({ due, met, state, isToday, size }: { due: number; met: number; state: HabitDayState; isToday: boolean; size: number }): React.JSX.Element {
  const ring = isToday ? (size >= 28 ? 2.5 : 2) : 0;
  const r = size / 2 - (isToday ? ring + (size >= 28 ? 2 : 1) : 0);
  const c = size / 2;
  const grey = colors.border;
  const green = colors.success;
  const showTick = state === 'complete' && !isToday;
  const slices = state === 'partial' || (isToday && due > 0 && met > 0);
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {isToday ? <Circle cx={c} cy={c} r={size / 2 - ring / 2} fill="none" stroke={colors.text} strokeWidth={ring - 1} /> : null}
      <Circle cx={c} cy={c} r={r} fill={showTick ? green : grey} opacity={state === 'future' ? 0.45 : 1} />
      {slices && due > 1
        ? Array.from({ length: due }, (_, i) => (
            <Path key={i} d={wedge(c, c, r, i / due, (i + 1) / due)} fill={i < met ? green : grey} stroke={colors.surface} strokeWidth={1.5} />
          ))
        : null}
      {slices && due === 1 ? <Circle cx={c} cy={c} r={r} fill={green} /> : null}
      {showTick ? (
        <Path
          d={`M${c - r * 0.38},${c + r * 0.02} L${c - r * 0.1},${c + r * 0.3} L${c + r * 0.4},${c - r * 0.28}`}
          fill="none"
          stroke="#fff"
          strokeWidth={Math.max(1.6, size / 14)}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </Svg>
  );
}

export function HabitWeek({ habits, logOf, today, weekStart, size = 34 }: { habits: readonly HabitDayRules[]; logOf: HabitLogOf; today: string; weekStart: number; size?: number }): React.JSX.Element {
  return (
    <View style={styles.week}>
      {weekOf(today, weekStart).map((date, i) => {
        const p = habitDayProgress(habits, logOf, date);
        const state = habitDayState(p, today);
        const isToday = date === today;
        const label = state === 'future' ? 'not yet' : p.due === 0 ? 'nothing due' : `${p.met} of ${p.due} done`;
        return (
          <View key={date} style={styles.day} accessible accessibilityLabel={`${date}: ${label}`}>
            <Text style={[styles.dayLetter, isToday && styles.dayLetterToday]} maxFontSizeMultiplier={1.4}>{WEEK_LETTERS[(i + weekStart) % 7]}</Text>
            <DayCircle due={p.due} met={p.met} state={state} isToday={isToday} size={size} />
          </View>
        );
      })}
    </View>
  );
}

/** The streak, when there is one: 🔥 12 days. */
export function HabitStreak({ days, compact = false }: { days: number; compact?: boolean }): React.JSX.Element | null {
  if (days <= 0) return null;
  if (compact) return <Text style={styles.streakCompact} accessibilityLabel={`Streak: ${days} ${days === 1 ? 'day' : 'days'}`}>🔥 {days}</Text>;
  return (
    <View style={{ alignItems: 'flex-end' }}>
      <Text style={styles.streakDays}>🔥 {days} {days === 1 ? 'day' : 'days'}</Text>
      <Text style={styles.streakLabel}>Streak</Text>
    </View>
  );
}

/** Habits tab: the day card. */
export function HabitDayCard({ habits, logOf, today, weekStart, streak }: { habits: readonly HabitDayRules[]; logOf: HabitLogOf; today: string; weekStart: number; /** perfectDayStreak, worked out (and kept) by the screen. */ streak: number }): React.JSX.Element {
  const p = habitDayProgress(habits, logOf, today);
  const dateLabel = new Date(`${today}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>Today</Text>
          <Text style={styles.cardSub}>{dateLabel} · {p.due === 0 ? 'nothing due' : `${p.met} of ${p.due} done`}</Text>
        </View>
        <HabitStreak days={streak} />
      </View>
      <HabitWeek habits={habits} logOf={logOf} today={today} weekStart={weekStart} />
    </View>
  );
}

/** "▾ Done (3)": a folding group inside the habit list (Done, Challenges). */
export function DoneToggle({ count, open, onToggle, label = 'Done', note }: { count: number; open: boolean; onToggle: () => void; label?: string; note?: string | undefined }): React.JSX.Element {
  return (
    <Pressable style={styles.doneToggle} onPress={onToggle} hitSlop={6} accessibilityRole="button" accessibilityLabel={`${label} (${count})${note ? `, ${note}` : ''}`} accessibilityState={{ expanded: open }}>
      <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={12} color={colors.textTertiary} />
      <Text style={styles.doneToggleText}>{label} ({count})</Text>
      {note ? <Text style={styles.doneToggleNote}>· {note}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  week: { flexDirection: 'row', justifyContent: 'space-between' },
  day: { alignItems: 'center', gap: 5, flex: 1 },
  dayLetter: { fontSize: 11, fontWeight: '500', color: colors.textTertiary },
  dayLetterToday: { fontWeight: '700', color: colors.text },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 16,
    gap: 14,
    marginBottom: 16,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  cardTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  cardSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  streakDays: { fontSize: 17, fontWeight: '700', color: colors.text },
  streakLabel: { fontSize: 12, color: colors.textSecondary },
  streakCompact: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  doneToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 10, marginTop: 4 },
  doneToggleNote: { fontSize: 11, fontWeight: '700', color: colors.warning },
  doneToggleText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', color: colors.textTertiary },
});
