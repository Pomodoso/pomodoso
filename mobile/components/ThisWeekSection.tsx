import { Ionicons } from '@expo/vector-icons';
import { eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, type } from '@/constants/theme';
import { db } from '@/db/client';
import { settings, THIS_WEEK_OPEN_KEY } from '@/db/schema';

const openRows = () => db.select().from(settings).where(eq(settings.key, THIS_WEEK_OPEN_KEY));

/** "This week · n": foldable, remembered on this device, hidden when empty. */
export function ThisWeekSection<T>({ items, renderItem }: { items: T[]; renderItem: (item: T) => ReactNode }) {
  const { data } = useLiveQuery(openRows());
  // The live query starts empty; read once so a folded section doesn't flash open.
  const [initial] = useState(() => openRows().all());
  const open = (data[0] ?? initial[0])?.value !== 'false';

  if (items.length === 0) return null;

  function toggle(): void {
    const value = String(!open);
    db.insert(settings)
      .values({ key: THIS_WEEK_OPEN_KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .run();
  }

  return (
    <>
      <Pressable style={styles.header} onPress={toggle} accessibilityRole="button" accessibilityLabel={`This week, ${items.length}`} accessibilityState={{ expanded: open }}>
        <Text style={styles.title}>This week</Text>
        <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={12} color={colors.textTertiary} />
        <Text style={[styles.title, styles.count]}>{items.length}</Text>
      </Pressable>
      {open && items.map(renderItem)}
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10, minHeight: 44 },
  // Matches ReorderableSection's title.
  title: { ...type.sectionHeader, color: colors.textSecondary },
  count: { marginLeft: 'auto' },
});
