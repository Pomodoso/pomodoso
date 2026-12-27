import type { ComponentProps, ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { useLargeText } from '@/hooks/useLargeText';
import { colors, type } from '@/constants/theme';

export interface SwipeAction {
  label: string;
  color: string;
  onPress: () => void;
}

/** What's behind a row: drawn only once the row has moved off it. */
function Behind({ translation, side, open, children }: { translation: SharedValue<number>; side: 1 | -1; open: boolean; children: ReactNode }) {
  const shown = useAnimatedStyle(() => ({ opacity: translation.value * side > 0 ? 1 : 0 }));
  return (
    <Animated.View style={[styles.behind, shown]} accessibilityElementsHidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
      {children}
    </Animated.View>
  );
}

/**
 * Right completes, left shows buttons. It only takes a sideways movement, so
 * scrolling, taps and long-press keep working. Every action here needs another
 * way in.
 */
export function SwipeRow({ children, onComplete, actions }: { children: ReactNode; onComplete?: (() => void) | undefined; actions: SwipeAction[] }) {
  const largeText = useLargeText();
  const actionWidth = largeText ? 104 : 80;
  const row = useRef<SwipeableMethods>(null);
  // Away from its place, the row needs a background to cover what's behind.
  const [moving, setMoving] = useState(false);
  const [open, setOpen] = useState(false);

  return (
    <ReanimatedSwipeable
      ref={row}
      enabled={!!onComplete || actions.length > 0}
      // A little further than the default, and not from the very edge, which
      // is where "go back" starts.
      dragOffsetFromLeft={20}
      dragOffsetFromRight={-20}
      hitSlop={{ left: -8 }}
      overshootLeft={false}
      overshootRight={false}
      leftThreshold={72}
      childrenContainerStyle={moving ? styles.moving : undefined}
      onSwipeableOpenStartDrag={() => setMoving(true)}
      onSwipeableWillOpen={direction => setOpen(direction === SwipeDirection.LEFT)}
      onSwipeableWillClose={() => setOpen(false)}
      onSwipeableClose={() => setMoving(false)}
      onSwipeableOpen={direction => {
        if (direction !== SwipeDirection.RIGHT) return;
        row.current?.close();
        onComplete?.();
      }}
      renderLeftActions={onComplete && ((_, translation) => (
        <Behind translation={translation} side={1} open={false}>
          <View style={styles.complete}>
            <Text style={styles.label} maxFontSizeMultiplier={1.5}>Done</Text>
          </View>
        </Behind>
      ))}
      renderRightActions={actions.length === 0 ? undefined : (_, translation) => (
        <Behind translation={translation} side={-1} open={open}>
          {actions.map(action => (
            <Pressable
              key={action.label}
              accessibilityRole="button"
              style={[styles.action, { width: actionWidth, backgroundColor: action.color }]}
              onPress={() => {
                row.current?.close();
                action.onPress();
              }}
            >
              <Text style={styles.label} maxFontSizeMultiplier={1.5} numberOfLines={2}>{action.label}</Text>
            </Pressable>
          ))}
        </Behind>
      )}
    >
      {/* The library's types pick up another copy of @types/react in the workspace. */}
      {children as ComponentProps<typeof ReanimatedSwipeable>['children']}
    </ReanimatedSwipeable>
  );
}

const styles = StyleSheet.create({
  moving: { backgroundColor: colors.bg },
  behind: { flexDirection: 'row' },
  complete: { width: 112, justifyContent: 'center', paddingHorizontal: 20, backgroundColor: colors.success },
  action: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  label: { ...type.button, color: colors.surface, textAlign: 'center' },
});
