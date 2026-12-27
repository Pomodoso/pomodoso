import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontMono, type } from '@/constants/theme';
import { useTimer } from '@/hooks/useTimer';
import { formatClock, spokenClock } from '@/utils/clock';
import { sessionLabel } from '@/utils/sessionLabel';

/** The running (or paused) session above the tab bar. Mounted for as long as
 *  the tabs are, even when it draws nothing: it is the clock's live instance. */
export function MiniTimer(): React.JSX.Element | null {
  const { display, pauseSession, resumeSession } = useTimer({ live: true });
  if (display.status === 'idle') return null;

  const paused = display.status === 'paused';
  const stopwatch = display.mode === 'stopwatch';
  const seconds = stopwatch ? display.elapsedSeconds : (display.remainingSeconds ?? 0);
  const label = sessionLabel(display);
  const title = display.kind === 'focus' ? (display.taskTitle ?? label) : label;

  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        style={styles.open}
        onPress={() => router.push('/focus')}
        accessibilityLabel={`Open timer, ${label}${paused ? ', paused' : ''}, ${spokenClock(seconds, stopwatch ? 'elapsed' : 'remaining')}${display.taskTitle ? `, ${display.taskTitle}` : ''}`}
      >
        <Text style={styles.time} maxFontSizeMultiplier={1.4}>{formatClock(seconds)}</Text>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={1.6}>{paused ? `Paused · ${title}` : title}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        style={styles.toggle}
        onPress={paused ? resumeSession : pauseSession}
        accessibilityLabel={paused ? 'Resume timer' : 'Pause timer'}
      >
        <Ionicons name={paused ? 'play' : 'pause'} size={18} color={colors.surface} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 8,
    marginVertical: 6,
    paddingLeft: 14,
    paddingRight: 6,
    paddingVertical: 4,
    borderRadius: 14,
    backgroundColor: colors.text,
  },
  open: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  time: { fontFamily: fontMono, fontSize: 17, fontWeight: '700', color: colors.surface },
  title: { ...type.secondary, flex: 1, color: colors.surface },
  toggle: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.14)' },
});
