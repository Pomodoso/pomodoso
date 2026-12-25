import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useLargeText } from '@/hooks/useLargeText';
import { DAY_NAMES, daysSummary } from '@/constants/habitDays';
import { colors } from '@/constants/theme';

import { HabitClockBar } from './HabitClockBar';
import { HabitControl } from './HabitControl';

interface HabitRowProps {
  icon: ComponentProps<typeof Ionicons>['name'];
  name: string;
  streakLabel: string;
  days: number[];
  kind: 'boolean' | 'counter';
  done: boolean;
  count: number;
  goal: number | null;
  timeUnit?: boolean;
  unitAmount?: number | null;
  /** Ended habits: shown with their history, nothing to tick. */
  readOnly?: boolean;
  /** Shown under the name instead of the streak, e.g. "Ended Nov 3". */
  note?: string | undefined;
  /** Timer habits: the ▶/⏸ and, while running, the clock under the habit. */
  clock?: { running: boolean; onPress: () => void } | undefined;
  weekFilled: boolean[]; // 7 entries, Monday..Sunday
  todayIndex: number;
  onPress?: () => void;
  /** Long-press: picks the row up to move it (ReorderableSection). */
  onLongPress?: () => void;
  onToggle: () => void;
  onIncrement: (delta: number) => void;
  /** A challenge waiting on a missed day: the control is locked until it's answered. */
  paused?: boolean;
}

export function HabitRow({
  icon,
  name,
  streakLabel,
  days,
  kind,
  done,
  count,
  goal,
  timeUnit = false,
  unitAmount,
  readOnly = false,
  note,
  clock,
  weekFilled,
  todayIndex,
  onPress,
  onLongPress,
  onToggle,
  onIncrement,
  paused = false,
}: HabitRowProps) {
  const schedule = daysSummary(days);
  const largeText = useLargeText();

  return (
    <View style={[styles.card, paused && styles.cardPaused, readOnly && styles.cardReadOnly]}>
      <View style={[styles.top, largeText && styles.topLarge]}>
        <View style={[styles.icon, !done && styles.iconPending]}>
          <Ionicons name={icon} size={19} color={done ? colors.success : colors.textTertiary} />
        </View>
        <Pressable accessibilityRole="button" style={[styles.nameBlock, largeText && styles.nameBlockLarge]} onPress={onPress} onLongPress={onLongPress} disabled={!onPress && !onLongPress}>
          <Text style={styles.name}>{name}</Text>
          {paused ? (
            <Text style={styles.paused}>⚠ Challenge paused</Text>
          ) : (
            (() => {
              const line = [note ?? streakLabel, schedule].filter(Boolean).join(' · ');
              return line ? <Text style={styles.streak}>{line}</Text> : null;
            })()
          )}
        </Pressable>
        {!readOnly && (
          <HabitControl
            name={name}
            kind={kind}
            done={done}
            count={count}
            goal={goal}
            timeUnit={timeUnit}
            unitAmount={unitAmount}
            onToggle={onToggle}
            onIncrement={onIncrement}
            disabled={paused}
            clock={clock}
          />
        )}
      </View>
      {clock?.running && !readOnly && <HabitClockBar total={count} goal={goal ?? 0} onStop={clock.onPress} />}
      <View style={styles.week} accessible accessibilityLabel={weekSummary(name, weekFilled)}>
        {weekFilled.map((filled, i) => (
          <View
            key={i}
            style={[
              styles.day,
              filled && styles.dayFilled,
              i === todayIndex && styles.dayToday,
            ]}
          />
        ))}
      </View>
    </View>
  );
}

/** What the seven squares show by colour alone. */
function weekSummary(name: string, filled: boolean[]): string {
  const done = DAY_NAMES.filter((_, i) => filled[i]);
  return `${name}, this week: ${done.length > 0 ? `done ${done.join(', ')}` : 'nothing done'}`;
}

const styles = StyleSheet.create({
  cardPaused: { backgroundColor: colors.warningSoft },
  cardReadOnly: { opacity: 0.7 },
  paused: { fontSize: 12.5, fontWeight: '600', color: colors.warning, marginTop: 2 },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
  },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: colors.successSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconPending: { backgroundColor: colors.bg },
  nameBlock: { flex: 1, minWidth: 0 },
  // The control goes under the name, which would otherwise wrap letter by letter.
  topLarge: { flexWrap: 'wrap' },
  nameBlockLarge: { flexBasis: '70%' },
  name: { fontSize: 15, fontWeight: '600', color: colors.text },
  streak: { fontSize: 11.5, color: colors.textTertiary, marginTop: 2 },
  week: { flexDirection: 'row', gap: 5, marginTop: 10 },
  day: { flex: 1, height: 22, borderRadius: 5, backgroundColor: colors.border },
  dayFilled: { backgroundColor: colors.success },
  dayToday: { borderWidth: 2, borderColor: colors.accentSoft },
});
