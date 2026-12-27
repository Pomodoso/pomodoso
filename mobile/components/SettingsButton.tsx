import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet } from 'react-native';

import { colors } from '@/constants/theme';

/** The gear every tab's header ends with. */
export function SettingsButton(): React.JSX.Element {
  return (
    <Pressable accessibilityRole="button" style={styles.button} onPress={() => router.push('/settings')} accessibilityLabel="Settings">
      <Ionicons name="settings-outline" size={22} color={colors.textTertiary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
