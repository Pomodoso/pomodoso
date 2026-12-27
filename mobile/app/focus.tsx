import { recurringToday } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PluginPrompts } from '@/components/apps/PluginPrompts';
import { BreakBanner } from '@/components/BreakBanner';
import { TaskPickerSheet } from '@/components/TaskPickerSheet';
import { TimerRing } from '@/components/TimerRing';
import { isResolvedStatus } from '@/constants/taskStatus';
import { colors, type } from '@/constants/theme';
import { useProjects } from '@/hooks/useProjects';
import { useSettings } from '@/hooks/useSettings';
import { useTasks } from '@/hooks/useTasks';
import { useTimer } from '@/hooks/useTimer';
import { useTodayDate } from '@/hooks/useTodayDate';
import { formatClock, spokenClock } from '@/utils/clock';
import { sessionLabel } from '@/utils/sessionLabel';

function close(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** The session, full screen. Closing it never touches the session. */
export default function FocusScreen(): React.JSX.Element {
  const {
    display, activeTaskId, pendingBreak, pendingNextFocus, inBreak, breakFocusSessionId, pomosToday,
    startBreak, skipBreak, startNextFocus, dismissBreakDone,
    pauseSession, resumeSession, stopSession, attachTask, detachTask,
  } = useTimer({ live: true });
  const { tasks, setTaskStatus } = useTasks();
  const { projects } = useProjects();
  const { settings } = useSettings();
  const today = useTodayDate();
  const { width } = useWindowDimensions();
  const [picking, setPicking] = useState(false);

  // Leaves once the session it showed is over (Stop, Skip, Dismiss). Not on
  // the first render, which is idle only because nothing has loaded yet.
  const busy = display.status !== 'idle' || Boolean(pendingBreak) || Boolean(pendingNextFocus);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) wasBusy.current = true;
    else if (wasBusy.current) {
      wasBusy.current = false;
      close();
    }
  }, [busy]);

  const isStopwatch = display.mode === 'stopwatch';
  const isBreak = display.kind === 'short_break' || display.kind === 'long_break';
  const isFocus = display.status !== 'idle' && !isBreak;
  // Attaching banks time against a running clock: not while paused or on a break.
  const canAttach = display.status === 'active' && display.kind === 'focus';
  // Closed for good once there's nothing to attach to (paused, break, over):
  // otherwise it would come back by itself on resume.
  useEffect(() => {
    if (!canAttach) setPicking(false);
  }, [canAttach]);
  const color = isBreak ? colors.break : isStopwatch ? colors.success : colors.accent;
  const seconds = isStopwatch ? display.elapsedSeconds : (display.remainingSeconds ?? 0);

  const task = activeTaskId ? tasks.find(t => t.id === activeTaskId) : undefined;
  const project = task?.projectId ? projects.find(p => p.id === task.projectId) : undefined;
  // A recurring task is done one occurrence at a time, and only when there is
  // no doubt which: with none or several pending, the choice stays on Today.
  const pending = task?.recurrenceRule
    ? recurringToday(task.recurrenceRule, task.completedOccurrences, today).filter(o => !o.resolved)
    : [];
  const occurrence = pending.length === 1 ? pending[0]!.occurrence : undefined;
  const isDone = !task?.recurrenceRule && task?.status === 'done';
  const canMarkDone = task && (task.recurrenceRule ? Boolean(occurrence) : !isResolvedStatus(task.status));

  // The picker is memoized, so the clock's re-renders don't reach its list:
  // its callbacks must keep their identity.
  const attach = useRef(attachTask);
  attach.current = attachTask;
  const pickTask = useCallback((id: string | null) => {
    if (id) void attach.current(id);
    setPicking(false);
  }, []);
  const closePicker = useCallback(() => setPicking(false), []);
  const longNext = (display.pomosToday + 1) % settings.longBreakEvery === 0;

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" style={styles.close} onPress={close} accessibilityLabel="Close, the timer keeps running">
          <Ionicons name="chevron-down" size={26} color={colors.text} />
        </Pressable>
        <Text style={[styles.headerTitle, { color }]} accessibilityRole="header">
          {display.status === 'paused' ? 'Paused' : isBreak ? sessionLabel(display) : isStopwatch ? 'Stopwatch' : 'Focus'}
        </Text>
        <View style={styles.close} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        {inBreak && <PluginPrompts inBreak sessionId={breakFocusSessionId} pomosToday={pomosToday} />}

        {display.status === 'idle' ? (
          pendingBreak ? (
            <BreakBanner
              variant="offer-break"
              taskTitle={pendingBreak.taskTitle}
              breakLabel={`${Math.round(pendingBreak.durationSeconds / 60)}m break`}
              onPrimary={startBreak}
              onSecondary={skipBreak}
            />
          ) : pendingNextFocus ? (
            <BreakBanner variant="break-over" taskTitle={pendingNextFocus.taskTitle} onPrimary={startNextFocus} onSecondary={dismissBreakDone} />
          ) : null
        ) : (
          <>
            <TimerRing
              size={Math.min(280, width - 80)}
              progress={isStopwatch ? 1 : display.progress}
              timeLabel={formatClock(seconds)}
              timeAccessibilityLabel={spokenClock(seconds, isStopwatch ? 'elapsed' : 'remaining')}
              color={color}
            >
              {!isStopwatch && !isBreak && (
                <Text style={styles.pomo} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}>Pomo {display.pomosToday + 1} of {display.dailyGoal}</Text>
              )}
            </TimerRing>

            <View style={styles.task}>
              {display.taskTitle ? (
                <>
                  <Text style={styles.secondary}>{isBreak ? 'Break — up next' : 'Working on'}</Text>
                  <Text style={styles.taskTitle} maxFontSizeMultiplier={2}>{display.taskTitle}</Text>
                  {project && (
                    <View style={styles.meta}>
                      <View style={[styles.dot, { backgroundColor: project.color }]} />
                      <Text style={styles.secondary}>{project.name}</Text>
                    </View>
                  )}
                  {display.ticketRef && <Text style={styles.ticket}>{display.ticketRef}</Text>}
                </>
              ) : isFocus ? (
                <Text style={styles.secondary}>No task attached</Text>
              ) : null}
            </View>

            {isFocus && (
              <View style={styles.chips}>
                {canAttach && (
                  <Pressable accessibilityRole="button" style={styles.chip} onPress={() => setPicking(true)}>
                    <Text style={styles.chipText}>{display.taskTitle ? 'Change task' : 'Choose task'}</Text>
                  </Pressable>
                )}
                {canAttach && display.taskTitle && (
                  <Pressable accessibilityRole="button" style={styles.chip} onPress={detachTask} accessibilityLabel={`Detach ${display.taskTitle}`}>
                    <Text style={styles.chipText}>Detach</Text>
                  </Pressable>
                )}
                {task && (canMarkDone || isDone) && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: isDone }}
                    disabled={isDone}
                    style={styles.chip}
                    onPress={() => setTaskStatus(task.id, 'done', undefined, occurrence)}
                    accessibilityLabel={isDone ? `${task.title} is done` : `Mark ${task.title} done`}
                  >
                    <Text style={[styles.chipText, isDone && { color: colors.success }]}>{isDone ? '✓ Done' : '✓ Mark done'}</Text>
                  </Pressable>
                )}
              </View>
            )}

            <View style={styles.controls}>
              <Pressable
                accessibilityRole="button"
                style={styles.btn}
                onPress={display.status === 'paused' ? resumeSession : pauseSession}
                accessibilityLabel={display.status === 'paused' ? 'Resume timer' : 'Pause timer'}
              >
                <Ionicons name={display.status === 'paused' ? 'play' : 'pause'} size={16} color={colors.text} />
                <Text style={styles.btnText}>{display.status === 'paused' ? 'Resume' : 'Pause'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={[styles.btn, styles.stop]} onPress={stopSession} accessibilityLabel="Stop timer">
                <Ionicons name="stop" size={16} color={colors.surface} />
                <Text style={[styles.btnText, styles.stopText]}>Stop</Text>
              </Pressable>
            </View>

            {isFocus && !isStopwatch && (
              <Text style={styles.next}>
                Next: {Math.round((longNext ? settings.longBreakSeconds : settings.shortBreakSeconds) / 60)} min break
              </Text>
            )}
          </>
        )}
      </ScrollView>

      <TaskPickerSheet
        visible={picking && canAttach}
        selectedId={activeTaskId}
        onPick={pickTask}
        onClose={closePicker}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingTop: 6 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { ...type.button, flexShrink: 1 },
  scroll: { alignItems: 'center', padding: 24, gap: 18 },
  pomo: { ...type.secondary, color: colors.textTertiary, marginTop: 8 },
  task: { alignItems: 'center', gap: 4 },
  taskTitle: { ...type.detailTitle, color: colors.text, textAlign: 'center' },
  secondary: { ...type.secondary, color: colors.textTertiary },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  ticket: { fontSize: 13, fontWeight: '700', color: colors.info },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chipText: { ...type.button, color: colors.text },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignSelf: 'stretch', marginTop: 8 },
  btn: {
    flexGrow: 1,
    flexBasis: 140,
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  btnText: { ...type.button, color: colors.text },
  stop: { backgroundColor: colors.accent, borderColor: colors.accent },
  stopText: { color: colors.surface },
  next: { ...type.secondary, color: colors.textTertiary },
});
