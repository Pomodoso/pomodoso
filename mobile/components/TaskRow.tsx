import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useLargeText } from '@/hooks/useLargeText';
import { isResolvedStatus, STATUS_DOT_COLOR, STATUS_LABEL } from '@/constants/taskStatus';
import { colors, fontMono } from '@/constants/theme';
import type { TaskStatus } from '@/db/schema';

interface TaskRowProps {
  title: string;
  ticket?: string;
  meta: string;
  status: TaskStatus;
  projectColor?: string | null;
  /** "Mon", "Tomorrow"…: the day a scheduled task moves into Today. */
  scheduledLabel?: string | undefined;
  onPress?: () => void;
  /** Long-press: picks the row up to move it (ReorderableSection). */
  onLongPress?: () => void;
  onUndo?: () => void;
  onPlayPress?: () => void;
  onStatusPress?: () => void;
}

export function TaskRow({ onUndo, title, ticket, meta, status, projectColor, scheduledLabel, onPress, onLongPress, onPlayPress, onStatusPress }: TaskRowProps) {
  const resolved = isResolvedStatus(status);
  const largeText = useLargeText();
  const dotColor = STATUS_DOT_COLOR[status];

  // The project is shown once, by the dot after the title. A left border in
  // the same colour said the same thing twice, and its extra padding made
  // rows with a project sit 3px narrower than rows without one.
  return (
    <View style={styles.row}>
      <Pressable
        style={[styles.statusDot, { borderColor: dotColor }, status !== 'todo' && { backgroundColor: dotColor }]}
        accessibilityRole={onStatusPress ? 'button' : 'text'}
        accessibilityLabel={onStatusPress ? `Change status of ${title}` : STATUS_LABEL[status]}
        accessibilityValue={onStatusPress ? { text: STATUS_LABEL[status] } : undefined}
        onPress={onStatusPress}
        hitSlop={8}
      >
        {resolved && <Ionicons name="checkmark" size={13} color={colors.surface} />}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        style={styles.body}
        onPress={onPress}
        onLongPress={onLongPress}
        disabled={!onPress && !onLongPress}
        accessibilityLabel={[title, ticket, scheduledLabel && `scheduled ${scheduledLabel}`, meta, STATUS_LABEL[status]].filter(Boolean).join(', ')}
      >
        <View style={styles.titleRow}>
          <Text style={[styles.title, resolved && styles.titleDone]} numberOfLines={largeText ? 4 : 2}>
            {title}
          </Text>
          {status === 'cancelled' && <Text style={styles.cancelled}>{STATUS_LABEL.cancelled}</Text>}
          {projectColor && <View style={[styles.projectDot, { backgroundColor: projectColor }]} />}
        </View>
        <View style={styles.metaRow}>
          {ticket && (
            <View style={styles.ticketPill}>
              <Text style={styles.ticketPillText} maxFontSizeMultiplier={1.5}>{ticket}</Text>
            </View>
          )}
          {scheduledLabel && (
            <View style={styles.schedulePill}>
              <Ionicons name="calendar-outline" size={11} color={colors.info} />
              <Text style={styles.schedulePillText} maxFontSizeMultiplier={1.5}>{scheduledLabel}</Text>
            </View>
          )}
          <Text style={styles.meta}>{meta}</Text>
        </View>
      </Pressable>
      {onUndo && (
        <Pressable onPress={onUndo} accessibilityRole="button" accessibilityLabel={`Undo ${title}`} hitSlop={8}>
          <Text style={{ color: colors.info, fontWeight: '600' }}>Undo</Text>
        </Pressable>
      )}
      {onPlayPress && (
        <Pressable accessibilityRole="button" style={styles.playBtn} onPress={onPlayPress} hitSlop={8} accessibilityLabel={`Start focus on ${title}`}>
          <Ionicons name="play" size={13} color={colors.accent} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  statusDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 },
  title: { flexShrink: 1, fontSize: 14.5, fontWeight: '500', color: colors.text },
  cancelled: { fontSize: 12, color: colors.textSecondary },
  titleDone: { textDecorationLine: 'line-through', color: colors.textTertiary },
  projectDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  ticketPill: {
    backgroundColor: colors.infoSoft,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  ticketPillText: { fontFamily: fontMono, fontSize: 10.5, fontWeight: '700', color: colors.info },
  schedulePill: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  schedulePillText: { fontSize: 11, fontWeight: '700', color: colors.info },
  meta: { flexShrink: 1, fontSize: 12, color: colors.textTertiary },
  playBtn: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
