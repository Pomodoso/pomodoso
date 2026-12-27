import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, type } from '@/constants/theme';
import { isAllDayMeetingTime, parseMeetingTime, type TodayMeeting } from '@/hooks/useMeetings';
import { useLargeText } from '@/hooks/useLargeText';
import { formatMinutes } from '@/utils/time';

/** Today's next meeting in one line; the rest are one tap away in Schedule. */
export function NextMeeting({ meetings }: { meetings: TodayMeeting[] }): React.JSX.Element | null {
  const largeText = useLargeText();
  if (meetings.length === 0) return null;
  const upcoming = meetings.filter(m => !m.past);
  const timed = upcoming.filter(m => !isAllDayMeetingTime(m.time));
  // The next one still to start; else the one under way; else an all-day one.
  const next = timed.find(m => m.minutesUntil !== null) ?? timed[0] ?? upcoming[0];
  // Only the ones still to come: the past ones aren't "more".
  const more = upcoming.length - (next ? 1 : 0);
  const when = !next
    ? ''
    : isAllDayMeetingTime(next.time)
      ? 'All day'
      : `${parseMeetingTime(next.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${next.minutesUntil === null ? 'now' : `in ${formatMinutes(next.minutesUntil)}`}`;

  return (
    <View style={[styles.card, largeText && { flexDirection: 'column', alignItems: 'stretch' }]}>
      {next ? (
        <Pressable
          accessibilityRole="button"
          style={[styles.main, largeText && { flex: 0 }]}
          onPress={() => router.push(`/meeting/${next.id}`)}
          accessibilityLabel={`Open next meeting, ${next.title || 'Meeting'}, ${when}`}
        >
          <Text style={styles.title} numberOfLines={largeText ? 3 : 1}>{next.title || 'Meeting'}</Text>
          <Text style={styles.meta}>{when}</Text>
        </Pressable>
      ) : (
        <View style={[styles.main, largeText && { flex: 0 }]}>
          <Text style={styles.meta}>No more meetings today</Text>
        </View>
      )}
      {(more > 0 || !next) && (
        <Pressable
          accessibilityRole="button"
          style={styles.more}
          onPress={() => router.navigate('/schedule')}
          accessibilityLabel={next ? `${more} more ${more === 1 ? 'meeting' : 'meetings'}, open Schedule` : 'Open Schedule'}
        >
          <Text style={styles.meta}>{next ? `${more} more` : 'Schedule'} ›</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 4, marginTop: 10 },
  main: { flex: 1, minHeight: 44, justifyContent: 'center' },
  title: { ...type.rowTitle, color: colors.text },
  meta: { ...type.secondary, color: colors.textSecondary },
  more: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end' },
});
