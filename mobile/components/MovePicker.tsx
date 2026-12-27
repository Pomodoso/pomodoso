import type { TaskPlacement } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { Modal, Pressable, ScrollView, StyleSheet, Text } from 'react-native';

import { colors, type } from '@/constants/theme';

const PLACES: { value: TaskPlacement; label: string }[] = [
  { value: 'priority', label: 'Priority' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'backlog', label: 'Backlog' },
];

export interface MovePickerProps {
  visible: boolean;
  taskTitle: string | null;
  current: TaskPlacement | null;
  onPick: (to: TaskPlacement) => void;
  onCancel: () => void;
}

export function MovePicker({ visible, taskTitle, current, onPick, onCancel }: MovePickerProps) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable accessible={false} style={styles.backdrop} onPress={onCancel}>
        <Pressable accessible={false} style={styles.sheet} onPress={e => e.stopPropagation()}>
          <ScrollView bounces={false}>
            {taskTitle && <Text style={styles.title} numberOfLines={2}>{taskTitle}</Text>}
            <Text style={styles.prompt}>Move to</Text>
            {PLACES.map(place => (
              <Pressable
                key={place.value}
                accessibilityRole="button"
                style={styles.option}
                disabled={current === place.value}
                onPress={() => onPick(place.value)}
                accessibilityState={{ selected: current === place.value, disabled: current === place.value }}
              >
                <Text style={styles.optionLabel}>{place.label}</Text>
                {current === place.value && <Ionicons name="checkmark" size={17} color={colors.accent} />}
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" style={styles.cancel} onPress={onCancel}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(26,26,23,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '90%', padding: 20, paddingBottom: 36 },
  title: { ...type.rowTitle, color: colors.text, marginBottom: 4 },
  prompt: { ...type.sectionHeader, color: colors.textTertiary, marginBottom: 14 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 48,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
  },
  optionLabel: { ...type.button, flex: 1, color: colors.text },
  cancel: { alignItems: 'center', justifyContent: 'center', minHeight: 44, marginTop: 4 },
  cancelText: { ...type.button, color: colors.textSecondary },
});
