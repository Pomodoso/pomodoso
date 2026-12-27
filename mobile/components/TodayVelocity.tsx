import type { TodayVelocity as Velocity } from '@pomodoso/types';
import { StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';
import { formatMinutes } from '@/utils/time';

/** Today's progress in one line and a bar. With nothing on the list only the
 *  tracked time is left to say. No animation, so nothing to reduce. */
export function TodayVelocity({ velocity, trackedMinutes }: { velocity: Velocity | null; trackedMinutes: number }) {
  const tracked = `${formatMinutes(trackedMinutes)} today`;
  if (!velocity) return trackedMinutes > 0 ? <Text style={[styles.detail, styles.alone]}>{tracked}</Text> : null;

  const { done, total, percent } = velocity;
  const complete = done === total;
  const label = `${done} of ${total} done`;
  const color = complete ? colors.success : colors.accent;

  return (
    <View
      style={styles.block}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Today's progress"
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%, ${label}, ${formatMinutes(trackedMinutes)} tracked today` }}
    >
      <View style={styles.header}>
        <Text style={[styles.count, complete && { color }]}>{complete ? '✓ ' : ''}{label}</Text>
        <Text style={styles.detail}>{percent}% · {tracked}</Text>
      </View>
      <View style={styles.bar}>
        <View style={{ width: `${percent}%`, height: '100%', backgroundColor: color }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 6, paddingVertical: 2 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 8 },
  count: { fontSize: 13, fontWeight: '700', color: colors.text },
  detail: { fontSize: 13, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  alone: { paddingVertical: 2 },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.border },
});
