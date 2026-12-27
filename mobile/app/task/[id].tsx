import { Ionicons } from '@expo/vector-icons';
import { recurringToday, resolveTaskStatus, taskPlacementOf, taskTicketIdChange, type TaskPlacement, type TaskTicketIdDraft } from '@pomodoso/types';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { LinksEditor } from '@/components/LinksEditor';
import { NotesEditor } from '@/components/NotesEditor';
import { ProjectPicker } from '@/components/ProjectPicker';
import { RecurrenceFormModal } from '@/components/RecurrenceFormModal';
import { StatusPicker } from '@/components/StatusPicker';
import { TaskActionBar } from '@/components/TaskActionBar';
import { WhenPicker, whenDateLabel } from '@/components/WhenPicker';
import { isResolvedStatus, isUpdatedToday, STATUS_DOT_COLOR } from '@/constants/taskStatus';
import { DescriptionEditor } from '@/components/DescriptionEditor';
import { colors, fontMono } from '@/constants/theme';
import { useLargeText } from '@/hooks/useLargeText';
import { useProjectPicker } from '@/hooks/useProjectPicker';
import { useProjects } from '@/hooks/useProjects';
import { useSaveOnLeave } from '@/hooks/useSaveOnLeave';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useSettings } from '@/hooks/useSettings';
import { useStatusPicker } from '@/hooks/useStatusPicker';
import { useTasks } from '@/hooks/useTasks';
import { useTodayDate } from '@/hooks/useTodayDate';
import { formatRecurrenceLabel } from '@/utils/recurrence';
import { creditedStart, formatMinutes, secondsBetween } from '@/utils/time';

function TaskTicketIdEditor({ saved, onSave, onLeave }: {
  saved: string;
  onSave: (value: string | null) => void;
  onLeave: (draft: TaskTicketIdDraft) => void;
}) {
  const [draft, setDraft] = useState<TaskTicketIdDraft | null>(null);
  const [adding, setAdding] = useState(false);
  useSaveOnLeave(() => {
    if (!draft) return;
    onLeave(draft);
    setDraft(null);
    // Coming back, the field is still there even if it was just emptied.
    setAdding(true);
  });

  if (!saved && !draft && !adding) {
    return (
      <Pressable accessibilityRole="button" style={styles.ticketAdd} onPress={() => setAdding(true)} accessibilityLabel="Add ticket ID">
        <Ionicons name="add" size={14} color={colors.textTertiary} />
        <Text style={styles.addFieldBtnText}>Add ticket ID</Text>
      </Pressable>
    );
  }
  return (
    <TextInput
      style={styles.ticketInput}
      accessibilityLabel="Ticket ID"
      value={draft?.text ?? saved}
      onChangeText={text => setDraft({ original: draft?.original ?? saved, text })}
      onBlur={() => {
        const next = taskTicketIdChange(draft, saved);
        setDraft(null);
        setAdding(false);
        if (next !== undefined) onSave(next);
      }}
      placeholder="e.g. INT-455"
      placeholderTextColor={colors.textTertiary}
      autoCapitalize="characters"
      autoCorrect={false}
    />
  );
}

/** One property of the task: its name, its value, and a tap to change it. */
function FieldRow({ label, a11y, value, dot, first, expanded, onPress }: {
  label: string;
  a11y: string;
  value: string;
  dot?: string | undefined;
  first?: boolean;
  expanded?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const largeText = useLargeText();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={expanded === undefined ? {} : { expanded }}
      style={[styles.field, !first && styles.fieldDivider]}
      onPress={onPress}
    >
      <Text style={[styles.fieldLabel, largeText && { flexBasis: '100%' }]}>{label}</Text>
      <View style={[styles.fieldValue, largeText && { justifyContent: 'flex-start' }]}>
        {dot && <View style={[styles.dot, { backgroundColor: dot }]} />}
        <Text style={styles.fieldValueText}>{value}</Text>
        <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={15} color={colors.textTertiary} />
      </View>
    </Pressable>
  );
}

// The extension's entry point for editing project/priority is its task
// detail screen — mobile didn't have one (see #31's known gap), which also
// meant isPriority had no UI at all, write-only from seed data. This closes
// both: reassigning a project after creation, and toggling priority.
export default function TaskDetailScreen() {
  const { id, occurrence: routeOccurrence } = useLocalSearchParams<{ id: string; occurrence?: string }>();
  const { tasks, sessions, setTaskStatus, updateTask, saveTextEdit, togglePriority, priorityCount, toggleToday, thisWeek, toggleThisWeek, scheduleTask, setRecurrence, setLinks, setNoteEntries, addManualTime, removeTimeEntry, removeTask } =
    useTasks();
  const insets = useSafeAreaInsets();
  const [whenVisible, setWhenVisible] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [recurrenceModalVisible, setRecurrenceModalVisible] = useState(false);
  const { projects, addProject, updateProject, removeProject } = useProjects();
  const { workspaces } = useWorkspace();
  const { settings } = useSettings();
  const today = useTodayDate();
  const task = tasks.find(t => t.id === id);

  const { requestStatus, pickerProps: statusPickerProps } = useStatusPicker(setTaskStatus);
  const { requestProject, pickerProps: projectPickerProps } = useProjectPicker(projectId => {
    if (task) updateTask(task.id, { projectId });
  });

  // What's being typed, and the title it started from: if the stored one has
  // changed since (sync), that one is shown and kept.
  const [titleDraft, setTitleDraft] = useState<{ original: string; text: string } | null>(null);
  const title = titleDraft && titleDraft.original === task?.title ? titleDraft.text : (task?.title ?? '');
  useSaveOnLeave(() => {
    // An emptied title stays in the field: there's nothing to save yet.
    // By the route's id: the task may have left the visible workspace.
    if (!titleDraft?.text.trim()) return;
    saveTextEdit(id, 'title', titleDraft.original, titleDraft.text);
    setTitleDraft(null);
  });

  const [description, setDescription] = useState(task?.description ?? '');
  const [showDescription, setShowDescription] = useState(!!task?.description);
  useEffect(() => {
    if (task) {
      setDescription(task.description ?? '');
      setShowDescription(!!task.description);
    }
  }, [task?.id, task?.description]);

  const [addTimeVisible, setAddTimeVisible] = useState(false);
  const [addHours, setAddHours] = useState('');
  const [addMinutes, setAddMinutes] = useState('');

  if (!task) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.header}>
          <BackButton />
        </View>
        <Text style={styles.notFound}>Task not found.</Text>
      </SafeAreaView>
    );
  }

  const project = task.projectId ? projects.find(p => p.id === task.projectId) : undefined;
  const priorityLimitReached = !task.isPriority && priorityCount >= settings.maxPriorities;
  // A resolved task can't be ADDED to Priority/Today (matches extension —
  // that action only exists on backlog rows, never on done/cancelled tasks;
  // see useTasks.ts's togglePriority/toggleToday for why). Removal (already
  // a member) stays allowed regardless of status.
  const taskResolved = isResolvedStatus(task.status);
  const occurrence = task.recurrenceRule ? routeOccurrence : undefined;
  const pending = occurrence && task.recurrenceRule && recurringToday(task.recurrenceRule, task.completedOccurrences, today)
    .some(row => row.occurrence === occurrence && !row.resolved);
  const inThisWeek = thisWeek.some(t => t.id === task.id);
  const placement: TaskPlacement = inThisWeek ? 'week' : taskPlacementOf({
    recurring: !!task.recurrenceRule, inPriorities: task.isPriority, inToday: task.isToday,
  });
  const whenText = task.scheduledFor && placement === 'backlog'
    ? whenDateLabel(task.scheduledFor, today)
    : { priority: '★ Priority today', today: 'Today', week: 'This week', backlog: 'Backlog' }[placement];
  const resolvedReason = taskResolved ? 'Completed tasks can’t be added' : null;
  const statusLabel = resolveTaskStatus(task.status, task.statusId, settings.taskStatuses).label;
  const workspace = workspaces.find(w => w.id === task.workspaceId);
  // Same inclusion rule as useTasks.ts's stats/useTaskHistory's loggedFor —
  // only completed/interrupted focus sessions represent real logged time.
  const taskSessions = sessions
    .filter(s => s.taskId === task.id && s.kind === 'focus' && (s.status === 'completed' || s.status === 'interrupted') && s.endedAt)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const timeLine = taskSessions.length > 0 ? `${task.meta} tracked` : task.meta;

  // Each move goes through the same toggle the lists use, which also keeps the
  // places exclusive and marks the workspace's order for sync.
  function moveTo(to: TaskPlacement): void {
    if (!task) return;
    if (to === 'priority') {
      // togglePriority enforces the maxPriorities cap itself (mirrors
      // extension's addToPriorities) and returns false when it refused.
      if (!task.isPriority && !togglePriority(task.id, settings.maxPriorities)) {
        Alert.alert(
          'Priority limit reached',
          `You can only have ${settings.maxPriorities} priority task${settings.maxPriorities === 1 ? '' : 's'} at once. Remove one first, or raise the limit in Settings.`,
        );
      }
    } else if (to === 'today') {
      if (!task.isToday) toggleToday(task.id);
    } else if (to === 'week') {
      if (!inThisWeek) toggleThisWeek(task.id);
    } else {
      if (task.isPriority) togglePriority(task.id, settings.maxPriorities);
      else if (task.isToday) toggleToday(task.id);
      else if (inThisWeek) toggleThisWeek(task.id);
      // Choosing the Backlog drops the day too.
      if (task.scheduledFor) scheduleTask(task.id, null);
    }
  }

  function handleTitleBlur(): void {
    if (task && titleDraft) saveTextEdit(task.id, 'title', titleDraft.original, titleDraft.text);
    setTitleDraft(null);
  }

  // Saved as typed, not trimmed: a format applied mid-edit commits too, and
  // trimming then would turn a fresh bullet's "- " into "-". Only a
  // description that is all whitespace is cleared.
  function commitDescription(value: string): void {
    if (!task) return;
    const next = value.trim() ? value : null;
    if (next !== (task.description ?? null)) {
      updateTask(task.id, { description: next });
    }
  }

  function handleAddTime(): void {
    if (!task) return;
    const h = parseInt(addHours, 10) || 0;
    const m = parseInt(addMinutes, 10) || 0;
    const seconds = h * 3600 + m * 60;
    // parseInt can return Infinity for a sufficiently long pasted digit
    // string, which passes seconds > 0 — addManualTime's Date math would
    // then throw on toISOString() instead of recording or rejecting it.
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    addManualTime(task.id, seconds);
    setAddHours('');
    setAddMinutes('');
    setAddTimeVisible(false);
  }

  function handleDelete(): void {
    if (!task) return;
    Alert.alert('Delete task?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          // Awaited before navigating away: this screen has no play button
          // of its own, so staying here until deletion (including any
          // notification cancellation) fully completes means there's no
          // window where the user could reach a play button for this task
          // elsewhere while it's still being deleted.
          void (async () => {
            await removeTask(task.id);
            router.back();
          })();
        },
      },
    ]);
  }

  function openMenu(): void {
    Alert.alert('Task options', undefined, [
      { text: 'Delete task', style: 'destructive', onPress: handleDelete },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <BackButton />
        <Pressable accessibilityRole="button" style={styles.menuBtn} onPress={openMenu} accessibilityLabel="Task options">
          <Ionicons name="ellipsis-horizontal" size={22} color={colors.text} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <TextInput accessibilityLabel="Title" style={styles.titleInput} value={title} onChangeText={text => setTitleDraft(d => ({ original: d?.original === task.title ? d.original : task.title, text }))} onBlur={handleTitleBlur} multiline />

        <View style={styles.metaRow}>
          <TaskTicketIdEditor
            key={task.id}
            saved={task.ticketRef ?? ''}
            onSave={ticketRef => updateTask(task.id, { ticketRef })}
            onLeave={draft => saveTextEdit(task.id, 'ticketRef', draft.original, draft.text)}
          />
          <Text style={styles.metaText}>{timeLine}</Text>
        </View>

        <View style={styles.group}>
          {(!task.recurrenceRule || pending) && (
            <FieldRow
              first
              label={pending ? `Status · ${occurrence}` : 'Status'}
              a11y={`Change status${pending ? ` for ${occurrence}` : ''}, ${statusLabel}`}
              value={statusLabel}
              dot={STATUS_DOT_COLOR[task.status]}
              onPress={() => requestStatus(task.id, task.title, task.status, task.statusId, occurrence)}
            />
          )}
          {/* A series has its own days, so it has no "When". */}
          {!task.recurrenceRule && (
            <FieldRow label="When" a11y={`Change when, ${whenText.replace('★ ', '')}`} value={whenText} onPress={() => setWhenVisible(true)} />
          )}
          <FieldRow
            first={!!task.recurrenceRule && !pending}
            label="Project"
            a11y={`Change project, ${project?.name ?? 'No project'}`}
            value={project?.name ?? 'No project'}
            dot={project?.color}
            onPress={() => requestProject(task.projectId)}
          />
          <FieldRow
            label="Repeat"
            a11y={`Edit recurrence, ${task.recurrenceRule ? formatRecurrenceLabel(task.recurrenceRule) : 'Not recurring'}`}
            value={task.recurrenceRule ? formatRecurrenceLabel(task.recurrenceRule) : 'Never'}
            onPress={() => setRecurrenceModalVisible(true)}
          />
          {workspaces.length > 1 && (
            <FieldRow
              label="Workspace"
              a11y={`Change workspace, ${workspace?.name ?? ''}`}
              value={workspace?.name ?? ''}
              dot={workspace?.color}
              expanded={workspaceOpen}
              onPress={() => setWorkspaceOpen(o => !o)}
            />
          )}
          {/* Moving a task clears its project and its Today/Priority
              membership — both belong to the workspace it is leaving. That
              happens in updateTask, which also marks both workspaces'
              orders dirty so the old one learns the task left its list. */}
          {workspaces.length > 1 && workspaceOpen && (
            <View style={styles.wsRow}>
              {workspaces.map(w => (
                <Pressable
                  accessibilityRole="button"
                  key={w.id}
                  style={[styles.wsChip, w.id === task.workspaceId && styles.wsChipActive]}
                  onPress={() => { if (w.id !== task.workspaceId) updateTask(task.id, { workspaceId: w.id }); }}
                  accessibilityLabel={`Move to workspace ${w.name}`}
                  accessibilityState={{ selected: w.id === task.workspaceId }}
                >
                  <View style={[styles.dot, { backgroundColor: w.color }]} />
                  <Text style={[styles.wsChipText, w.id === task.workspaceId && styles.wsChipTextActive]}>{w.name}</Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>

        {showDescription ? (
          <DescriptionEditor value={description} onChange={setDescription} onCommit={commitDescription} />
        ) : (
          <Pressable accessibilityRole="button" style={styles.descriptionAdd} onPress={() => setShowDescription(true)} accessibilityLabel="Add description">
            <Text style={styles.descriptionAddText}>Add a description</Text>
          </Pressable>
        )}

        <Text style={styles.sectionLabel} accessibilityRole="header">Notes</Text>
        <NotesEditor notes={task.noteEntries} onChange={next => setNoteEntries(task.id, next)} />

        <Text style={styles.sectionLabel} accessibilityRole="header">Links</Text>
        <LinksEditor links={task.links} onChange={next => setLinks(task.id, next)} />

        <Text style={styles.sectionLabel} accessibilityRole="header">Time</Text>

        {addTimeVisible ? (
          <View style={styles.addTimeForm}>
            <TextInput
              style={styles.addTimeInput}
              accessibilityLabel="Hours"
              value={addHours}
              onChangeText={setAddHours}
              keyboardType="number-pad"
              placeholder="0"
              placeholderTextColor={colors.textTertiary}
            />
            <Text style={styles.addTimeUnit}>h</Text>
            <TextInput
              style={styles.addTimeInput}
              accessibilityLabel="Minutes"
              value={addMinutes}
              onChangeText={setAddMinutes}
              keyboardType="number-pad"
              placeholder="0"
              placeholderTextColor={colors.textTertiary}
            />
            <Text style={styles.addTimeUnit}>m</Text>
            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button" onPress={handleAddTime} accessibilityLabel="Add time entry">
              <Text style={styles.addFormBtnAccent}>Add</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setAddTimeVisible(false);
                setAddHours('');
                setAddMinutes('');
              }}
            >
              <Text style={styles.addFormBtnMuted}>Cancel</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable accessibilityRole="button" style={styles.addFieldBtn} onPress={() => setAddTimeVisible(true)} accessibilityLabel="Add time">
            <Ionicons name="add" size={14} color={colors.textTertiary} />
            <Text style={styles.addFieldBtnText}>Add time</Text>
          </Pressable>
        )}

        {taskSessions.map(s => (
          <View key={s.id} style={styles.sessionRow}>
            <Text style={styles.sessionDate} numberOfLines={1}>
              {new Date(s.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
            </Text>
            <Text style={styles.sessionMode}>{s.mode === 'pomodoro' ? '🍅' : s.mode === 'manual' ? 'manual' : '⏱'}</Text>
            <Text style={styles.sessionDuration}>{formatMinutes(Math.round(secondsBetween(creditedStart(s), s.endedAt!) / 60))}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Delete time entry, ${formatMinutes(Math.round(secondsBetween(creditedStart(s), s.endedAt!) / 60))} on ${new Date(s.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`}
              hitSlop={8}
              style={styles.sessionDelete}
              onPress={() => Alert.alert('Delete time entry?', 'This removes the logged time from this task.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: () => {
                  try { removeTimeEntry(task.id, s.id); }
                  catch { Alert.alert('Could not delete the entry', 'Please try again.'); }
                } },
              ])}
            >
              <Ionicons name="trash-outline" size={16} color={colors.textSecondary} />
            </Pressable>
          </View>
        ))}
      </ScrollView>

      <TaskActionBar
        taskId={task.id}
        title={task.title}
        workspaceId={task.workspaceId}
        resolved={task.recurrenceRule ? !!occurrence && !pending : taskResolved}
        onDone={(task.recurrenceRule ? pending : !taskResolved) ? () => setTaskStatus(task.id, 'done', undefined, occurrence) : undefined}
        onReopen={!task.recurrenceRule && taskResolved ? () => setTaskStatus(task.id, 'todo') : undefined}
      />

      <Modal visible={whenVisible} transparent animationType="fade" onRequestClose={() => setWhenVisible(false)}>
        <Pressable accessible={false} style={[styles.backdrop, { paddingTop: insets.top }]} onPress={() => setWhenVisible(false)}>
          <Pressable accessible={false} style={[styles.sheet, { paddingBottom: Math.max(16, insets.bottom) }]} onPress={e => e.stopPropagation()} onAccessibilityEscape={() => setWhenVisible(false)}>
            <Text style={styles.sheetTitle} accessibilityRole="header">When?</Text>
            <ScrollView style={styles.sheetBody}>
              {whenVisible && (
                <WhenPicker
                  placement={placement}
                  scheduledFor={placement === 'backlog' ? task.scheduledFor : null}
                  today={today}
                  blocked={{
                    priority: task.isPriority ? null : resolvedReason ?? (priorityLimitReached ? `Priorities full (max ${settings.maxPriorities})` : null),
                    today: resolvedReason,
                    week: resolvedReason,
                    date: resolvedReason,
                  }}
                  onPlacement={moveTo}
                  onDate={date => scheduleTask(task.id, date)}
                />
              )}
            </ScrollView>
            <Pressable accessibilityRole="button" style={styles.sheetDone} onPress={() => setWhenVisible(false)}>
              <Text style={styles.sheetDoneText}>Done</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <StatusPicker {...statusPickerProps} />
      {/* The task's own workspace, which under "All workspaces" is not the
          active one. */}
      <ProjectPicker
        {...projectPickerProps}
        projects={projects.filter(p => p.workspaceId === task.workspaceId)}
        onCreate={(name, color) => addProject(name, color, task.workspaceId)}
        onUpdate={updateProject}
        onRemove={removeProject}
      />
      <RecurrenceFormModal
        visible={recurrenceModalVisible}
        initialRule={task.recurrenceRule}
        onSave={rule => {
          setRecurrence(task.id, rule);
          if (!rule && routeOccurrence) router.setParams({ occurrence: undefined });
          setRecurrenceModalVisible(false);
        }}
        onCancel={() => setRecurrenceModalVisible(false)}
      />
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
    minHeight: 48,
  },
  menuBtn: { width: 44, height: 44, alignItems: 'flex-end', justifyContent: 'center' },
  notFound: { textAlign: 'center', marginTop: 40, fontSize: 14, color: colors.textTertiary },
  scroll: { paddingHorizontal: 20, paddingBottom: 32 },
  titleInput: {
    fontSize: 23,
    fontWeight: '700',
    color: colors.text,
    marginTop: 4,
    marginBottom: 8,
    padding: 0,
  },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, marginBottom: 14 },
  ticketAdd: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  ticketInput: {
    backgroundColor: colors.infoSoft,
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    fontFamily: fontMono,
    fontSize: 13,
    fontWeight: '700',
    color: colors.info,
    minWidth: 90,
  },
  metaText: { fontSize: 13, color: colors.textSecondary },
  group: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12, marginBottom: 16 },
  field: { minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4, paddingHorizontal: 14, paddingVertical: 12 },
  fieldDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  fieldLabel: { fontSize: 16, fontWeight: '500', color: colors.text },
  fieldValue: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6 },
  fieldValueText: { flexShrink: 1, fontSize: 15, color: colors.textSecondary },
  dot: { width: 10, height: 10, borderRadius: 5 },
  wsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 14, paddingBottom: 12 },
  wsChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    minHeight: 44, paddingVertical: 8, paddingHorizontal: 14,
    borderRadius: 999, borderWidth: 1, borderColor: colors.border,
  },
  wsChipActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  wsChipText: { fontSize: 14, color: colors.textSecondary },
  wsChipTextActive: { color: colors.accent, fontWeight: '700' },
  descriptionAdd: { minHeight: 48, justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 18 },
  descriptionAddText: { fontSize: 15, color: colors.textTertiary },
  sectionLabel: { fontSize: 13, fontWeight: '700', color: colors.textSecondary, marginTop: 4, marginBottom: 8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(26,26,23,0.4)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '100%', flexShrink: 1, backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20 },
  sheetTitle: { fontSize: 13, fontWeight: '700', color: colors.textSecondary, marginBottom: 12 },
  sheetBody: { flexGrow: 0, flexShrink: 1 },
  sheetDone: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.accent, marginTop: 12, paddingVertical: 12 },
  sheetDoneText: { fontSize: 15, fontWeight: '700', color: colors.surface },
  addFieldBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, marginBottom: 18 },
  addFieldBtnText: { fontSize: 13, color: colors.textTertiary },
  addTimeForm: {
    flexWrap: 'wrap',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 10,
    marginBottom: 8,
  },
  addTimeInput: {
    minWidth: 44,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 13,
    textAlign: 'center',
    color: colors.text,
  },
  addTimeUnit: { fontSize: 12, color: colors.textTertiary },
  addFormBtnAccent: { fontSize: 13, fontWeight: '600', color: colors.accent },
  addFormBtnMuted: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  sessionDate: { flex: 1, fontSize: 12, color: colors.textTertiary },
  sessionMode: { fontSize: 11, color: colors.textTertiary },
  sessionDuration: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  sessionDelete: { minWidth: 32, minHeight: 32, alignItems: 'center', justifyContent: 'center' },
});
