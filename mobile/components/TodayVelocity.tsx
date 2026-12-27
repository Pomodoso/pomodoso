import type { TodayVelocity as Velocity } from '@pomodoso/types';
import { StyleSheet, Text, View } from 'react-native';

import { colors, type } from '@/constants/theme';
import { formatMinutes } from '@/utils/time';

interface TodayVelocityProps {
  velocity: Velocity | null;
  trackedMinutes: number;
  pomos: number;
  dailyGoal: number;
}

/** Today's progress in one line and a bar, with the day's pomodoros (the timer
 *  card that also shows them is gone while a session runs). With nothing on the
 *  list only time and pomodoros are left to say. No animation, so nothing to
 *  reduce. */
export function TodayVelocity({ velocity, trackedMinutes, pomos, dailyGoal }: TodayVelocityProps) {
  const tracked = `${formatMinutes(trackedMinutes)} today · ${pomos}/${dailyGoal} pomos`;
  if (!velocity) {
    return trackedMinutes > 0 || pomos > 0 ? <Text style={[styles.detail, styles.alone]}>{tracked}</Text> : null;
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
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%, ${label}, ${formatMinutes(trackedMinutes)} tracked today, ${pomos} of ${dailyGoal} pomos` }}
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
  detail: { ...type.secondary, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  alone: { paddingVertical: 2 },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.border },
});
