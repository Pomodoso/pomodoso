import { meetingDay } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { DescriptionEditor } from '@/components/DescriptionEditor';
import { FormattedText } from '@/components/FormattedText';
import { ProjectPicker } from '@/components/ProjectPicker';
import { colors, fontMono } from '@/constants/theme';
import { useLargeText } from '@/hooks/useLargeText';
import type { MeetingTrackMode } from '@/db/schema';
import {
  durationLabel,
  isAllDayMeetingTime,
  parseMeetingTime,
  startMeeting,
  updateMeeting,
  useMeeting,
  useMeetingHistory,
} from '@/hooks/useMeetings';
import { useProjectPicker } from '@/hooks/useProjectPicker';
import { useProjects } from '@/hooks/useProjects';
import { useTimer } from '@/hooks/useTimer';
import { useTodayDate } from '@/hooks/useTodayDate';

// Ports the extension's MeetingDetailState (HomeState.tsx): title,
// description and notes with the same format buttons as a task, a project,
// time logged by hand, and the last logged occurrences of a recurring series.

const TRACK_MODES: { value: MeetingTrackMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'once', label: 'Today only' },
  { value: 'always', label: 'Always' },
];

export default function MeetingDetailScreen(): React.JSX.Element {
  const largeText = useLargeText();
  const { id } = useLocalSearchParams<{ id: string }>();
  const meeting = useMeeting(id);
  const history = useMeetingHistory(meeting);
  const { projects, addProject, updateProject, removeProject } = useProjects();
  const { startSession } = useTimer();
  const today = useTodayDate();

  const [title, setTitle] = useState(meeting?.title ?? '');
  const [description, setDescription] = useState(meeting?.description ?? '');
  const [notes, setNotes] = useState(meeting?.notes ?? '');
  const [logH, setLogH] = useState('');
  const [logM, setLogM] = useState('');

  // Loaded once the row arrives, and re-synced when it changes elsewhere
  // (sync, or the timer logging it) so stale inputs never overwrite it.
  useEffect(() => {
    if (!meeting) return;
    setTitle(meeting.title);
    setDescription(meeting.description ?? '');
    setNotes(meeting.notes);
  }, [meeting?.id, meeting?.title, meeting?.description, meeting?.notes]);
  useEffect(() => {
    const lm = meeting?.loggedMinutes ?? 0;
    setLogH(lm ? String(Math.floor(lm / 60)) : '');
    setLogM(lm ? String(lm % 60) : '');
  }, [meeting?.loggedMinutes]);

  const { requestProject, pickerProps } = useProjectPicker(projectId => {
    if (meeting) updateMeeting(meeting.id, { projectId });
  });

  if (!meeting) {
    return (
      <SafeAreaView style={styles.safe}>
        <Header onBack={() => router.back()} meta="" />
        <Text style={styles.notFound}>Meeting not found.</Text>
      </SafeAreaView>
    );
  }
  const m = meeting;

  const time = isAllDayMeetingTime(m.time)
    ? 'All day'
    : parseMeetingTime(m.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const project = m.projectId ? projects.find(p => p.id === m.projectId) : undefined;
  // Only today's can be started; a future day has nothing to log yet.
  const day = meetingDay(m.time);
  // Imported meetings take their title and description from the calendar,
  // and every refresh rewrites them (utils/googleCalendar.ts), so editing
  // them here would be silently undone. Notes, project and time are ours.
  const fromCalendar = m.googleEventId !== null;

  function commitTitle(): void {
    const t = title.trim();
    if (t && t !== m.title) updateMeeting(m.id, { title: t });
  }

  // Saved as typed, like a task's description: trimming on a mid-edit format
  // would turn a fresh bullet's "- " into "-".
  function commitText(field: 'description' | 'notes', value: string): void {
    const next = value.trim() ? value : '';
    const current = field === 'description' ? (m.description ?? '') : m.notes;
    if (next === current) return;
    updateMeeting(m.id, field === 'description' ? { description: next || null } : { notes: next });
  }

  function logTime(): void {
    const total = (parseInt(logH || '0', 10) || 0) * 60 + (parseInt(logM || '0', 10) || 0);
    updateMeeting(m.id, total > 0 ? { logged: true, loggedMinutes: total } : { logged: false, loggedMinutes: 0 });
  }

  function start(): void {
    void startMeeting(m, startSession).then(started => {
      if (started) {
        router.navigate('/');
        router.push('/focus');
      }
      else Alert.alert('A session is running', 'Stop the current session before starting this meeting.');
    });
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Header onBack={() => router.back()} meta={`${time} · ${durationLabel(m.durationMinutes)}`} />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.label}>Title</Text>
        {fromCalendar ? (
          <Text style={styles.titleInput}>{m.title || 'Meeting'}</Text>
        ) : (
          <TextInput
            // One line that scrolls: capped so more of the title stays in view.
            maxFontSizeMultiplier={2}
            style={styles.titleInput}
            accessibilityLabel="Meeting title"
            value={title}
            onChangeText={setTitle}
            onBlur={commitTitle}
            placeholder="Meeting"
            placeholderTextColor={colors.textTertiary}
          />
        )}

        {day === today && !m.past && !m.logged && (
          <Pressable accessibilityRole="button" style={styles.startBtn} onPress={start} accessibilityLabel="Start meeting">
            <Text style={styles.startText}>▶ Start meeting</Text>
          </Pressable>
        )}

        {fromCalendar ? (
          m.description ? (
            <View style={styles.readOnly}>
              <Text style={styles.label}>Description</Text>
              <FormattedText text={m.description} />
            </View>
          ) : null
        ) : (
          <DescriptionEditor
            value={description}
            onChange={setDescription}
            onCommit={v => commitText('description', v)}
            placeholder="What's this meeting about…"
          />
        )}
        {fromCalendar && <Text style={styles.fromCalendar}>Title and description come from {m.calendarName ?? 'Google Calendar'}.</Text>}

        <Text style={styles.label}>Show in Today</Text>
        <View style={[styles.modes, largeText && { flexDirection: 'column' }]}>
          {TRACK_MODES.map(o => (
            <Pressable
              accessibilityRole="button"
              key={o.value}
              style={[styles.mode, largeText && { flex: 0 }, m.trackMode === o.value && styles.modeOn]}
              onPress={() => updateMeeting(m.id, { trackMode: o.value })}
              accessibilityLabel={`Show in Today: ${o.value === 'once' && day !== today ? 'This day only' : o.label}`}
              accessibilityState={{ selected: m.trackMode === o.value }}
            >
              <Text style={[styles.modeText, m.trackMode === o.value && styles.modeTextOn]}>
                {o.value === 'once' && day !== today ? 'This day only' : o.label}
              </Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>Project</Text>
        <Pressable accessibilityRole="button" style={styles.row} onPress={() => requestProject(m.projectId)} accessibilityLabel={`Change project, ${project?.name ?? 'No project'}`}>
          {project ? (
            <>
              <View style={[styles.projectDot, { backgroundColor: project.color }]} />
              <Text style={styles.rowText}>{project.name}</Text>
            </>
          ) : (
            <Text style={styles.rowTextMuted}>No project</Text>
          )}
          <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
        </Pressable>

        <DescriptionEditor
          label="Notes"
          value={notes}
          onChange={setNotes}
          onCommit={v => commitText('notes', v)}
          placeholder="Notes from the meeting…"
        />

        {day <= today && <>
        <Text style={styles.label}>Time logged</Text>
        <View style={styles.logRow}>
          <TextInput style={styles.numInput} accessibilityLabel="Hours logged" value={logH} onChangeText={setLogH} keyboardType="number-pad" placeholder="0" placeholderTextColor={colors.textTertiary} />
          <Text style={styles.unit}>h</Text>
          <TextInput style={styles.numInput} accessibilityLabel="Minutes logged" value={logM} onChangeText={setLogM} keyboardType="number-pad" placeholder="0" placeholderTextColor={colors.textTertiary} />
          <Text style={styles.unit}>m</Text>
          <Pressable accessibilityRole="button" style={styles.logBtn} onPress={logTime} accessibilityLabel={m.logged ? 'Update logged time' : 'Log time'}>
            <Text style={styles.logBtnText}>{m.logged ? 'Update' : 'Log'}</Text>
          </Pressable>
        </View>
        {m.logged && m.loggedMinutes != null && <Text style={styles.hint}>✓ Logged {m.loggedMinutes}m</Text>}
        </>}

        {history.length > 0 && (
          <>
            <Text style={[styles.label, styles.historyLabel]}>Previous occurrences</Text>
            {history.map(h => (
              <View key={h.id} style={styles.historyRow}>
                <Text style={styles.historyDate}>{parseMeetingTime(h.time).toLocaleDateString([], { month: 'short', day: 'numeric' })}</Text>
                <Text style={styles.historyText} numberOfLines={1}>{h.notes ? h.notes.split('\n')[0] : 'No notes'}</Text>
                <Text style={styles.historyMins}>{h.loggedMinutes ?? 0}m</Text>
              </View>
            ))}
          </>
        )}
      </ScrollView>

      <ProjectPicker
        {...pickerProps}
        projects={projects.filter(p => p.workspaceId === m.workspaceId)}
        onCreate={(name, color) => addProject(name, color, m.workspaceId)}
        onUpdate={updateProject}
        onRemove={removeProject}
      />
    </SafeAreaView>
  );
}

function Header({ onBack, meta }: { onBack: () => void; meta: string }): React.JSX.Element {
  return (
    <View style={styles.header}>
      <BackButton onPress={onBack} />
      <Text style={styles.headerTitle} maxFontSizeMultiplier={2}>Meeting</Text>
      <Text style={styles.headerMeta}>{meta}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 10 },
  headerTitle: { flexGrow: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  headerMeta: { fontSize: 12, color: colors.textTertiary, fontFamily: fontMono },
  notFound: { textAlign: 'center', marginTop: 40, fontSize: 14, color: colors.textTertiary },
  scroll: { paddingHorizontal: 20, paddingBottom: 60 },
  label: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase', color: colors.textTertiary, marginBottom: 6 },
  titleInput: { fontSize: 18, fontWeight: '700', color: colors.text, paddingVertical: 4, marginBottom: 14 },
  startBtn: { backgroundColor: colors.successSoft, borderRadius: 10, paddingVertical: 11, alignItems: 'center', marginBottom: 18 },
  startText: { color: colors.success, fontSize: 14, fontWeight: '700' },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 18,
  },
  rowText: { flex: 1, fontSize: 14.5, fontWeight: '600', color: colors.text },
  rowTextMuted: { flex: 1, fontSize: 14.5, fontWeight: '600', color: colors.textTertiary },
  projectDot: { width: 10, height: 10, borderRadius: 5 },
  logRow: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 6 },
  numInput: {
    minWidth: 54, fontSize: 15, color: colors.text, backgroundColor: colors.surface, borderWidth: 1,
    borderColor: colors.border, borderRadius: 8, paddingVertical: 8, textAlign: 'center',
  },
  unit: { fontSize: 13, color: colors.textSecondary, marginRight: 6 },
  logBtn: { marginLeft: 'auto', backgroundColor: colors.accent, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 9 },
  logBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  hint: { fontSize: 12, color: colors.success, marginTop: 6 },
  historyLabel: { marginTop: 22 },
  readOnly: { marginBottom: 6 },
  modes: { flexDirection: 'row', gap: 6, marginBottom: 18 },
  mode: { flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingVertical: 9, alignItems: 'center', backgroundColor: colors.surface },
  modeOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  modeText: { fontSize: 13, color: colors.textSecondary, fontWeight: '600' },
  modeTextOn: { color: colors.accent },
  fromCalendar: { fontSize: 12, color: colors.textTertiary, marginBottom: 18 },
  historyRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  historyDate: { width: 52, fontSize: 12, color: colors.textTertiary },
  historyText: { flex: 1, fontSize: 13, color: colors.text },
  historyMins: { fontSize: 12, color: colors.textSecondary },
});
