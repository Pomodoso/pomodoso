import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, type } from '@/constants/theme';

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
  /** Shows how many rows the section has, at the end of its header. */
  showCount?: boolean;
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
 * Deliberately not drag-and-drop: that needs a draggable-list package. Arrow
 * controls behind an explicit Reorder toggle need none, are reachable with a
 * screen reader, and don't fight the ScrollView or the rows' swipe.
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
  showCount = false,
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
            // An icon until it's in use: long-press on a row does the same.
            <Pressable accessibilityRole="button" style={[styles.toggle, editing && styles.toggleActive]} onPress={() => (editing ? stopReorder() : setEditing(true))} accessibilityLabel={editing ? `Done reordering ${title}` : `Reorder ${title}`}>
              <Ionicons
                name={editing ? 'checkmark' : 'swap-vertical'}
                size={14}
                color={editing ? colors.accent : colors.textTertiary}
              />
              {editing && <Text style={styles.toggleText}>Done</Text>}
            </Pressable>
          )}
          {showCount && !editing && <Text style={styles.title}>{items.length}</Text>}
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
    flexWrap: 'wrap', alignContent: 'center', columnGap: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    minHeight: 44,
  },
  // Matches the sectionTitle/groupTitle the screens already use — kept local
  // rather than shared so this component can drop into either one unchanged.
  title: { ...type.sectionHeader, color: colors.textSecondary },
  headerActions: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 6 },
  toggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minWidth: 44, minHeight: 44, paddingHorizontal: 8, borderRadius: 8 },
  toggleActive: { backgroundColor: colors.accentSoft },
  toggleText: { ...type.sectionHeader, color: colors.accent },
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
