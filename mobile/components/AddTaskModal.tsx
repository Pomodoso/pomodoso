import type { TaskPlacement } from '@pomodoso/types';
import { useState, type ComponentProps } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ProjectPicker } from '@/components/ProjectPicker';
import { WhenPicker } from '@/components/WhenPicker';
import { colors } from '@/constants/theme';
import type { ProjectRow, WorkspaceRow } from '@/db/schema';
import { useTodayDate } from '@/hooks/useTodayDate';

interface AddTaskModalProps {
  visible: boolean;
  /** The few projects offered as chips, already scoped to `workspaceId`. */
  projects: ProjectRow[];
  /** Whether the workspace has any project, shown as a chip or not. */
  hasProjects: boolean;
  selectedProjectId: string | null;
  onProjectChange: (id: string | null) => void;
  /** Offered only under "All workspaces", where there is no active workspace
   *  to infer a target from. Empty otherwise. Switching one clears the
   *  selected project in the parent, since a project belongs to exactly one
   *  workspace and the old choice can't survive the move. */
  workspaces: WorkspaceRow[];
  workspaceId: string;
  onWorkspaceChange: (id: string) => void;
  placement: TaskPlacement;
  onPlacementChange: (placement: TaskPlacement) => void;
  scheduledFor: string | null;
  onDateChange: (date: string) => void;
  /** Why Priority can't be picked, or null when it can. */
  priorityBlockedReason: string | null;
  onRequestProject: () => void;
  /** The full project list, opened by More…. */
  projectPicker: ComponentProps<typeof ProjectPicker>;
  onSubmit: (title: string) => void;
  onCancel: () => void;
}

export function AddTaskModal({
  visible, projects, hasProjects, selectedProjectId, onProjectChange, workspaces, workspaceId, onWorkspaceChange,
  placement, onPlacementChange, scheduledFor, onDateChange, priorityBlockedReason, onRequestProject, projectPicker, onSubmit, onCancel,
}: AddTaskModalProps) {
  const insets = useSafeAreaInsets();
  const today = useTodayDate();
  const [title, setTitle] = useState('');

  function handleSubmit(): void {
    if (!title.trim()) return;
    onSubmit(title);
    setTitle('');
  }

  function handleCancel(): void {
    setTitle('');
    onCancel();
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleCancel}>
      {/* The sheet sits at the bottom, so the keyboard covered the very field
          it opens for. Padding rather than position: the sheet is already
          bottom-anchored and position would fight its own layout. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Pressable accessible={false} style={[styles.backdrop, { paddingTop: insets.top }]} onPress={handleCancel}>
        <Pressable accessible={false} style={styles.sheet} onPress={e => e.stopPropagation()} onAccessibilityEscape={handleCancel}>
          <View style={styles.header}>
            <Text style={styles.heading} accessibilityRole="header" maxFontSizeMultiplier={1.6}>New task</Text>
            <Pressable accessibilityRole="button" style={styles.cancel} onPress={handleCancel}>
              <Text style={styles.cancelText} maxFontSizeMultiplier={1.6}>Cancel</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} keyboardShouldPersistTaps="handled">
            <TextInput
              style={styles.input}
              accessibilityLabel="Task title"
              placeholder="What do you need to do?"
              placeholderTextColor={colors.textTertiary}
              value={title}
              onChangeText={setTitle}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={handleSubmit}
            />
            {workspaces.length > 0 && (
              <>
                <Text style={styles.label}>Workspace</Text>
                <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.wsRow}>
                  {workspaces.map(w => (
                    <Chip key={w.id} label={w.name} color={w.color} selected={w.id === workspaceId} onPress={() => onWorkspaceChange(w.id)} />
                  ))}
                </ScrollView>
              </>
            )}
            <Text style={styles.label}>When?</Text>
            {/* Remounted on each opening, so the calendar starts closed. */}
            {visible && (
              <WhenPicker
                placement={placement}
                scheduledFor={scheduledFor}
                today={today}
                blocked={{ priority: priorityBlockedReason }}
                onPlacement={onPlacementChange}
                onDate={onDateChange}
              />
            )}
            <Text style={styles.label}>Project</Text>
            <View style={styles.chips}>
              {projects.map(p => (
                <Chip
                  key={p.id}
                  label={p.name}
                  color={p.color}
                  selected={p.id === selectedProjectId}
                  onPress={() => onProjectChange(p.id === selectedProjectId ? null : p.id)}
                />
              ))}
              <Chip label={hasProjects ? 'More…' : '+ Add project'} a11y={hasProjects ? 'More projects' : 'Add project'} onPress={() => { Keyboard.dismiss(); onRequestProject(); }} />
            </View>
          </ScrollView>
          {/* Outside the scroll view, so it stays in reach with the keyboard
              or the calendar up. */}
          <View style={{ paddingTop: 10, paddingBottom: Math.max(16, insets.bottom) }}>
            <Pressable accessibilityRole="button" style={[styles.addBtn, !title.trim() && styles.off]} onPress={handleSubmit} disabled={!title.trim()}>
              <Text style={styles.addBtnText}>Add task</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
      </KeyboardAvoidingView>
      {/* Inside this modal: iOS doesn't present a second one beside it. */}
      <ProjectPicker {...projectPicker} />
    </Modal>
  );
}

/** `selected` is left out for chips that open something instead of being picked. */
function Chip({ label, color, selected, onPress, a11y = label }: {
  label: string;
  color?: string;
  selected?: boolean;
  onPress: () => void;
  a11y?: string;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      style={[styles.chip, selected && styles.chipOn]}
      onPress={onPress}
      accessibilityLabel={a11y}
      accessibilityState={selected === undefined ? {} : { selected }}
    >
      {color && <View style={[styles.dot, { backgroundColor: color }]} />}
      <Text style={[styles.chipText, selected && styles.chipTextOn]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(26,26,23,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '100%',
    flexShrink: 1,
    paddingTop: 8,
    paddingHorizontal: 20,
  },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' },
  heading: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  cancel: { minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  cancelText: { fontSize: 15, fontWeight: '700', color: colors.textSecondary },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { gap: 8, paddingBottom: 4 },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 14,
    fontSize: 16,
    color: colors.text,
  },
  label: { fontSize: 13, fontWeight: '700', color: colors.textSecondary, marginTop: 6 },
  wsRow: { gap: 8, paddingRight: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    maxWidth: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  chipOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipText: { flexShrink: 1, fontSize: 14, fontWeight: '600', color: colors.text },
  chipTextOn: { color: colors.accent, fontWeight: '700' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  addBtn: { backgroundColor: colors.accent, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  off: { opacity: 0.5 },
  addBtnText: { fontSize: 15, fontWeight: '700', color: colors.surface },
});
