import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';
import { useLargeText } from '@/hooks/useLargeText';

export const openUpdate = (id: string) => router.push({ pathname: '/apps/update', params: { id } });

/** A discreet line saying a newer version is there; it opens what changes. */
export function UpdateRow({ version, onPress }: { version: string; onPress: () => void }): React.JSX.Element {
  const largeText = useLargeText();
  return (
    <Pressable style={[styles.row, largeText && styles.rowLarge]} onPress={onPress} accessibilityRole="button" accessibilityLabel={`Update to version ${version}`}>
      <Text style={[styles.text, !largeText && { flex: 1 }]}>Version {version} is available</Text>
      <View style={styles.actionRow}>
        <Text style={styles.action}>Update</Text>
        <Ionicons name="chevron-forward" size={15} color={colors.accent} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10,
  },
  rowLarge: { flexDirection: 'column', alignItems: 'flex-start' },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  text: { fontSize: 13, color: colors.textSecondary },
  action: { fontSize: 15, fontWeight: '700', color: colors.accent },
});
