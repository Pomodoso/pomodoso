import { dayLabel, taskSchedulePresets, type TaskPlacement } from '@pomodoso/types';
import { useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';

import { Calendar } from '@/components/DateField';
import { colors } from '@/constants/theme';

// "When?": the one question that replaced Priority, Today, This week and
// Scheduled. A task is in one place, or waiting in the Backlog for a day.

export function whenDateLabel(date: string, today: string): string {
  return dayLabel(date, {
    weekday: 'short', month: 'short', day: 'numeric',
    ...(date.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }),
  });
}

interface WhenPickerProps {
  placement: TaskPlacement;
  scheduledFor: string | null;
  today: string;
  /** Why a choice can't be picked; the reason is shown under the chips. */
  blocked?: Partial<Record<TaskPlacement | 'date', string | null>>;
  onPlacement: (placement: TaskPlacement) => void;
  /** Always a day after today: picking today is picking Today. */
  onDate: (date: string) => void;
}

export function WhenPicker({ placement, scheduledFor, today, blocked = {}, onPlacement, onDate }: WhenPickerProps): React.JSX.Element {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const { tomorrow, nextMonday } = taskSchedulePresets(today);
  const reasons = [...new Set(Object.values(blocked).filter(Boolean))];

  function pickDate(date: string): void {
    if (date > today) onDate(date);
    else onPlacement('today');
  }

  const chip = (key: string, label: string, selected: boolean, reason: string | null | undefined, onPress: () => void, a11y = label, expanded?: boolean) => {
    // The current choice stays enabled: it's where the task already is.
    const disabled = !!reason && !selected;
    return (
      <Pressable
        key={key}
        style={[styles.chip, selected && styles.chipOn, disabled && styles.off]}
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={disabled ? `${a11y}: ${reason}` : a11y}
        accessibilityState={{ selected, disabled, ...(expanded !== undefined && { expanded }) }}
      >
        <Text style={[styles.chipText, selected && styles.chipTextOn]}>{label}</Text>
      </Pressable>
    );
  };

  const place = (value: TaskPlacement, label: string, a11y = label) =>
    chip(value, label, !scheduledFor && placement === value, blocked[value], () => {
      setCalendarOpen(false);
      onPlacement(value);
    }, a11y);

  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {place('priority', '★ Priority', 'Priority')}
        {place('today', 'Today')}
        {place('week', 'This week')}
        {chip('date', scheduledFor ? whenDateLabel(scheduledFor, today) : 'Pick a date', !!scheduledFor, blocked.date, () => {
          Keyboard.dismiss();
          setCalendarOpen(o => !o);
        }, scheduledFor ? `Scheduled for ${whenDateLabel(scheduledFor, today)}` : 'Pick a date', calendarOpen && !blocked.date)}
        {place('backlog', 'Backlog')}
      </View>
      {reasons.map(r => <Text key={r} style={styles.reason}>{r}</Text>)}
      {calendarOpen && !blocked.date && (
        <>
          <View style={styles.chips}>
            {chip('tomorrow', 'Tomorrow', scheduledFor === tomorrow, null, () => onDate(tomorrow))}
            {nextMonday !== tomorrow && chip('monday', 'Next Monday', scheduledFor === nextMonday, null, () => onDate(nextMonday))}
          </View>
          {/* Remounted when the date changes month, so a shortcut is shown. */}
          <Calendar key={scheduledFor?.slice(0, 7)} value={scheduledFor} min={today} onChange={pickDate} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface },
  chipOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  chipTextOn: { color: colors.accent, fontWeight: '700' },
  off: { opacity: 0.45 },
  reason: { fontSize: 13, color: colors.textSecondary },
});
