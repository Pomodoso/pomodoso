import { useEffect, useRef } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, type } from '@/constants/theme';

export interface Toast {
  /** A new one restarts the clock, even with the same message. */
  id: number;
  message: string;
  onUndo: () => void;
}

/** "Done · Undo": a short notice over the list, clear of the add button. */
export function UndoToast({ toast, onDismiss }: { toast: Toast | null; onDismiss: () => void }) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const id = toast?.id;

  useEffect(() => {
    if (!toast) return;
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    AccessibilityInfo.announceForAccessibility(`${toast.message}. Undo is available`);
    // Reaching a button takes longer with a screen reader.
    void AccessibilityInfo.isScreenReaderEnabled().then(reading => {
      if (!cancelled) timer = setTimeout(() => dismiss.current(), reading ? 20000 : 5000);
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id]);

  if (!toast) return null;
  return (
    <View style={styles.toast}>
      <Text style={styles.message} numberOfLines={2}>{toast.message}</Text>
      <Pressable
        accessibilityRole="button"
        style={styles.undo}
        onPress={() => {
          toast.onUndo();
          onDismiss();
        }}
      >
        <Text style={styles.undoText}>Undo</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: 20,
    right: 86,
    bottom: 29,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 16,
    paddingRight: 6,
    borderRadius: 12,
    backgroundColor: colors.text,
  },
  message: { ...type.button, flex: 1, color: colors.surface, paddingVertical: 8 },
  undo: { minWidth: 56, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  undoText: { ...type.button, color: colors.surface, textDecorationLine: 'underline' },
});
