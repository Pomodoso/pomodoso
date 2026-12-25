import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable } from 'react-native';

import { colors } from '@/constants/theme';

/** The chevron every pushed screen's header starts with. */
export function BackButton({ onPress = () => router.back() }: { onPress?: () => void }): React.JSX.Element {
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back">
      <Ionicons name="chevron-back" size={24} color={colors.text} />
    </Pressable>
  );
}
