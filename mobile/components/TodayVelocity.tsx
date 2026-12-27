import type { TodayVelocity as Velocity } from '@pomodoso/types';
import { StyleSheet, Text, View } from 'react-native';

import { colors, type } from '@/constants/theme';
import { formatMinutes } from '@/utils/time';

interface TodayVelocityProps {
  velocity: Velocity | null;
  trackedMinutes: number;
  /** The day's pomodoros, only while the timer card that shows them is gone. */
  pomos?: { done: number; goal: number } | undefined;
}

/** Today's progress in one line and a bar. With nothing on the list only time
 *  and pomodoros are left to say. No animation, so nothing to reduce. */
export function TodayVelocity({ velocity, trackedMinutes, pomos }: TodayVelocityProps) {
  const extra = [
    trackedMinutes > 0 && `${formatMinutes(trackedMinutes)} today`,
    pomos && `${pomos.done}/${pomos.goal} pomos`,
  ].filter((part): part is string => Boolean(part));
  if (!velocity) {
    return extra.length > 0 ? <Text style={[styles.detail, styles.alone]}>{extra.join(' · ')}</Text> : null;
  }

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
      accessibilityValue={{ min: 0, max: 100, now: percent, text: [`${percent}%`, label, trackedMinutes > 0 && `${formatMinutes(trackedMinutes)} tracked today`, pomos && `${pomos.done} of ${pomos.goal} pomos`].filter(Boolean).join(', ') }}
    >
      <View style={styles.header}>
        <Text style={[styles.count, complete && { color }]}>{complete ? '✓ ' : ''}{label}</Text>
        <Text style={styles.detail}>{[`${percent}%`, ...extra].join(' · ')}</Text>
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
  detail: { ...type.secondary, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  alone: { paddingVertical: 2 },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.border },
});
