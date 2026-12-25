import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { DAY_LABELS, DAY_NAMES } from '@/constants/habitDays';
import { colors } from '@/constants/theme';
import type { AppSettings } from '@/hooks/useSettings';
import { useSettings } from '@/hooks/useSettings';

// Ports extension's SettingsState.tsx GeneralPage, minus Timezone — mobile
// has no per-workspace-timezone concept, local time only.
export default function GeneralSettingsScreen(): React.JSX.Element {
  const { settings, update } = useSettings();

  function toggleWorkDay(day: number): void {
    const active = settings.workDays.includes(day);
    const next = active ? settings.workDays.filter(d => d !== day) : [...settings.workDays, day].sort((a, b) => a - b);
    update('workDays', next);
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <BackButton />
        <Text style={styles.headerTitle}>General</Text>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Max priority tasks</Text>
          <View style={styles.pillRow}>
            {[1, 2, 3, 4, 5].map(n => (
              <Pressable
                accessibilityRole="button"
                key={n}
                style={[styles.numBox, settings.maxPriorities === n && styles.pillActive]}
                onPress={() => update('maxPriorities', n)}
                accessibilityLabel={`${n} priority tasks`}
                accessibilityState={{ selected: settings.maxPriorities === n }}
              >
                <Text style={[styles.pillText, settings.maxPriorities === n && styles.pillTextActive]} maxFontSizeMultiplier={1.4}>{n}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.hint}>Max tasks shown in Today&apos;s priorities. Default is 3.</Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Sort Today by status</Text>
          <View style={styles.pillRow}>
            {([true, false] as const).map(on => (
              <Pressable
                accessibilityRole="button"
                key={String(on)}
                style={[styles.pill, settings.autoSortByStatus === on && styles.pillActive]}
                onPress={() => update('autoSortByStatus', on)}
                accessibilityLabel={`Sort Today by status: ${on ? 'On' : 'Off'}`}
                accessibilityState={{ selected: settings.autoSortByStatus === on }}
              >
                <Text style={[styles.pillText, settings.autoSortByStatus === on && styles.pillTextActive]}>
                  {on ? 'On' : 'Off'}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.hint}>
            Done and cancelled tasks move to the bottom of their section, in-progress moves to the top.
            Delayed and to-do stay where you put them. Off keeps your manual order exactly as arranged.
          </Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Week starts on</Text>
          <View style={styles.pillRow}>
            {([0, 6] as const).map(day => (
              <Pressable
                accessibilityRole="button"
                key={day}
                style={[styles.pill, settings.weekStart === day && styles.pillActive]}
                onPress={() => update('weekStart', day as AppSettings['weekStart'])}
                accessibilityState={{ selected: settings.weekStart === day }}
              >
                <Text style={[styles.pillText, settings.weekStart === day && styles.pillTextActive]}>
                  {day === 0 ? 'Monday' : 'Sunday'}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.hint}>Used for &quot;this week&quot; in history.</Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Work days</Text>
          <View style={styles.pillRow}>
            {DAY_LABELS.map((label, i) => (
              <Pressable
                key={i}
                style={[styles.dayBox, settings.workDays.includes(i) && styles.pillActive]}
                onPress={() => toggleWorkDay(i)}
                accessibilityRole="checkbox"
                accessibilityLabel={DAY_NAMES[i]}
                accessibilityState={{ checked: settings.workDays.includes(i) }}
              >
                <Text style={[styles.pillText, settings.workDays.includes(i) && styles.pillTextActive]} maxFontSizeMultiplier={1.4}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  headerTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  scroll: { paddingHorizontal: 20, paddingBottom: 40 },
  field: { marginBottom: 18 },
  fieldLabel: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginBottom: 8 },
  pillRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  pillActive: { borderColor: colors.accent, backgroundColor: colors.accent },
  pillText: { fontSize: 12.5, fontWeight: '500', color: colors.textTertiary },
  pillTextActive: { fontWeight: '700', color: colors.surface },
  numBox: {
    width: 36,
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayBox: {
    width: 34,
    height: 34,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: { fontSize: 11, color: colors.textTertiary, marginTop: 6 },
});
