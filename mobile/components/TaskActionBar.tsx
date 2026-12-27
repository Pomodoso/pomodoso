import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StartModePicker } from '@/components/StartModePicker';
import { colors, type } from '@/constants/theme';
import { useStartPicker } from '@/hooks/useStartPicker';
import { useTimer } from '@/hooks/useTimer';

// The task screen's bottom bar. Its own component so the timer's changes don't
// re-render the screen above, which holds text inputs.
export function TaskActionBar({ taskId, title, workspaceId, resolved, onDone, onReopen }: {
  taskId: string;
  title: string;
  workspaceId: string;
  resolved: boolean;
  /** Left out when there's nothing to finish (a series with nothing pending). */
  onDone?: (() => void) | undefined;
  onReopen?: (() => void) | undefined;
}): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const { display, activeTaskId, startSession, attachTask } = useTimer();
  // Starting (or moving the running session here) opens Focus.
  const { requestStart, pickerProps } = useStartPicker(async (mode, id) => {
    if (await startSession(mode, id, { workspaceId })) router.push('/focus');
  });
  async function attachAndFocus(): Promise<void> {
    await attachTask(taskId);
    router.push('/focus');
  }
  // Same rule as the rows' play button: a running focus session is pointed at
  // this task; a paused one or a break leaves nothing to start.
  const running = display.status === 'active' && display.kind === 'focus';
  const onThis = activeTaskId === taskId && display.status !== 'idle';
  const blocked = onThis || resolved || (display.status !== 'idle' && !running);
  // A paused timer or a break says so even when it's on this task.
  const label = display.status === 'paused' ? 'Timer paused'
    : display.status === 'active' && !running ? 'On a break'
      : onThis ? 'In focus' : 'Start focus';
  const action = onReopen ?? onDone;

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(12, insets.bottom) }]}>
      {action && (
        <Pressable style={[styles.btn, styles.secondary]} onPress={action} accessibilityRole="button" accessibilityLabel={onReopen ? 'Reopen task' : 'Mark done'}>
          <Ionicons name={onReopen ? 'arrow-undo' : 'checkmark'} size={17} color={colors.text} />
          <Text style={styles.secondaryText} maxFontSizeMultiplier={2}>{onReopen ? 'Reopen' : 'Done'}</Text>
        </Pressable>
      )}
      <Pressable
        style={[styles.btn, styles.primary, blocked && styles.off]}
        disabled={blocked}
        onPress={() => (running ? void attachAndFocus() : requestStart(taskId, title))}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={running && !onThis ? 'Moves the running session to this task' : undefined}
        accessibilityState={{ disabled: blocked }}
      >
        <Ionicons name="play" size={15} color={colors.surface} />
        <Text style={styles.primaryText} maxFontSizeMultiplier={2}>{label}</Text>
      </Pressable>
      <StartModePicker {...pickerProps} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 12, paddingHorizontal: 20, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.bg },
  btn: { flexGrow: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 12 },
  primary: { backgroundColor: colors.accent },
  secondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderStrong },
  primaryText: { flexShrink: 1, ...type.button, color: colors.surface },
  secondaryText: { flexShrink: 1, ...type.button, color: colors.text },
  off: { opacity: 0.5 },
});
