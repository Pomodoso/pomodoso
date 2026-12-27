import { Ionicons } from '@expo/vector-icons';
import type { AccessibilityActionEvent } from 'react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useLargeText } from '@/hooks/useLargeText';
import { isResolvedStatus, STATUS_DOT_COLOR, STATUS_LABEL } from '@/constants/taskStatus';
import { colors, fontMono, type } from '@/constants/theme';
import type { TaskStatus } from '@/db/schema';

import { SwipeRow } from './SwipeRow';

interface TaskRowProps {
  title: string;
  ticket?: string;
  meta: string;
  status: TaskStatus;
  projectColor?: string | null;
  projectName?: string | undefined;
  /** A custom status, "In progress" or "Cancelled". Nothing for the rest. */
  statusName?: string | undefined;
  /** "Mon", "Tomorrow"…: the day a scheduled task moves into Today. */
  scheduledLabel?: string | undefined;
  onPress?: () => void;
  /** Long-press: picks the row up to move it (ReorderableSection). */
  onLongPress?: () => void;
  onUndo?: () => void;
  onPlayPress?: () => void;
  /** The circle's tap when the row has no `onComplete`. */
  onStatusPress?: () => void;
  /** The circle's tap and the right swipe: completes, or reopens. */
  onComplete?: (() => void) | undefined;
  onStatusLongPress?: (() => void) | undefined;
  /** Left swipe. */
  onMoveToToday?: (() => void) | undefined;
  onMove?: (() => void) | undefined;
}

/** Statuses the circle shows with a mark, so colour isn't the only cue. */
const STATUS_ICON: Partial<Record<TaskStatus, keyof typeof Ionicons.glyphMap>> = {
  in_progress: 'contrast',
  done: 'checkmark',
  delayed: 'time-outline',
  cancelled: 'close',
};

export function TaskRow({
  onUndo, title, ticket, meta, status, projectColor, projectName, statusName, scheduledLabel,
  onPress, onLongPress, onPlayPress, onStatusPress, onComplete, onStatusLongPress, onMoveToToday, onMove,
}: TaskRowProps) {
  const resolved = isResolvedStatus(status);
  const largeText = useLargeText();
  const dotColor = STATUS_DOT_COLOR[status];
  const icon = STATUS_ICON[status];
  const onCircle = onComplete ?? onStatusPress;
  const detail = [meta, statusName].filter(Boolean).join(' · ');
  const completeLabel = resolved ? 'Reopen' : 'Complete';

  const actions = [
    onComplete && { name: 'complete', label: completeLabel },
    onStatusLongPress && { name: 'status', label: 'Choose status' },
    onMoveToToday && { name: 'today', label: 'Move to Today' },
    onMove && { name: 'move', label: 'Move…' },
    onLongPress && { name: 'reorder', label: 'Reorder' },
  ].filter(a => !!a);
  function onAction(e: AccessibilityActionEvent): void {
    const run = { complete: onComplete, status: onStatusLongPress, today: onMoveToToday, move: onMove, reorder: onLongPress };
    run[e.nativeEvent.actionName as keyof typeof run]?.();
  }

  const swipeActions = [
    ...(onMoveToToday ? [{ label: 'Today', color: colors.info, onPress: onMoveToToday }] : []),
    ...(onMove ? [{ label: 'Move…', color: colors.warning, onPress: onMove }] : []),
  ];

  return (
    <SwipeRow onComplete={resolved ? undefined : onComplete} actions={swipeActions}>
      <View style={styles.row}>
        <Pressable
          style={styles.circleTarget}
          accessibilityRole={onCircle ? 'button' : 'text'}
          accessibilityLabel={onComplete ? `${completeLabel} ${title}` : onStatusPress ? `Change status of ${title}` : STATUS_LABEL[status]}
          accessibilityValue={onCircle ? { text: statusName ?? STATUS_LABEL[status] } : undefined}
          accessibilityActions={onStatusLongPress ? [{ name: 'status', label: 'Choose status' }] : undefined}
          onAccessibilityAction={onAction}
          onPress={onCircle}
          onLongPress={onStatusLongPress}
        >
          <View style={[styles.circle, { borderColor: dotColor }, resolved && { backgroundColor: dotColor }]}>
            {icon && <Ionicons name={icon} size={icon === 'contrast' ? 22 : 16} color={resolved ? colors.surface : dotColor} />}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          style={styles.body}
          onPress={onPress}
          onLongPress={onLongPress}
          disabled={!onPress && !onLongPress}
          accessibilityActions={actions}
          onAccessibilityAction={onAction}
          accessibilityLabel={[title, ticket, projectName, scheduledLabel && `scheduled ${scheduledLabel}`, meta, statusName ?? STATUS_LABEL[status]].filter(Boolean).join(', ')}
        >
          <Text style={[styles.title, resolved && styles.titleDone]} numberOfLines={largeText ? 4 : 2}>
            {title}
          </Text>
          {/* Only when it says something: an empty line would push the title off centre. */}
          {!!(ticket || projectName || scheduledLabel || detail) && (
            <View style={styles.metaRow}>
              {ticket && (
                <View style={styles.ticketPill}>
                  <Text style={styles.ticketPillText} maxFontSizeMultiplier={1.5}>{ticket}</Text>
                </View>
              )}
              {projectName && (
                <View style={styles.inline}>
                  <View style={[styles.projectDot, { backgroundColor: projectColor ?? colors.textTertiary }]} />
                  <Text style={styles.meta}>{projectName}</Text>
                </View>
              )}
              {scheduledLabel && (
                <View style={styles.inline}>
                  <Ionicons name="calendar-outline" size={12} color={colors.textSecondary} />
                  <Text style={styles.meta}>{scheduledLabel}</Text>
                </View>
              )}
              {!!detail && <Text style={styles.meta}>{detail}</Text>}
            </View>
          )}
        </Pressable>
        {onUndo && (
          <Pressable style={styles.undo} onPress={onUndo} accessibilityRole="button" accessibilityLabel={`Undo ${title}`}>
            <Text style={styles.undoText}>Undo</Text>
          </Pressable>
        )}
        {onPlayPress && (
          <Pressable accessibilityRole="button" style={styles.playBtn} onPress={onPlayPress} accessibilityLabel={`Start focus on ${title}`}>
            <Ionicons name="play" size={15} color={colors.accent} />
          </Pressable>
        )}
      </View>
    </SwipeRow>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    minHeight: 58,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  // 44x44 to touch; the negative margin keeps the circle on the list's edge.
  circleTarget: { width: 44, height: 44, marginLeft: -9, alignItems: 'center', justifyContent: 'center' },
  circle: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' },
  title: { ...type.rowTitle, color: colors.text },
  titleDone: { textDecorationLine: 'line-through', color: colors.textTertiary },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2, marginTop: 2 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  projectDot: { width: 8, height: 8, borderRadius: 4 },
  ticketPill: { backgroundColor: colors.infoSoft, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
  ticketPillText: { fontFamily: fontMono, fontSize: 11, fontWeight: '700', color: colors.info },
  meta: { ...type.secondary, flexShrink: 1, color: colors.textSecondary },
  undo: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  undoText: { color: colors.info, fontWeight: '600' },
  playBtn: { width: 44, height: 44, marginRight: -12, alignItems: 'center', justifyContent: 'center' },
});
