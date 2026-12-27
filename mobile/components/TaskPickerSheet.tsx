import { recurringToday } from '@pomodoso/types';
import { memo } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { isResolvedStatus } from '@/constants/taskStatus';
import { colors, type } from '@/constants/theme';
import { useTasks } from '@/hooks/useTasks';
import { useTodayDate } from '@/hooks/useTodayDate';

interface TaskPickerSheetProps {
  visible: boolean;
  selectedId: string | null;
  /** Offers "No task" (choosing what the next session is for). */
  allowNone?: boolean;
  onPick: (taskId: string | null) => void;
  onClose: () => void;
}

/** Which task to work on: priorities, then Today (its pending recurring tasks
 *  first), This week and the rest. */
export const TaskPickerSheet = memo(function TaskPickerSheet(props: TaskPickerSheetProps): React.JSX.Element {
  return (
    <Modal visible={props.visible} transparent animationType="fade" onRequestClose={props.onClose}>
      {props.visible && <Sheet {...props} />}
    </Modal>
  );
});

function Sheet({ selectedId, allowNone, onPick, onClose }: TaskPickerSheetProps): React.JSX.Element {
  const { tasks, thisWeek } = useTasks();
  const today = useTodayDate();
  // A recurring task's own status says nothing: its occurrences do.
  const recurring = tasks.filter(t => t.recurrenceRule
    && recurringToday(t.recurrenceRule, t.completedOccurrences, today).some(o => !o.resolved));
  const open = tasks.filter(t => !isResolvedStatus(t.status) && !t.recurrenceRule);
  const week = new Set(thisWeek.map(t => t.id));
  const ordered = [
    ...open.filter(t => t.isPriority),
    ...recurring,
    ...open.filter(t => t.isToday && !t.isPriority),
    ...open.filter(t => week.has(t.id) && !t.isPriority && !t.isToday),
    ...open.filter(t => !week.has(t.id) && !t.isPriority && !t.isToday),
  ];

  const row = (id: string | null, title: string) => (
    <Pressable
      key={id ?? 'none'}
      accessibilityRole="button"
      accessibilityState={{ selected: id === selectedId }}
      style={styles.row}
      onPress={() => onPick(id)}
    >
      <Text style={[styles.rowText, id === selectedId && styles.rowSelected]} numberOfLines={3}>{title}</Text>
    </Pressable>
  );

  return (
    <View style={styles.backdrop}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={styles.sheet} accessibilityViewIsModal>
        <Text style={styles.title} accessibilityRole="header">Choose a task</Text>
        <ScrollView>
          {allowNone && row(null, 'No task')}
          {ordered.map(t => row(t.id, t.title))}
          {ordered.length === 0 && <Text style={styles.empty}>No open tasks.</Text>}
        </ScrollView>
        <Pressable accessibilityRole="button" style={styles.cancel} onPress={onClose}>
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(26,26,23,0.4)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '75%', backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 30 },
  title: { ...type.sectionHeader, color: colors.textSecondary, marginBottom: 8 },
  row: { minHeight: 48, justifyContent: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  rowText: { ...type.rowTitle, color: colors.text },
  rowSelected: { color: colors.accent, fontWeight: '700' },
  empty: { ...type.secondary, color: colors.textTertiary, paddingVertical: 12 },
  cancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  cancelText: { ...type.button, color: colors.textSecondary },
});
