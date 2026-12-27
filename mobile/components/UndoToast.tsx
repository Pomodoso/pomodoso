import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';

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
  // The keyboard covers the bottom of the screen (search): sit above it.
  const [keyboardTop, setKeyboardTop] = useState(() => Keyboard.metrics()?.screenY);
  const [lift, setLift] = useState(0);
  const frame = useRef<View>(null);
  const measure = () => {
    if (keyboardTop === undefined) setLift(0);
    else frame.current?.measureInWindow((_, y, __, height) => setLift(Math.max(0, y + height - keyboardTop)));
  };
  useEffect(measure, [keyboardTop, id]);

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', e => setKeyboardTop(e.endCoordinates.screenY));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboardTop(undefined));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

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
    <View ref={frame} style={StyleSheet.absoluteFill} pointerEvents="box-none" onLayout={measure}>
      <View style={[styles.toast, lift > 0 && { bottom: lift + 12, right: 20 }]}>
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
