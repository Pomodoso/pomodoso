import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import type { ComponentProps } from 'react';
import { useEffect, useState } from 'react';
import { Alert, AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { occurrenceStatus, pendingFirst, recurringToday, dayComplete, habitDayProgress, reorderSubset, todayVelocity, type HabitLogOf } from '@pomodoso/types';

import { useLargeText } from '@/hooks/useLargeText';
import { PluginPrompts } from '@/components/apps/PluginPrompts';
import { TodayApps } from '@/components/apps/TodayApps';
import { BreakBanner } from '@/components/BreakBanner';
import { NextMeeting } from '@/components/NextMeeting';
import { SettingsButton } from '@/components/SettingsButton';
import { TaskPickerSheet } from '@/components/TaskPickerSheet';
import { UpNextCard } from '@/components/UpNextCard';
import { AddTaskModal } from '@/components/AddTaskModal';
import { MovePicker } from '@/components/MovePicker';
import { UndoToast } from '@/components/UndoToast';
import { RemoteTimerBanner } from '@/components/RemoteTimerBanner';
import { HabitClockBar } from '@/components/HabitClockBar';
import { HabitControl } from '@/components/HabitControl';
import { DoneToggle, HabitStreak, HabitWeek, useSettlingDone } from '@/components/HabitDay';
import { habitClockProps, useHabitTimer } from '@/hooks/useHabitTimer';
import { StartModePicker } from '@/components/StartModePicker';
import { StatusPicker } from '@/components/StatusPicker';
import { ChallengesSection } from '@/components/ChallengesSection';
import { ReorderableSection } from '@/components/ReorderableSection';
import { TaskRow } from '@/components/TaskRow';
import { ThisWeekSection } from '@/components/ThisWeekSection';
import { TodayVelocity } from '@/components/TodayVelocity';
import { isResolvedStatus, isUpdatedToday } from '@/constants/taskStatus';
import { colors, type } from '@/constants/theme';
import { useHabits } from '@/hooks/useHabits';
import { useMeetings } from '@/hooks/useMeetings';
import { useAddTask } from '@/hooks/useAddTask';
import { useProjects } from '@/hooks/useProjects';
import { useSettings } from '@/hooks/useSettings';
import { useStartPicker } from '@/hooks/useStartPicker';
import { useStatusPicker } from '@/hooks/useStatusPicker';
import { useTaskRows } from '@/hooks/useTaskRows';
import { useTasks } from '@/hooks/useTasks';
import { useTimer, type TimerMode } from '@/hooks/useTimer';
import { useTodayDate } from '@/hooks/useTodayDate';
import { useWorkspace } from '@/hooks/useWorkspace';
import { shortOccurrenceLabel } from '@/utils/recurrenceLabel';

export default function TodayScreen() {
  const largeText = useLargeText();
  const { workspace, isAll } = useWorkspace();
  // intoToday: a task added from this screen belongs on this screen.
  const addTaskSheet = useAddTask({ defaultPlacement: 'today' });
  const {
    habits, dayRules, logOf, pastPerfectStreak, ready: habitsReady, toggleHabit, incrementHabit, reorderHabits,
    keepChallengeGoing, startChallengeOver, keepChallengeAsHabit,
  } = useHabits();
  const { meetings } = useMeetings();
  const { settings } = useSettings();
  const {
    display,
    trackedMinutesToday,
    pendingBreak,
    pendingNextFocus,
    inBreak,
    breakFocusSessionId,
    pomosToday,
    startSession,
    startBreak,
    skipBreak,
    startNextFocus,
    dismissBreakDone,
    attachTask,
  } = useTimer();
  // Only while a focus session is actually running: on a break there's no
  // task to swap, and paused/idle should still open the start picker.
  const canAttach = display.status === 'active' && display.kind === 'focus';
  // Starting from here opens Focus; nothing else does.
  async function startAndFocus(mode: TimerMode, taskId: string | null): Promise<void> {
    if (await startSession(mode, taskId)) router.push('/focus');
  }
  const { requestStart, pickerProps } = useStartPicker(startAndFocus, canAttach ? attachTask : null);
  const taskApi = useTasks();
  const { tasks, thisWeek, setTaskStatus, undoOccurrence, reorderTasks, togglePriority, toggleThisWeek } = taskApi;
  // Mirrors the Tasks screen: the cap is the section's whole point, so a
  // refused promotion says why instead of doing nothing.
  function promoteToPriority(id: string): void {
    if (togglePriority(id, settings.maxPriorities)) return;
    Alert.alert(
      'Priorities are full',
      `You can have up to ${settings.maxPriorities} priorities. Move one out first, or raise the limit in Settings.`,
    );
  }
  const { requestStatus, pickerProps: statusPickerProps } = useStatusPicker(setTaskStatus);
  const { projects } = useProjects();
  const projectById = new Map(projects.map(p => [p.id, p]));
  const { rowProps, movePickerProps, toastProps } = useTaskRows(taskApi, {
    projects, requestStatus, statusConfig: settings.taskStatuses, maxPriorities: settings.maxPriorities,
  });
  const today = useTodayDate();
  // Refresh timed occurrences while Today stays open across a due minute.
  const [, setMinute] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      setMinute(Math.floor(Date.now() / 60000));
      timer = setTimeout(tick, 60000 - Date.now() % 60000);
    }
    tick();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') tick(); });
    return () => { clearTimeout(timer); sub.remove(); };
  }, []);
  const occurrences = tasks.flatMap(task => task.recurrenceRule
    ? recurringToday(task.recurrenceRule, task.completedOccurrences, today).map(row => ({ ...row, task }))
    : []).sort(pendingFirst);
  const habitTimer = useHabitTimer(today);
  // Habits on Today: the week's circles, the streak, and today's habits with the
  // ones already met folded under Done (after a moment showing the tick).
  const todaysHabits = habits.filter(h => h.scheduledToday);
  const liveOf = (h: (typeof habits)[number]) => habitClockProps(h, habitTimer, today);
  const dayLogOf: HabitLogOf = (id, date) => {
    if (date !== today) return logOf(id, date);
    const h = habits.find(x => x.id === id);
    return h ? liveOf(h) : undefined;
  };
  // The running habit isn't counted met here: stopping its clock past the goal
  // then reads as a fresh tick and gets the same pause before it moves.
  const habitSettling = useSettlingDone(todaysHabits.filter(h => liveOf(h).done && !liveOf(h).clock?.running).map(h => h.id), habitsReady);
  // A running clock stays in the list too: its stop button is on its row.
  // So does a run waiting on a decision, even if today got logged some other
  // way (sync, import, a habit clock): its row says it's paused.
  const habitStays = (h: (typeof habits)[number]) => !liveOf(h).done || habitSettling.has(h.id) || Boolean(liveOf(h).clock?.running)
    || (habitsReady && h.paused);
  const pendingHabits = todaysHabits.filter(habitStays);
  const doneHabits = todaysHabits.filter(h => !habitStays(h));
  const habitStreak = pastPerfectStreak + (dayComplete(habitDayProgress(dayRules, dayLogOf, today)) ? 1 : 0);
  const [showDoneHabits, setShowDoneHabits] = useState(false);
  // Challenges sit inside the habit section like Done: folded, unless a run
  // waits on an answer (keep going or start over), which opens them.
  const challengeHabits = habits.filter(h => (h.challengeLengthDays ?? 0) > 0 && !h.archived);
  // Until the history has loaded every run looks like it missed its past days.
  const challengesNeedYou = habitsReady ? challengeHabits.filter(h => h.paused).length : 0;
  const [showChallenges, setShowChallenges] = useState(challengesNeedYou > 0);
  useEffect(() => {
    if (challengesNeedYou > 0) setShowChallenges(true);
  }, [challengesNeedYou > 0]);
  const challengeActions = { onKeepGoing: keepChallengeGoing, onStartOver: startChallengeOver, onKeepAsHabit: keepChallengeAsHabit };
  // isPriority/isToday tasks stay in Today for the rest of the day they were
  // resolved on (matches extension's HomeState.tsx completedToday rule) —
  // marking one done/cancelled shouldn't make it vanish immediately.
  const priorities = tasks.filter(t => t.isPriority && (!isResolvedStatus(t.status) || isUpdatedToday(t.updatedAt, today)));
  const todayTasks = tasks.filter(t => t.isToday && (!isResolvedStatus(t.status) || isUpdatedToday(t.updatedAt, today)));

  const velocity = todayVelocity(
    [...priorities, ...todayTasks],
    occurrences.map(o => ({ id: o.task.id, occurrence: o.occurrence, resolved: o.resolved })),
  );

  // "Up next": the first pending priority, else the first pending row of
  // Today — unless another task (or none) was chosen from the card.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [choosing, setChoosing] = useState(false);
  const chosenTask = tasks.find(t => t.id === chosen && (t.recurrenceRule
    ? occurrences.some(o => o.task.id === t.id && !o.resolved)
    : !isResolvedStatus(t.status)));
  const upNext = chosen === null
    ? undefined
    : chosenTask
      ?? priorities.find(t => !isResolvedStatus(t.status))
      ?? occurrences.find(o => !o.resolved)?.task
      ?? todayTasks.find(t => !isResolvedStatus(t.status));
  const upNextProject = upNext?.projectId ? projectById.get(upNext.projectId) : undefined;

  function renderOccurrence({ task: t, occurrence, resolved }: (typeof occurrences)[number]): React.JSX.Element {
    return (
      <TaskRow
        key={`${t.id}:${occurrence}`}
        title={t.title}
        ticket={t.ticketRef ?? undefined}
        meta={`↻ ${shortOccurrenceLabel(t.recurrenceRule!, occurrence, today)}`}
        status={occurrenceStatus(t.status, resolved)}
        onPress={() => router.push({ pathname: '/task/[id]', params: { id: t.id, occurrence } })}
        onPlayPress={!resolved && (display.status === 'idle' || canAttach) ? () => requestStart(t.id, t.title) : undefined}
        onStatusPress={resolved ? undefined : () => requestStatus(t.id, t.title, occurrenceStatus(t.status, null), t.statusId, occurrence)}
        onUndo={resolved ? () => undoOccurrence(t.id, occurrence) : undefined}
        {...rowProps(t, { date: occurrence, resolved })}
      />
    );
  }

  /** One of today's habits on Home; long-press picks it up to move (pending ones only). */
  function renderHomeHabit(habit: (typeof habits)[number], startReorder?: () => void): React.JSX.Element {
    const live = habitClockProps(habit, habitTimer, today);
    return (
      <View style={[styles.habitCard, habit.paused && styles.habitRowPaused]}>
        <View style={[styles.habitRow, largeText && { flexWrap: 'wrap' }]}>
          <View style={[styles.habitIcon, !live.done && styles.habitIconPending]}>
            <Ionicons
              name={habit.icon as ComponentProps<typeof Ionicons>['name']}
              size={18}
              color={live.done ? colors.success : colors.textTertiary}
            />
          </View>
          {/* Not a button: a tap does nothing, and Reorder is the way to move it without a long-press. */}
          <Pressable accessibilityRole="text" style={[styles.habitNameBlock, largeText && { flexBasis: '70%' }]} onLongPress={startReorder}>
            <Text style={styles.habitName}>{habit.name}</Text>
            {habit.paused && <Text style={styles.habitPaused}>⚠ Challenge paused</Text>}
            {habit.kind === 'counter' && !habit.timeUnit && habit.unit && habit.unitAmount && (
              <Text style={styles.habitSubtext}>
                {habit.count * habit.unitAmount}/{(habit.goal ?? 0) * habit.unitAmount}
                {habit.unit}
              </Text>
            )}
          </Pressable>
          <HabitControl
            name={habit.name}
            kind={habit.kind}
            done={live.done}
            count={live.count}
            clock={live.clock}
            goal={habit.goal}
            timeUnit={habit.timeUnit}
            unitAmount={habit.unitAmount}
            onToggle={() => toggleHabit(habit.id)}
            onIncrement={delta => incrementHabit(habit.id, delta)}
            disabled={habit.paused}
          />
        </View>
        {live.clock?.running && <HabitClockBar total={live.count} goal={habit.goal ?? 0} onStop={live.clock.onPress} />}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          style={styles.workspace}
          onPress={() => router.push('/workspaces')}
          accessibilityLabel={`Switch workspace, now ${isAll ? 'All workspaces' : workspace.name}`}
        >
          <View style={[styles.workspaceDot, { backgroundColor: isAll ? colors.border : workspace.color }]}>
            {isAll ? (
              <Ionicons name="albums-outline" size={13} color={colors.textSecondary} />
            ) : (
              <Text style={styles.workspaceDotText}>{workspace.name[0]?.toUpperCase()}</Text>
            )}
          </View>
          {/* Naming the scope rather than a workspace, so a mixed list is
              never mistaken for one workspace's contents. */}
          <Text style={styles.workspaceName}>{isAll ? 'All workspaces' : workspace.name}</Text>
          <Ionicons name="chevron-down" size={14} color={colors.textTertiary} />
        </Pressable>
        <SettingsButton />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        {/* Only draws when some other device announced a running session. */}
        <RemoteTimerBanner />
        {/* An app's question: during a break, or yesterday's day_end one. */}
        <PluginPrompts inBreak={inBreak} sessionId={breakFocusSessionId} pomosToday={pomosToday} />
        {display.status === 'idle' && (pendingBreak ? (
          <View style={styles.banner}>
            <BreakBanner
              variant="offer-break"
              taskTitle={pendingBreak.taskTitle}
              breakLabel={`${Math.round(pendingBreak.durationSeconds / 60)}m break`}
              onPrimary={startBreak}
              onSecondary={skipBreak}
            />
          </View>
        ) : pendingNextFocus ? (
          <View style={styles.banner}>
            <BreakBanner variant="break-over" taskTitle={pendingNextFocus.taskTitle} onPrimary={startNextFocus} onSecondary={dismissBreakDone} />
          </View>
        ) : (
          <UpNextCard
            title={upNext?.title ?? null}
            project={upNextProject}
            focusSeconds={display.focusSeconds}
            pomosToday={display.pomosToday}
            dailyGoal={display.dailyGoal}
            onChooseTask={() => setChoosing(true)}
            onStart={mode => {
              setChosen(undefined);
              void startAndFocus(mode, upNext?.id ?? null);
            }}
          />
        ))}

        <TodayVelocity
          velocity={velocity}
          trackedMinutes={trackedMinutesToday}
          // The idle card says them itself.
          pomos={display.status !== 'idle' || pendingBreak || pendingNextFocus ? { done: display.pomosToday, goal: display.dailyGoal } : undefined}
        />

        {settings.showMeetingsInToday && <NextMeeting meetings={meetings} />}

        <ReorderableSection
          title="Priorities"
          items={priorities}
          groupOf={t => t.workspaceId}
          keyOf={t => t.id}
          nameOf={t => t.title}
          onReorder={reorderTasks}
          renderItem={(t, r) => (
            <TaskRow
              title={t.title}
              ticket={t.ticketRef ?? undefined}
              meta={t.meta ?? ''}
              status={t.status}
              onPress={() => router.push(`/task/${t.id}`)}
              onLongPress={r.startReorder}
              onPlayPress={(display.status === 'idle' || canAttach) && !isResolvedStatus(t.status) ? () => requestStart(t.id, t.title) : undefined}
              onStatusPress={() => requestStatus(t.id, t.title, t.status, t.statusId)}
              {...rowProps(t)}
            />
          )}
          actions={[
            {
              icon: 'arrow-down',
              label: 'Move out of priorities',
              onPress: t => togglePriority(t.id, settings.maxPriorities),
            },
            { icon: 'calendar-outline', label: 'Move to This week', onPress: t => toggleThisWeek(t.id), enabled: t => !isResolvedStatus(t.status) },
          ]}
        />

        {(todayTasks.length > 0 || occurrences.length > 0) && (
          <>
            <ReorderableSection
              title="Today"
              items={todayTasks}
              groupOf={t => t.workspaceId}
              keyOf={t => t.id}
              nameOf={t => t.title}
              onReorder={reorderTasks}
              headerRight={<Text style={styles.sectionCount}>{todayTasks.length + occurrences.length}</Text>}
              // Today's recurring tasks belong to this list: pending ones lead
              // it, resolved ones close it. They don't take part in reordering.
              subheader={<>{occurrences.filter(o => !o.resolved).map(renderOccurrence)}</>}
              renderItem={(t, r) => (
                <TaskRow
                  title={t.title}
                  ticket={t.ticketRef ?? undefined}
                  meta={t.meta ?? ''}
                  status={t.status}
                  onPress={() => router.push(`/task/${t.id}`)}
                  onLongPress={r.startReorder}
                  onPlayPress={(display.status === 'idle' || canAttach) && !isResolvedStatus(t.status) ? () => requestStart(t.id, t.title) : undefined}
                  onStatusPress={() => requestStatus(t.id, t.title, t.status, t.statusId)}
                  {...rowProps(t)}
                />
              )}
              actions={[
                {
                  icon: 'star',
                  label: 'Move to priorities',
                  onPress: t => promoteToPriority(t.id),
                  enabled: t => !isResolvedStatus(t.status),
                },
                { icon: 'calendar-outline', label: 'Move to This week', onPress: t => toggleThisWeek(t.id), enabled: t => !isResolvedStatus(t.status) },
              ]}
            />
            {occurrences.filter(o => o.resolved).map(renderOccurrence)}
          </>
        )}


        <ThisWeekSection
          items={thisWeek}
          renderItem={t => (
            <TaskRow
              key={t.id}
              title={t.title}
              ticket={t.ticketRef ?? undefined}
              meta={t.meta ?? ''}
              status={t.status}
              onPress={() => router.push(`/task/${t.id}`)}
              onPlayPress={(display.status === 'idle' || canAttach) && !isResolvedStatus(t.status) ? () => requestStart(t.id, t.title) : undefined}
              onStatusPress={() => requestStatus(t.id, t.title, t.status, t.statusId)}
              {...rowProps(t)}
            />
          )}
        />

        {settings.showHabitsInToday && (
          <>
            <ReorderableSection
              title="Habits"
              items={pendingHabits}
              keyOf={h => h.id}
              nameOf={h => h.name}
              // Today shows only the habits scheduled for today and not yet
              // met, so the drop has to be re-slotted into the full list before
              // it is saved — otherwise the rest would fall out of the order
              // entirely. Habits are user-global, so this order is the same in
              // every workspace and under "All".
              onReorder={ids => reorderHabits(reorderSubset(habits.map(h => h.id), ids))}
              headerRight={<HabitStreak days={habitStreak} compact />}
              subheader={
                <View style={styles.habitWeek}>
                  <HabitWeek habits={dayRules} logOf={dayLogOf} today={today} weekStart={settings.weekStart} size={28} />
                </View>
              }
              renderItem={(habit, r) => renderHomeHabit(habit, r.startReorder)}
            />
            {pendingHabits.length === 0 && todaysHabits.length > 0 && (
              <Text style={styles.habitsAllDone}>All done for today 🎉</Text>
            )}
            {doneHabits.length > 0 && (
              <DoneToggle count={doneHabits.length} open={showDoneHabits} onToggle={() => setShowDoneHabits(v => !v)} />
            )}
            {showDoneHabits && doneHabits.map(habit => (
              <View key={habit.id} style={styles.habitDone}>{renderHomeHabit(habit)}</View>
            ))}
            {settings.showChallengesInToday && challengeHabits.length > 0 && (
              <>
                <DoneToggle
                  label="Challenges"
                  count={challengeHabits.length}
                  open={showChallenges}
                  onToggle={() => setShowChallenges(v => !v)}
                  note={challengesNeedYou > 0 ? `${challengesNeedYou} need${challengesNeedYou === 1 ? 's' : ''} you` : undefined}
                />
                {showChallenges && <ChallengesSection habits={challengeHabits} actions={challengeActions} compact headless />}
              </>
            )}
          </>
        )}

        <TodayApps />

        {/* Habits off Home: challenges keep their own section. */}
        {!settings.showHabitsInToday && settings.showChallengesInToday && (
          <ChallengesSection habits={challengeHabits} actions={challengeActions} compact />
        )}

      </ScrollView>

      <StartModePicker {...pickerProps} />
      <TaskPickerSheet
        visible={choosing}
        selectedId={upNext?.id ?? null}
        allowNone
        onPick={id => {
          setChosen(id);
          setChoosing(false);
        }}
        onClose={() => setChoosing(false)}
      />
      <StatusPicker {...statusPickerProps} />
      <MovePicker {...movePickerProps} />
      <Pressable accessibilityRole="button" style={styles.fab} onPress={addTaskSheet.open} accessibilityLabel="Add task">
        <Ionicons name="add" size={26} color={colors.surface} />
      </Pressable>
      <UndoToast {...toastProps} />

      <AddTaskModal {...addTaskSheet.modalProps} />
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
  workspace: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  workspaceDot: {
    width: 22,
    height: 22,
    borderRadius: 6,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  workspaceDotText: { color: colors.surface, fontSize: 11, fontWeight: '700' },
  workspaceName: { fontSize: 15, fontWeight: '600', color: colors.text },
  // 100, not 24: the add button floats over the bottom of this list, and the
  // last row has to be reachable underneath it. Matches the Tasks screen.
  scroll: { paddingHorizontal: 20, paddingBottom: 100 },
  habitWeek: { paddingVertical: 8, marginBottom: 4 },
  habitsAllDone: { fontSize: 13, color: colors.success, textAlign: 'center', paddingVertical: 8 },
  habitDone: { opacity: 0.6 },
  habitRowPaused: { backgroundColor: colors.warningSoft, borderRadius: 10 },
  habitPaused: { fontSize: 12, fontWeight: '600', color: colors.warning, marginTop: 1 },
  banner: { marginBottom: 12 },
  sectionCount: { ...type.sectionHeader, color: colors.textSecondary },
  fab: {
    position: 'absolute',
    right: 20,
    bottom: 24,
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.accent,
    shadowOpacity: 0.4,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  // The card holds the row and, while a habit's clock runs, the clock under it.
  habitCard: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  habitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  habitIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: colors.successSoft,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.success,
  },
  habitIconPending: { backgroundColor: colors.surface, borderColor: colors.border },
  habitNameBlock: { flex: 1, minWidth: 0 },
  habitName: { ...type.rowTitle, color: colors.text },
  habitSubtext: { ...type.secondary, color: colors.textTertiary, marginTop: 2 },
});
