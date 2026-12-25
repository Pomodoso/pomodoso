import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';

interface RowAction<T> {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: (item: T) => void;
  enabled?: (item: T) => boolean;
}

interface ReorderableSectionProps<T> {
  title: string;
  items: T[];
  keyOf: (item: T) => string;
  /** What the move buttons call a row. */
  nameOf?: (item: T) => string;
  /** The new order of THIS section's ids, top to bottom. */
  onReorder: (orderedIds: string[]) => void;
  /** `startReorder` is for the row's long-press: it enters move mode with
   *  that row picked, so the arrows don't have to be hunted for first. */
  renderItem: (item: T, helpers: { startReorder: () => void }) => ReactNode;
  /** Optional per-item actions offered only while reordering — the Today
   *  screen uses them to move a task between sections. */
  actions?: RowAction<T>[];
  /** Extra controls for the header row, shown when not reordering. */
  headerRight?: ReactNode;
  /** Shown between the header and the rows (Home's habit week). */
  subheader?: ReactNode;
  /** Rows only move within their group: a task's workspace, under "All
   *  workspaces", whose lists each keep their own order. */
  groupOf?: (item: T) => string;
}

/**
 * A titled list whose rows can be reordered. Long-pressing a row (through
 * renderItem's `startReorder`) enters move mode with it picked; the header's
 * Reorder toggle does the same for the whole list.
 *
 * Deliberately not drag-and-drop: that needs react-native-gesture-handler +
 * a draggable-list package, and CLAUDE.md asks for new top-level deps to be
 * justified rather than assumed. Arrow controls behind an explicit Reorder
 * toggle need no dependency, are reachable with a screen reader, and don't
 * fight the ScrollView the way an in-list pan gesture does.
 *
 * Rows are rendered through `renderItem` untouched; while reordering, taps on
 * them are swallowed so a nudge can't open the task detail by accident.
 */
export function ReorderableSection<T>({
  title,
  items,
  keyOf, nameOf = () => `${title} item`,
  onReorder,
  renderItem,
  actions = [],
  headerRight,
  subheader,
  groupOf,
}: ReorderableSectionProps<T>) {
  const [editing, setEditing] = useState(false);
  // The row a long-press picked: highlighted while moving, so it's clear
  // which one the arrows are about to move.
  const [picked, setPicked] = useState<string | null>(null);
  const canReorder = items.length > 1;
  // A list can shrink while moving (a habit met moves to Done): with nothing
  // left to move, leave move mode, or no button would be there to leave it.
  useEffect(() => {
    if (!canReorder) {
      setEditing(false);
      setPicked(null);
    }
  }, [canReorder]);
  const startReorder = (key: string) => {
    if (!canReorder) return;
    setEditing(true);
    setPicked(key);
  };
  const stopReorder = () => {
    setEditing(false);
    setPicked(null);
  };

  function canMove(index: number, delta: number): boolean {
    const target = index + delta;
    if (target < 0 || target >= items.length) return false;
    return !groupOf || groupOf(items[index]!) === groupOf(items[target]!);
  }

  function move(index: number, delta: number): void {
    if (!canMove(index, delta)) return;
    const target = index + delta;
    const ids = items.map(keyOf);
    const moved = ids[index];
    const displaced = ids[target];
    if (moved === undefined || displaced === undefined) return;
    ids[index] = displaced;
    ids[target] = moved;
    onReorder(ids);
  }

  return (
    <>
      <View style={styles.headerRow}>
        <Text style={styles.title}>{title}</Text>
        <View style={styles.headerActions}>
          {!editing && headerRight}
          {canReorder && (
            <Pressable accessibilityRole="button" style={[styles.toggle, editing && styles.toggleActive]} onPress={() => (editing ? stopReorder() : setEditing(true))} hitSlop={6} accessibilityLabel={editing ? `Done reordering ${title}` : `Reorder ${title}`}>
              <Ionicons
                name={editing ? 'checkmark' : 'swap-vertical'}
                size={12}
                color={editing ? colors.accent : colors.textTertiary}
              />
              <Text style={[styles.toggleText, editing && styles.toggleTextActive]}>{editing ? 'Done' : 'Reorder'}</Text>
            </Pressable>
          )}
        </View>
      </View>
      {subheader}

      {items.map((item, index) => (
        <View key={keyOf(item)} style={editing ? [styles.editingRow, picked === keyOf(item) && styles.pickedRow] : undefined}>
          <View style={styles.itemBody} pointerEvents={editing ? 'none' : 'auto'}>
            {renderItem(item, { startReorder: () => startReorder(keyOf(item)) })}
          </View>
          {editing && (
            <View style={styles.controls}>
              {actions.map(action => (
                <Pressable
                  accessibilityRole="button"
                  key={action.label}
                  style={[styles.ctrlBtn, action.enabled?.(item) === false && styles.ctrlBtnDisabled]}
                  onPress={() => action.onPress(item)}
                  disabled={action.enabled?.(item) === false}
                  accessibilityLabel={`${action.label}: ${nameOf(item)}`}
                  hitSlop={4}
                >
                  <Ionicons name={action.icon} size={15} color={colors.accent} />
                </Pressable>
              ))}
              <Pressable
                accessibilityRole="button"
                style={[styles.ctrlBtn, !canMove(index, -1) && styles.ctrlBtnDisabled]}
                onPress={() => move(index, -1)}
                disabled={!canMove(index, -1)}
                accessibilityLabel={`Move ${nameOf(item)} up`}
                hitSlop={4}
              >
                <Ionicons name="chevron-up" size={15} color={colors.textSecondary} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={[styles.ctrlBtn, !canMove(index, 1) && styles.ctrlBtnDisabled]}
                onPress={() => move(index, 1)}
                disabled={!canMove(index, 1)}
                accessibilityLabel={`Move ${nameOf(item)} down`}
                hitSlop={4}
              >
                <Ionicons name="chevron-down" size={15} color={colors.textSecondary} />
              </Pressable>
            </View>
          )}
        </View>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexWrap: 'wrap', columnGap: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
    marginBottom: 8,
  },
  // Matches the sectionTitle/groupTitle the screens already use — kept local
  // rather than shared so this component can drop into either one unchanged.
  title: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textTertiary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  headerActions: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 6 },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingVertical: 2,
    paddingHorizontal: 7,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
  },
  toggleActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  toggleText: { fontSize: 10, fontWeight: '600', color: colors.textTertiary },
  toggleTextActive: { color: colors.accent },
  editingRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pickedRow: { borderRadius: 14, backgroundColor: colors.accentSoft },
  itemBody: { flex: 1, minWidth: 0 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  ctrlBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlBtnDisabled: { opacity: 0.3 },
});
