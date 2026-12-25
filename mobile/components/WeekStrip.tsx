import { dayLabel, shiftDay, weekOf } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';
import { useLargeText } from '@/hooks/useLargeText';

/** The month, the selected day and its week, which picks the day. */
export function WeekStrip({ day, today, weekStart, markedDays, onSelectDay }: {
  day: string;
  today: string;
  weekStart: number;
  markedDays: ReadonlySet<string>;
  onSelectDay: (day: string) => void;
}): React.JSX.Element {
  const largeText = useLargeText();
  return (
    <View style={styles.wrap}>
      <View style={[styles.header, largeText && { flexWrap: 'wrap' }]}>
        <View style={[styles.heading, largeText && { flexBasis: '100%' }]}>
          <Text style={styles.month}>{dayLabel(day, { month: 'long', year: 'numeric' })}</Text>
          <Text style={styles.date}>{day === today ? 'Today · ' : ''}{dayLabel(day)}</Text>
        </View>
        {day !== today && (
          <Pressable style={styles.nav} onPress={() => onSelectDay(today)} hitSlop={6} accessibilityRole="button" accessibilityLabel="Go to today">
            <Text style={styles.navText}>Today</Text>
          </Pressable>
        )}
        <Pressable style={styles.nav} onPress={() => onSelectDay(shiftDay(day, -7))} hitSlop={6} accessibilityRole="button" accessibilityLabel="Previous week">
          <Ionicons name="chevron-back" size={14} color={colors.textSecondary} />
        </Pressable>
        <Pressable style={styles.nav} onPress={() => onSelectDay(shiftDay(day, 7))} hitSlop={6} accessibilityRole="button" accessibilityLabel="Next week">
          <Ionicons name="chevron-forward" size={14} color={colors.textSecondary} />
        </Pressable>
      </View>
      <View style={styles.days}>
        {weekOf(day, weekStart).map(date => {
          const selected = date === day;
          const isToday = date === today;
          const marked = markedDays.has(date);
          const tint = selected ? '#fff' : isToday ? colors.accent : colors.text;
          return (
            <Pressable
              key={date}
              style={[styles.day, isToday && styles.dayToday, selected && styles.daySelected]}
              onPress={() => onSelectDay(date)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${dayLabel(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}${isToday ? ', today' : ''}${marked ? ', has meetings' : ''}`}
            >
              <Text style={[styles.weekday, { color: tint }]} numberOfLines={1} maxFontSizeMultiplier={1.4}>{dayLabel(date, { weekday: 'short' })}</Text>
              <Text style={[styles.number, { color: tint }]} maxFontSizeMultiplier={1.4}>{Number(date.slice(8))}</Text>
              <View style={[styles.mark, marked && { backgroundColor: tint }]} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 16, gap: 10 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { flex: 1 },
  month: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase', color: colors.textTertiary, marginBottom: 2 },
  date: { fontSize: 18, fontWeight: '700', color: colors.text },
  nav: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 9, paddingVertical: 6 },
  navText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  days: { flexDirection: 'row', gap: 4 },
  day: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 7, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  dayToday: { borderColor: colors.accent },
  daySelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  weekday: { fontSize: 10 },
  number: { fontSize: 14, fontWeight: '700' },
  mark: { width: 4, height: 4, borderRadius: 2 },
});
