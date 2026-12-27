import { taskScheduleLabel } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AddTaskModal } from '@/components/AddTaskModal';
import { MovePicker } from '@/components/MovePicker';
import { ReorderableSection } from '@/components/ReorderableSection';
import { SettingsButton } from '@/components/SettingsButton';
import { StartModePicker } from '@/components/StartModePicker';
import { StatusPicker } from '@/components/StatusPicker';
import { TaskRow } from '@/components/TaskRow';
import { ThisWeekSection } from '@/components/ThisWeekSection';
import { UndoToast } from '@/components/UndoToast';
import { isResolvedStatus } from '@/constants/taskStatus';
import { colors, type } from '@/constants/theme';
import type { HistoryRange } from '@/hooks/useTaskHistory';
import { useTaskHistory } from '@/hooks/useTaskHistory';
import { useAddTask } from '@/hooks/useAddTask';
import { useProjects } from '@/hooks/useProjects';
import { useSettings } from '@/hooks/useSettings';
import { useStartPicker } from '@/hooks/useStartPicker';
import { useStatusPicker } from '@/hooks/useStatusPicker';
import { useTaskRows } from '@/hooks/useTaskRows';
import { useTasks } from '@/hooks/useTasks';
import { useTimer } from '@/hooks/useTimer';
import { useTodayDate } from '@/hooks/useTodayDate';
import { shortRecurrenceLabel } from '@/utils/recurrenceLabel';
import { matchesTask } from '@/utils/taskSearch';
import { formatMinutes } from '@/utils/time';

type Segment = 'open' | 'recurring' | 'history';

const SEGMENTS: { value: Segment; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'recurring', label: 'Recurring' },
  { value: 'history', label: 'History' },
];

const RANGE_OPTIONS: { value: HistoryRange; label: string }[] = [
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
];

export default function TasksScreen() {
  const { display, startSession, attachTask } = useTimer();
  // Same rule as Home: with a focus session running, a task's play button
  // points it at that task rather than trying to start a second one.
  const canAttach = display.status === 'active' && display.kind === 'focus';
  const { requestStart, pickerProps } = useStartPicker(async (mode, taskId) => {
    if (await startSession(mode, taskId)) router.push('/focus');
  }, canAttach ? attachTask : null);
  const taskApi = useTasks();
  const { tasks, thisWeek, setTaskStatus, reorderTasks } = taskApi;
  const { settings } = useSettings();
  const { requestStatus, pickerProps: statusPickerProps } = useStatusPicker(setTaskStatus);
  const { projects, addProject, updateProject, removeProject } = useProjects();
  const projectById = new Map(projects.map(p => [p.id, p]));
  const { rowProps, movePickerProps, toastProps } = useTaskRows(taskApi, {
    projects, requestStatus, statusConfig: settings.taskStatuses, maxPriorities: settings.maxPriorities,
  });
  const addTaskSheet = useAddTask();
  const [segment, setSegment] = useState<Segment>('open');
  // null while search is closed.
  const [query, setQuery] = useState<string | null>(null);
  // Play means start when idle, and attach-to-the-running-pomodoro while a
  // focus session is going — so the button has to stay available in both.
  const canStart = display.status === 'idle' || canAttach;
  const today = useTodayDate();

  // Priorities and Today live on the Today screen; here they're only counted.
  const inToday = tasks.filter(t => (t.isPriority || t.isToday) && !isResolvedStatus(t.status)).length;
  const thisWeekIds = new Set(thisWeek.map(t => t.id));
  // Recurring templates have their own segment.
  const waiting = tasks.filter(
    t => !t.isPriority && !t.isToday && !thisWeekIds.has(t.id) && !t.recurrenceRule && !isResolvedStatus(t.status),
  );
  const scheduled = waiting.filter(t => t.scheduledFor).sort((a, b) => a.scheduledFor!.localeCompare(b.scheduledFor!));
  const backlog = waiting.filter(t => !t.scheduledFor);
  // Manage all series separately, including ones not yet due.
  const recurringTemplates = tasks.filter(t => t.recurrenceRule);

  const history = useTaskHistory();
  const byId = new Map(tasks.map(t => [t.id, t]));

  type Task = (typeof tasks)[number];
  const matches = (t: Task) => matchesTask(query ?? '', t, t.projectId ? projectById.get(t.projectId)?.name : undefined);

  function row(t: Task, { startReorder, plain = false }: { startReorder?: () => void; plain?: boolean } = {}) {
    const rule = t.recurrenceRule;
    return (
      <TaskRow
        key={t.id}
        title={t.title}
        ticket={t.ticketRef ?? undefined}
        meta={rule ? `↻ ${shortRecurrenceLabel(rule)}` : plain ? '' : (t.meta ?? '')}
        status={t.status}
        scheduledLabel={!plain && t.scheduledFor ? taskScheduleLabel(t.scheduledFor, today) : undefined}
        onPress={() => router.push(`/task/${t.id}`)}
        onLongPress={startReorder}
        onPlayPress={!plain && !rule && canStart && !isResolvedStatus(t.status) ? () => requestStart(t.id, t.title) : undefined}
        {...rowProps(t)}
        // In History a tap asks first: reopening would drop the day it was done.
        {...(plain && {
          onComplete: undefined,
          onStatusPress: rule ? undefined : () => requestStatus(t.id, t.title, t.status, t.statusId),
        })}
      />
    );
  }

  // Lists that grow without end are virtualised. History rows carry only an id.
  function listedRow({ item, section }: { item: { id: string }; section: { plain?: boolean } }) {
    const t = byId.get(item.id);
    return t ? row(t, { plain: section.plain ?? false }) : null;
  }

  function searchSections() {
    if (!query?.trim()) return [];
    const open = tasks.filter(t => !t.recurrenceRule && !isResolvedStatus(t.status) && matches(t));
    const series = recurringTemplates.filter(matches);
    const shown = new Set([...open, ...series].map(t => t.id));
    const past = history.allDays.flatMap(d => d.tasks).filter(h => {
      const t = byId.get(h.id);
      return t && !shown.has(t.id) && matches(t);
    });
    return [
      { title: 'Open', data: open as { id: string }[] },
      { title: 'Recurring', data: series as { id: string }[] },
      { title: 'History', data: past as { id: string }[], plain: true },
    ].filter(section => section.data.length > 0);
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        {query === null ? (
          <>
            <Text style={styles.pageTitle} accessibilityRole="header">Tasks</Text>
            <View style={styles.headerActions}>
              <Pressable accessibilityRole="button" style={styles.headerBtn} onPress={() => setQuery('')} accessibilityLabel="Search tasks">
                <Ionicons name="search-outline" size={22} color={colors.text} />
              </Pressable>
              <SettingsButton />
            </View>
          </>
        ) : (
          <>
            <TextInput
              style={styles.search}
              value={query}
              onChangeText={setQuery}
              placeholder="Title, ticket or project"
              placeholderTextColor={colors.textTertiary}
              accessibilityLabel="Search tasks"
              autoFocus
              autoCorrect={false}
              returnKeyType="search"
              clearButtonMode="while-editing"
            />
            <Pressable accessibilityRole="button" style={styles.headerBtn} onPress={() => setQuery(null)} accessibilityLabel="Close search">
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </>
        )}
      </View>

      {query === null && (
        <View style={styles.segments}>
          {SEGMENTS.map(s => (
            <Pressable key={s.value} style={[styles.segment, segment === s.value && styles.segmentActive]} onPress={() => setSegment(s.value)} accessibilityRole="tab" accessibilityState={{ selected: segment === s.value }}>
              <Text style={[styles.segmentText, segment === s.value && styles.segmentTextActive]}>{s.label}</Text>
            </Pressable>
          ))}
        </View>
      )}

      {query !== null ? (
        <SectionList
          key="search"
          sections={searchSections()}
          keyExtractor={item => item.id}
          renderItem={listedRow}
          renderSectionHeader={({ section }) => <Text style={styles.groupTitle}>{section.title}</Text>}
          ListEmptyComponent={<Text style={styles.emptyText}>{query.trim() ? 'No tasks match.' : 'Search by title, ticket or project.'}</Text>}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        />
      ) : segment === 'open' ? (
        <ScrollView key="open" contentContainerStyle={styles.scroll}>
          {inToday > 0 && (
            <Pressable accessibilityRole="button" style={styles.todayLink} onPress={() => router.navigate('/')}>
              <Text style={styles.todayLinkText}>{inToday} in Today</Text>
              <Ionicons name="chevron-forward" size={14} color={colors.accent} />
            </Pressable>
          )}

          <ThisWeekSection items={thisWeek} renderItem={t => row(t)} />

          {scheduled.length > 0 && (
            <>
              <View style={styles.sectionRow}>
                <Text style={styles.sectionTitle}>Scheduled</Text>
                <Text style={styles.sectionTitle}>{scheduled.length}</Text>
              </View>
              {scheduled.map(t => row(t))}
            </>
          )}

          {backlog.length > 0 && (
            <ReorderableSection
              title="Backlog"
              showCount
              items={backlog}
              groupOf={t => t.workspaceId}
              keyOf={t => t.id}
              nameOf={t => t.title}
              onReorder={reorderTasks}
              renderItem={(t, r) => row(t, { startReorder: r.startReorder })}
            />
          )}

          {thisWeek.length + scheduled.length + backlog.length === 0 && (
            <Text style={styles.emptyText}>{inToday > 0 ? 'Nothing else waiting.' : 'No open tasks.'}</Text>
          )}
        </ScrollView>
      ) : segment === 'recurring' ? (
        <ScrollView key="recurring" contentContainerStyle={styles.scroll}>
          <Text style={styles.hint}>Edit the schedule here. Complete each task in Today.</Text>
          {recurringTemplates.map(t => row(t))}
        </ScrollView>
      ) : (
        <SectionList
          key="history"
          sections={history.days.map(day => ({ title: day.label, minutes: day.totalMinutes, data: day.tasks, plain: true }))}
          keyExtractor={item => item.id}
          renderItem={listedRow}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.scroll}
          renderSectionHeader={({ section }) => (
            <View style={styles.sectionRow}>
              <Text style={styles.sectionTitle}>{section.title}</Text>
              {section.minutes > 0 && <Text style={styles.sectionTitle}>{formatMinutes(section.minutes)}</Text>}
            </View>
          )}
          ListHeaderComponent={
            <>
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
              ) : history.grandTotalMinutes > 0 && (
                <View style={styles.totalRow}>
                  <Text style={styles.sectionTitle}>Total</Text>
                  <Text style={styles.totalValue}>{formatMinutes(history.grandTotalMinutes)}</Text>
                </View>
              )}
            </>
          }
        />
      )}

      <Pressable accessibilityRole="button" style={styles.fab} onPress={addTaskSheet.open} accessibilityLabel="Add task">
        <Ionicons name="add" size={26} color={colors.surface} />
      </Pressable>
      <UndoToast {...toastProps} />

      <StartModePicker {...pickerProps} />
      <StatusPicker {...statusPickerProps} />
      <MovePicker {...movePickerProps} />
      <AddTaskModal {...addTaskSheet.modalProps} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 20, paddingVertical: 6 },
  pageTitle: { ...type.screenTitle, flexShrink: 1, color: colors.text },
  headerBtn: { minWidth: 44, minHeight: 44, marginRight: -10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  search: {
    ...type.rowTitle,
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    color: colors.text,
  },
  cancelText: { ...type.button, color: colors.accent },
  segments: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingBottom: 6 },
  segment: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  segmentActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  segmentText: { ...type.button, color: colors.text },
  segmentTextActive: { color: colors.accent },
  scroll: { paddingHorizontal: 20, paddingBottom: 100 },
  todayLink: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, alignSelf: 'flex-start' },
  todayLinkText: { ...type.button, color: colors.accent },
  sectionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10, minHeight: 44 },
  sectionTitle: { ...type.sectionHeader, color: colors.textSecondary },
  groupTitle: { ...type.sectionHeader, color: colors.textSecondary, marginTop: 18, marginBottom: 4 },
  hint: { ...type.secondary, color: colors.textTertiary, marginTop: 10, marginBottom: 4 },
  rangeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6, marginBottom: 12 },
  filterChip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 22,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  filterChipText: { ...type.secondary, fontWeight: '600', color: colors.textSecondary },
  filterChipTextActive: { color: colors.surface },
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
    marginBottom: 6,
  },
  totalValue: { ...type.button, color: colors.text },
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
