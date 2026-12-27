import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontMono } from '@/constants/theme';
import type { TimerMode } from '@/hooks/useTimer';
import { useLargeText } from '@/hooks/useLargeText';
import { formatClock, spokenClock } from '@/utils/clock';

interface UpNextCardProps {
  /** Null when there is nothing to suggest, or "No task" was chosen. */
  title: string | null;
  project: { name: string; color: string } | undefined;
  focusSeconds: number;
  pomosToday: number;
  dailyGoal: number;
  onChooseTask: () => void;
  onStart: (mode: TimerMode) => void;
}

/** The idle timer on Today: what's next and the two ways to start it. */
export function UpNextCard({ title, project, focusSeconds, pomosToday, dailyGoal, onChooseTask, onStart }: UpNextCardProps): React.JSX.Element {
  const largeText = useLargeText();
  return (
    <View style={styles.card}>
      <View style={[styles.top, largeText && { flexDirection: 'column' }]}>
        <Pressable
          accessibilityRole="button"
          style={[styles.task, largeText && { flex: 0 }]}
          onPress={onChooseTask}
          accessibilityLabel={title ? `Up next, ${title}${project ? `, ${project.name}` : ''}` : 'Start a focus session, no task'}
          accessibilityHint="Choose another task"
        >
          {title && <Text style={styles.secondary}>Up next</Text>}
          <Text style={styles.title} numberOfLines={largeText ? 4 : 3}>{title ?? 'Start a focus session'}</Text>
          {project ? (
            <View style={styles.project}>
              <View style={[styles.dot, { backgroundColor: project.color }]} />
              <Text style={styles.secondary}>{project.name}</Text>
            </View>
          ) : (
            !title && <Text style={styles.secondary}>Choose a task, or start without one</Text>
          )}
        </Pressable>
        <View style={largeText ? undefined : styles.right}>
          <Text style={styles.time} maxFontSizeMultiplier={1.4} accessibilityLabel={spokenClock(focusSeconds, 'focus session')}>{formatClock(focusSeconds)}</Text>
          <Text style={styles.secondary}>Pomo {pomosToday} of {dailyGoal} today</Text>
        </View>
      </View>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" style={[styles.btn, styles.primary]} onPress={() => onStart('pomodoro')} accessibilityLabel="Start focus">
          <Ionicons name="play" size={15} color={colors.surface} />
          <Text style={[styles.btnText, { color: colors.surface }]}>Start focus</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.btn} onPress={() => onStart('stopwatch')}>
          <Text style={styles.btnText}>Stopwatch</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: 14, backgroundColor: colors.surface, padding: 12, gap: 10, marginBottom: 12 },
  top: { flexDirection: 'row', gap: 10 },
  task: { flex: 1, minHeight: 44, gap: 2 },
  right: { alignItems: 'flex-end' },
  secondary: { fontSize: 13, color: colors.textTertiary },
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  project: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  time: { fontFamily: fontMono, fontSize: 26, fontWeight: '700', color: colors.text },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: {
    flexGrow: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 18,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  primary: { flexGrow: 2, backgroundColor: colors.accent, borderColor: colors.accent },
  btnText: { fontSize: 15, fontWeight: '700', color: colors.text },
});
