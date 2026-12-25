import { Ionicons } from '@expo/vector-icons';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { TaskStatusOption } from '@pomodoso/types';

import { STATUS_DOT_COLOR } from '@/constants/taskStatus';
import { colors } from '@/constants/theme';

interface StatusPickerProps {
  visible: boolean;
  taskTitle: string | null;
  options: TaskStatusOption[];
  current: TaskStatusOption | null;
  onPick: (option: TaskStatusOption) => void;
  onCancel: () => void;
}

export function StatusPicker({ visible, taskTitle, options, current, onPick, onCancel }: StatusPickerProps) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable accessible={false} style={styles.backdrop} onPress={onCancel}>
        <Pressable accessible={false} style={styles.sheet} onPress={e => e.stopPropagation()}>
          {taskTitle && (
            <Text style={styles.title} numberOfLines={2}>
              {taskTitle}
            </Text>
          )}
          <Text style={styles.prompt}>Set status</Text>

          {/* Bounded and scrollable: custom statuses make the list open-ended,
              and an unbounded sheet pushes choices off the screen. */}
          <ScrollView style={styles.list} bounces={false}>
            {options.map(opt => (
              <Pressable accessibilityRole="button" key={opt.statusId ?? opt.base} style={styles.option} onPress={() => onPick(opt)} accessibilityLabel={opt.label} accessibilityState={{ selected: current?.base === opt.base && current.statusId === opt.statusId }}>
                <View style={[styles.dot, { backgroundColor: STATUS_DOT_COLOR[opt.base] }]} />
                <Text style={styles.optionLabel}>{opt.label}</Text>
                {current?.base === opt.base && current.statusId === opt.statusId && (
                  <Ionicons name="checkmark" size={17} color={colors.accent} />
                )}
              </Pressable>
            ))}
          </ScrollView>

          <Pressable accessibilityRole="button" style={styles.cancel} onPress={onCancel}>
            <Text style={styles.cancelText}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(26,26,23,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    paddingBottom: 36,
  },
  list: { maxHeight: 420 },
  title: { fontSize: 15, fontWeight: '600', color: colors.text, marginBottom: 4 },
  prompt: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textTertiary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 14,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
    marginBottom: 8,
  },
  dot: { width: 11, height: 11, borderRadius: 6 },
  optionLabel: { flex: 1, fontSize: 14.5, fontWeight: '600', color: colors.text },
  cancel: { alignItems: 'center', paddingVertical: 12, marginTop: 4 },
  cancelText: { fontSize: 14, fontWeight: '600', color: colors.textSecondary },
});
