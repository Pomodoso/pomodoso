import { taskScheduleLabel } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useLargeText } from '@/hooks/useLargeText';
import { AddTaskModal } from '@/components/AddTaskModal';
import { ProjectPicker } from '@/components/ProjectPicker';
import { ReorderableSection } from '@/components/ReorderableSection';
import { StartModePicker } from '@/components/StartModePicker';
import { StatusPicker } from '@/components/StatusPicker';
import { SettingsButton } from '@/components/SettingsButton';
import { TaskRow } from '@/components/TaskRow';
import { ThisWeekSection } from '@/components/ThisWeekSection';
import { isResolvedStatus, isUpdatedToday } from '@/constants/taskStatus';
import { colors } from '@/constants/theme';
import type { HistoryRange } from '@/hooks/useTaskHistory';
import { useTaskHistory } from '@/hooks/useTaskHistory';
import { useAddTask } from '@/hooks/useAddTask';
import { useProjects } from '@/hooks/useProjects';
import { useSettings } from '@/hooks/useSettings';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useStartPicker } from '@/hooks/useStartPicker';
import { useStatusPicker } from '@/hooks/useStatusPicker';
import { useTasks } from '@/hooks/useTasks';
import { useTimer } from '@/hooks/useTimer';
import { useTodayDate } from '@/hooks/useTodayDate';
import { formatRecurrenceLabel } from '@/utils/recurrence';
import { formatMinutes } from '@/utils/time';

type SubTab = 'backlog' | 'recurring' | 'history';

const RANGE_OPTIONS: { value: HistoryRange; label: string }[] = [
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
];

export default function TasksScreen() {
  const largeText = useLargeText();
  const { display, idleMode, setIdleMode, startSession, attachTask } = useTimer();
  // Same rule as Home: with a focus session running, a task's play button
  // points it at that task rather than trying to start a second one.
  const canAttach = display.status === 'active' && display.kind === 'focus';
  const { requestStart, pickerProps } = useStartPicker(async (mode, taskId) => {
    if (await startSession(mode, taskId)) router.push('/focus');
  }, canAttach ? attachTask : null);
  const { tasks, thisWeek, addTask, setTaskStatus, reorderTasks, togglePriority, toggleThisWeek } = useTasks();
  const { settings } = useSettings();
  const { requestStatus, pickerProps: statusPickerProps } = useStatusPicker(setTaskStatus);
  const { projects, addProject, updateProject, removeProject } = useProjects();
  const projectById = new Map(projects.map(p => [p.id, p]));
  const { workspaceId, isAll, workspaces } = useWorkspace();
  const addTaskSheet = useAddTask();
  const [subTab, setSubTab] = useState<SubTab>('backlog');
  // Play means start when idle, and attach-to-the-running-pomodoro while a
  // focus session is going — so the button has to stay available in both.
  const canStart = display.status === 'idle' || canAttach;

  // togglePriority refuses silently when the cap set in Settings is already
  // full; the cap is the whole point of the section, so say so rather than
  // leaving the tap looking broken.
  function promoteToPriority(id: string): void {
    if (togglePriority(id, settings.maxPriorities)) return;
    Alert.alert(
      'Priorities are full',
      `You can have up to ${settings.maxPriorities} priorities. Move one out first, or raise the limit in Settings.`,
    );
  }

  const today = useTodayDate();
  // Same "stays visible today" rule as Home: a priority/today task resolved
  // today stays under its section; once it rolls off (next day) or if it was
  // never marked, it lives in History instead. No task appears in more than
  // one section.
  const priorities = tasks.filter(t => t.isPriority && (!isResolvedStatus(t.status) || isUpdatedToday(t.updatedAt, today)));
  const todayTasks = tasks.filter(t => t.isToday && (!isResolvedStatus(t.status) || isUpdatedToday(t.updatedAt, today)));
  // Recurring templates are excluded the same way extension's backlog does
  // it (App.tsx: "templates live in Recurring section, not backlog"). Without
  // this a recurring task appeared twice on the same screen — once here and
  // once under Recurring below.
  const thisWeekIds = new Set(thisWeek.map(t => t.id));
  const backlog = tasks.filter(
    t => !t.isPriority && !t.isToday && !thisWeekIds.has(t.id) && !t.recurrenceRule && !isResolvedStatus(t.status),
  );
  // Manage all series separately, including ones not yet due.
  const recurringTemplates = tasks.filter(t => t.recurrenceRule);

  const history = useTaskHistory();

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>Tasks</Text>
        <View style={styles.headerActions}>
          {canStart && (
            <Pressable
              accessibilityRole="button"
              style={styles.modeBadge}
              onPress={() => setIdleMode(idleMode === 'pomodoro' ? 'stopwatch' : 'pomodoro')}
              accessibilityLabel={`Switch timer mode, now ${idleMode === 'pomodoro' ? 'Pomodoro' : 'Stopwatch'}`}
            >
              <Text style={styles.modeBadgeText}>{idleMode === 'pomodoro' ? '🍅 Pomodoro' : '⏱ Stopwatch'}</Text>
            </Pressable>
          )}
          <Ionicons name="search-outline" size={20} color={colors.textTertiary} accessibilityElementsHidden importantForAccessibility="no" />
          <SettingsButton />
        </View>
      </View>

      <View style={[styles.subTabRow, largeText && styles.subTabRowLarge]}>
        {(['backlog', 'recurring', 'history'] as const).map(t => (
          <Pressable key={t} style={[styles.subTabBtn, largeText && styles.subTabBtnLarge, subTab === t && styles.subTabBtnActive]} onPress={() => setSubTab(t)} accessibilityRole="tab" accessibilityState={{ selected: subTab === t }}>
            <Text style={[styles.subTabText, subTab === t && styles.subTabTextActive]}>{t === 'backlog' ? 'Backlog' : t === 'recurring' ? 'Recurring' : 'History'}</Text>
          </Pressable>
        ))}
      </View>

      {subTab === 'backlog' ? (
        <ScrollView contentContainerStyle={styles.scroll}>
          {priorities.length > 0 && (
            <>
              <ReorderableSection
                title="Today's priorities"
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
                    projectColor={t.projectId ? projectById.get(t.projectId)?.color : undefined}
                    onPress={() => router.push(`/task/${t.id}`)}
                    onLongPress={r.startReorder}
                    onPlayPress={canStart && !isResolvedStatus(t.status) ? () => requestStart(t.id, t.title) : undefined}
                    onStatusPress={() => requestStatus(t.id, t.title, t.status, t.statusId)}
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
            </>
          )}

          {todayTasks.length > 0 && (
            <>
              <ReorderableSection
                title="Today's tasks"
                items={todayTasks}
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
                    projectColor={t.projectId ? projectById.get(t.projectId)?.color : undefined}
                    onPress={() => router.push(`/task/${t.id}`)}
                    onLongPress={r.startReorder}
                    onPlayPress={canStart && !isResolvedStatus(t.status) ? () => requestStart(t.id, t.title) : undefined}
                    onStatusPress={() => requestStatus(t.id, t.title, t.status, t.statusId)}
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
                projectColor={t.projectId ? projectById.get(t.projectId)?.color : undefined}
                onPress={() => router.push(`/task/${t.id}`)}
                onPlayPress={canStart && !isResolvedStatus(t.status) ? () => requestStart(t.id, t.title) : undefined}
                onStatusPress={() => requestStatus(t.id, t.title, t.status, t.statusId)}
              />
            )}
          />

          {backlog.length > 0 && (
            <>
              <ReorderableSection
                title="Backlog"
                items={backlog}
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
                    projectColor={t.projectId ? projectById.get(t.projectId)?.color : undefined}
                    scheduledLabel={t.scheduledFor ? taskScheduleLabel(t.scheduledFor, today) : undefined}
                    onPress={() => router.push(`/task/${t.id}`)}
                    onLongPress={r.startReorder}
                    onPlayPress={canStart ? () => requestStart(t.id, t.title) : undefined}
                    onStatusPress={() => requestStatus(t.id, t.title, t.status, t.statusId)}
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
            </>
          )}
        </ScrollView>
      ) : subTab === 'recurring' ? (
        <ScrollView contentContainerStyle={styles.scroll}>
          <Text style={styles.groupTitle}>Recurring templates</Text>
          <Text style={{ color: colors.textTertiary }}>Edit the schedule here. Complete each task in Today.</Text>
          {recurringTemplates.map(t => (
            <TaskRow
              key={t.id}
              title={t.title}
              ticket={t.ticketRef ?? undefined}
              meta={t.recurrenceRule ? formatRecurrenceLabel(t.recurrenceRule) : ''}
              status={t.status}
              projectColor={t.projectId ? projectById.get(t.projectId)?.color : undefined}
              onPress={() => router.push(`/task/${t.id}`)}
            />
          ))}
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.scroll}>
          <View style={styles.rangeRow}>
            {RANGE_OPTIONS.map(opt => (
              <Pressable
                accessibilityRole="button"
                key={opt.value}
                style={[styles.filterChip, history.range === opt.value && styles.filterChipActive]}
                onPress={() => history.setRange(opt.value)}
                accessibilityState={{ selected: history.range === opt.value }}
              >
                <Text style={[styles.filterChipText, history.range === opt.value && styles.filterChipTextActive]}>{opt.label}</Text>
              </Pressable>
            ))}
          </View>

          {!history.hasAny ? (
            <Text style={styles.emptyText}>No completed tasks yet.</Text>
          ) : !history.hasFiltered ? (
            <Text style={styles.emptyText}>No items match your filters.</Text>
          ) : (
            <>
              {history.grandTotalMinutes > 0 && (
                <View style={styles.totalRow}>
                  <Text style={styles.totalLabel}>Total</Text>
                  <Text style={styles.totalValue}>{formatMinutes(history.grandTotalMinutes)}</Text>
                </View>
              )}

              {history.days.map(day => (
                <View key={day.date}>
                  <View style={styles.dayHeader}>
                    <Text style={styles.dayLabel}>{day.label}</Text>
                    {day.totalMinutes > 0 && <Text style={styles.dayMinutes}>{formatMinutes(day.totalMinutes)}</Text>}
                  </View>
                  {day.tasks.map(t => (
                    <TaskRow
                      key={t.id}
                      title={t.title}
                      ticket={t.ticketRef ?? undefined}
                      meta=""
                      status={t.status}
                      projectColor={t.projectId ? projectById.get(t.projectId)?.color : undefined}
                      onPress={() => router.push(`/task/${t.id}`)}
                      onStatusPress={recurringTemplates.some(series => series.id === t.id) ? undefined
                        : () => requestStatus(t.id, t.title, t.status, t.statusId)}
                    />
                  ))}
                </View>
              ))}
            </>
          )}
        </ScrollView>
      )}

      <Pressable accessibilityRole="button" style={styles.fab} onPress={addTaskSheet.open} accessibilityLabel="Add task">
        <Ionicons name="add" size={26} color={colors.surface} />
      </Pressable>

      <StartModePicker {...pickerProps} />
      <StatusPicker {...statusPickerProps} />
      <AddTaskModal {...addTaskSheet.modalProps} />
      <ProjectPicker {...addTaskSheet.projectPickerProps} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  pageTitle: { fontSize: 24, fontWeight: '700', color: colors.text },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  modeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modeBadgeText: { fontSize: 11.5, fontWeight: '600', color: colors.textSecondary },
  subTabRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 2,
    gap: 2,
    marginHorizontal: 20,
    marginBottom: 12,
  },
  subTabBtn: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 8 },
  subTabRowLarge: { flexDirection: 'column' },
  subTabBtnLarge: { flex: 0 },
  subTabBtnActive: { backgroundColor: colors.bg },
  subTabText: { fontSize: 13, fontWeight: '500', color: colors.textTertiary },
  subTabTextActive: { fontWeight: '700', color: colors.text },
  rangeRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  filterChipText: { fontSize: 12.5, fontWeight: '600', color: colors.textSecondary },
  filterChipTextActive: { color: colors.surface },
  scroll: { paddingHorizontal: 20, paddingBottom: 100 },
  groupTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textTertiary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginTop: 18,
    marginBottom: 8,
  },
  emptyText: { fontSize: 13.5, color: colors.textTertiary, textAlign: 'center', marginTop: 40 },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 16,
  },
  totalLabel: { fontSize: 12.5, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.4 },
  totalValue: { fontSize: 14, fontWeight: '700', color: colors.text },
  dayHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
    marginBottom: 6,
  },
  dayLabel: { fontSize: 12, fontWeight: '700', color: colors.textTertiary, textTransform: 'uppercase', letterSpacing: 0.6 },
  dayMinutes: { fontSize: 12, fontWeight: '600', color: colors.textTertiary },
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
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
});
