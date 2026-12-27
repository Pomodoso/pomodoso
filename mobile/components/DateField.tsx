import { dayLabel, isValidYmd } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';
import { useSettings } from '@/hooks/useSettings';
import { useTodayDate } from '@/hooks/useTodayDate';
import { monthGrid, shiftMonth } from '@/utils/calendar';

// The app's own date picker: the system one ignores the week start chosen in
// Settings. Values are YYYY-MM-DD calendar days.

interface CalendarProps {
  value: string | null;
  onChange: (date: string) => void;
  min?: string | undefined;
  max?: string | undefined;
  /** Adds year steps, for dates that can be far away. */
  years?: boolean | undefined;
}

export function Calendar({ value, onChange, min, max, years }: CalendarProps): React.JSX.Element {
  const { settings } = useSettings();
  const today = useTodayDate();
  const [month, setMonth] = useState(() => {
    if (value && isValidYmd(value)) return value.slice(0, 7);
    const start = min && today < min ? min : max && today > max ? max : today;
    return start.slice(0, 7);
  });
  const weeks = monthGrid(month, settings.weekStart);
  // Jan 5, 2026 is a Monday.
  const weekdays = Array.from({ length: 7 }, (_, i) => dayLabel(`2026-01-${String(5 + ((settings.weekStart + i) % 7)).padStart(2, '0')}`, { weekday: 'narrow' }));
  const title = dayLabel(`${month}-01`, { month: 'long', year: 'numeric' });

  const nav = (step: number, icon: React.ComponentProps<typeof Ionicons>['name'], label: string): React.JSX.Element => {
    const to = shiftMonth(month, step);
    const disabled = (step < 0 && !!min && to < min.slice(0, 7)) || (step > 0 && !!max && to > max.slice(0, 7));
    return (
      <Pressable style={[styles.nav, disabled && styles.off]} disabled={disabled} onPress={() => setMonth(to)} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}>
        <Ionicons name={icon} size={16} color={colors.textSecondary} />
      </Pressable>
    );
  };

  return (
    <View style={styles.calendar}>
      <View style={styles.head}>
        <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite" maxFontSizeMultiplier={1.6}>{title}</Text>
        {years && nav(-12, 'play-back-outline', 'Previous year')}
        {nav(-1, 'chevron-back', 'Previous month')}
        {nav(1, 'chevron-forward', 'Next month')}
        {years && nav(12, 'play-forward-outline', 'Next year')}
      </View>
      <View style={styles.week} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {weekdays.map((d, i) => <Text key={i} style={styles.weekday} maxFontSizeMultiplier={1.4}>{d}</Text>)}
      </View>
      {weeks.map((week, i) => (
        <View key={i} style={styles.week}>
          {week.map((date, j) => {
            if (!date) return <View key={j} style={styles.cell} />;
            const selected = date === value;
            const disabled = (!!min && date < min) || (!!max && date > max);
            return (
              <Pressable
                key={j}
                style={styles.cell}
                disabled={disabled}
                onPress={() => onChange(date)}
                accessibilityRole="button"
                accessibilityLabel={`${dayLabel(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}${date === today ? ', today' : ''}`}
                accessibilityState={{ selected, disabled }}
              >
                <View style={[styles.day, selected && styles.daySelected]}>
                  <Text
                    style={[styles.dayText, date === today && styles.todayText, disabled && styles.offText, selected && styles.selectedText]}
                    maxFontSizeMultiplier={1.6}
                  >
                    {Number(date.slice(8))}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** A form field holding a day: tapping it opens the calendar underneath. */
export function DateField({ value, onChange, label, placeholder = 'Pick a date', clearable, disabled, invalid, min, max }: {
  value: string;
  /** Gets '' when cleared. */
  onChange: (date: string) => void;
  label: string;
  placeholder?: string;
  clearable?: boolean | undefined;
  disabled?: boolean | undefined;
  invalid?: boolean | undefined;
  min?: string | undefined;
  max?: string | undefined;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  // A stored value that isn't a date is shown as it is, to be replaced.
  const text = value && isValidYmd(value) ? dayLabel(value, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : value;
  return (
    <View style={styles.field}>
      <View style={[styles.box, invalid && styles.invalid]}>
        <Pressable
          style={styles.value}
          disabled={disabled}
          onPress={() => {
            Keyboard.dismiss();
            setOpen(o => !o);
          }}
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${text || placeholder}`}
          accessibilityState={{ expanded: open, disabled: disabled === true }}
        >
          <Ionicons name="calendar-outline" size={16} color={colors.textTertiary} />
          <Text style={[styles.valueText, !value && styles.placeholder]}>{text || placeholder}</Text>
        </Pressable>
        {clearable && !!value && !disabled && (
          <Pressable style={styles.nav} onPress={() => { onChange(''); setOpen(false); }} accessibilityRole="button" accessibilityLabel={`Clear ${label}`}>
            <Ionicons name="close" size={16} color={colors.textTertiary} />
          </Pressable>
        )}
      </View>
      {open && !disabled && (
        <Calendar value={value || null} min={min} max={max} years onChange={date => { onChange(date); setOpen(false); }} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 8 },
  box: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10 },
  invalid: { borderColor: colors.accent },
  value: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  valueText: { flexShrink: 1, fontSize: 15, color: colors.text },
  placeholder: { color: colors.textTertiary },
  calendar: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 6 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' },
  title: { flexGrow: 1, paddingLeft: 10, fontSize: 16, fontWeight: '700', color: colors.text },
  nav: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 13, color: colors.textTertiary, paddingVertical: 4 },
  cell: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  day: { minWidth: 36, minHeight: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  daySelected: { backgroundColor: colors.accent },
  dayText: { fontSize: 15, color: colors.text },
  todayText: { color: colors.accent, fontWeight: '700' },
  selectedText: { color: colors.surface, fontWeight: '700' },
  offText: { color: colors.textTertiary, opacity: 0.45 },
  off: { opacity: 0.35 },
});
