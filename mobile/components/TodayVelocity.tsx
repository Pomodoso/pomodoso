import { VELOCITY_MAX_SEGMENTS, todayVelocityLabel, type TodayVelocity as Velocity } from '@pomodoso/types';
import { StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';

/** Today's progress above the lists. No animation, so nothing to reduce. */
export function TodayVelocity({ velocity }: { velocity: Velocity }) {
  const { done, total, percent } = velocity;
  const complete = done === total;
  const label = todayVelocityLabel(velocity);
  const color = complete ? colors.success : colors.accent;
  // Done and pending differ by fill against outline, not only by color.
  const filled = { backgroundColor: color, borderColor: color };

  return (
    <View
      style={styles.card}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Today's velocity"
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%, ${label}` }}
    >
      <View style={styles.header}>
        <Text style={styles.title}>Today's velocity</Text>
        <Text style={[styles.percent, complete && { color }]}>{percent}%</Text>
        <Text style={[styles.count, complete && { color }]}>{complete ? '✓ ' : ''}{label}</Text>
      </View>
      <View style={styles.bar}>
        {total <= VELOCITY_MAX_SEGMENTS ? (
          Array.from({ length: total }, (_, i) => <View key={i} style={[styles.segment, i < done && filled]} />)
        ) : (
          <View style={styles.segment}>
            <View style={{ width: `${percent}%`, height: '100%', backgroundColor: color }} />
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 8,
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8, marginBottom: 8 },
  title: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textTertiary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  percent: { fontSize: 15, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  count: { marginLeft: 'auto', fontSize: 12, color: colors.textSecondary },
  bar: { flexDirection: 'row', gap: 3 },
  segment: {
    flex: 1,
    height: 7,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    overflow: 'hidden',
  },
});
