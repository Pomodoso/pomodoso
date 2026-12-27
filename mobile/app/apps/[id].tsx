import { Ionicons } from '@expo/vector-icons';
import { habitFits, habitLinkId, HABIT_LINK_KEY, recordTitle, SHOW_ON_TODAY_KEY } from '@pomodoso/types/plugins';
import { toEngineRecord, type PluginRow } from '@pomodoso/types/plugins/rows';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useReducedMotion } from 'react-native-reanimated';

import { BackButton } from '@/components/BackButton';
import { Button, Chip, PluginIcon, ui } from '@/components/apps/primitives';
import { PluginView, type PluginActions } from '@/components/apps/PluginView';
import { SettingsFields } from '@/components/apps/SettingsFields';
import { openUpdate, UpdateRow } from '@/components/apps/UpdateRow';
import { colors } from '@/constants/theme';
import { useLargeText } from '@/hooks/useLargeText';
import { useAppTimer } from '@/hooks/useAppTimer';
import { useAppUpdates, type DirectoryState } from '@/hooks/useAppUpdates';
import { useAuth } from '@/hooks/useAuth';
import { useHabits } from '@/hooks/useHabits';
import { isSupported, usePlugin, usePluginClock, usePluginData, usePluginTasks } from '@/hooks/usePlugins';
import {
  addRecord,
  deleteRecord,
  localToday,
  setAutoUpdate,
  setDaily,
  uninstallPlugin,
  updatePluginSetting,
  updateRecord,
  type PluginClock,
} from '@/utils/plugins';

// Ports the extension's AppScreen and AppSettings (popup/apps/AppsTab.tsx):
// an app's views as tabs, a record's own screen opened from a list or board,
// and its settings with Uninstall.

export default function AppScreen(): React.JSX.Element {
  // `view` and `record` (from a Today widget) open a view, or a record's screen.
  const { id, view, record } = useLocalSearchParams<{ id: string; view?: string; record?: string }>();
  const plugin = usePlugin(id);

  if (plugin === undefined) return <SafeAreaView style={styles.safe} />;
  if (plugin === null || !isSupported(plugin)) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <Header title="App" onBack={() => router.back()} />
        <Text style={ui.empty}>{plugin === null ? 'This app is no longer installed.' : 'This app needs a newer version of Pomodoso.'}</Text>
      </SafeAreaView>
    );
  }
  return <Loaded plugin={plugin} initialView={view} initialRecord={record} />;
}

/**
 * The writes an app's blocks perform. A failure (a value too large) shows as
 * an alert and rejects, so a form that awaits it keeps its draft instead of
 * closing or resetting as if it had saved.
 */
function actionsFor(plugin: PluginRow, clock: PluginClock): PluginActions {
  const guard = (f: () => void): Promise<void> => {
    try {
      f();
      return Promise.resolve();
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : 'Unknown error');
      return Promise.reject(e);
    }
  };
  return {
    add: (c, data, opts) => guard(() => addRecord(plugin, c, data, clock, opts?.occurredAt ? { occurredAt: opts.occurredAt } : {})),
    setDay: (c, day, data) => guard(() => setDaily(plugin, c, day, data, clock)),
    update: (r, data, opts) => guard(() => updateRecord(plugin, r.id, data, clock, opts?.occurredAt ? { occurredAt: opts.occurredAt } : {})),
    remove: r => guard(() => deleteRecord(plugin, r.id)),
    openUrl: url => {
      if (/^https?:\/\//i.test(url)) void Linking.openURL(url);
    },
  };
}

function Loaded({ plugin, initialView, initialRecord }: { plugin: PluginRow; initialView?: string | undefined; initialRecord?: string | undefined }): React.JSX.Element {
  const reduceMotion = useReducedMotion();
  const m = plugin.manifest;
  const { session } = useAuth();
  const readOnly = session === null;
  const clock = usePluginClock();
  const { records, evaluator } = usePluginData(plugin, clock);
  const tasks = usePluginTasks();
  const timer = useAppTimer(clock.weekStart);
  const tabs = m.views.filter(v => v.of === undefined);
  const startsOnRecord = Boolean(initialView && initialRecord && m.views.some(v => v.id === initialView && v.of !== undefined));
  const [viewId, setViewId] = useState(!startsOnRecord && tabs.some(v => v.id === initialView) ? initialView : tabs[0]?.id);
  const [opened, setOpened] = useState<{ view: string; record: string } | null>(startsOnRecord ? { view: initialView!, record: initialRecord! } : null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const actions = useMemo(() => actionsFor(plugin, clock), [plugin, clock]);
  const directory = useAppUpdates(useMemo(() => [plugin], [plugin]));
  const update = directory.updates.get(plugin.id);

  const recordView = opened ? m.views.find(v => v.id === opened.view) : undefined;
  const record = opened ? records?.find(r => r.id === opened.record) : undefined;
  const onRecord = Boolean(recordView && record);
  const view = onRecord ? recordView! : tabs.find(v => v.id === viewId) ?? tabs[0]!;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <Header
        title={onRecord ? recordTitle(m, toEngineRecord(record!)) : m.name}
        icon={onRecord ? undefined : <PluginIcon icon={m.icon} name={m.name} size={26} />}
        onBack={onRecord ? () => setOpened(null) : () => router.back()}
        right={
          <Pressable accessibilityRole="button" onPress={() => setSettingsOpen(true)} hitSlop={8} accessibilityLabel="App settings">
            <Ionicons name="settings-outline" size={21} color={colors.textSecondary} />
          </Pressable>
        }
      />
      {!onRecord && tabs.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.viewTabs} style={{ flexGrow: 0 }}>
          {tabs.map((v, i) => {
            const on = v.id === view.id;
            return (
              <Pressable key={v.id} onPress={() => setViewId(v.id)} style={[styles.viewTab, on && styles.viewTabOn]} accessibilityRole="tab" accessibilityState={{ selected: on }}>
                <Text style={[styles.viewTabText, on && styles.viewTabTextOn]}>{v.label ?? (i === 0 ? m.name : v.id)}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {readOnly ? (
        <Pressable accessibilityRole="button" style={styles.banner} onPress={() => router.push('/login')}>
          <Text style={styles.bannerText}>Read-only. Sign in to add entries.</Text>
        </Pressable>
      ) : null}
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {update && !onRecord ? <UpdateRow version={update.next.version} onPress={() => openUpdate(plugin.id)} /> : null}
        {evaluator ? (
          <PluginView
            key={`${view.id}:${record?.id ?? ''}`}
            view={view}
            record={onRecord ? record!.id : undefined}
            env={{
              manifest: m,
              settings: plugin.settings,
              evaluator,
              today: localToday(clock.timeZone),
              now: new Date().toISOString(),
              timeZone: clock.timeZone,
              weekStart: clock.weekStart,
              readOnly,
              actions,
              openRecord: (v, r) => setOpened({ view: v, record: r }),
              tasks,
              timer,
            }}
          />
        ) : null}
      </ScrollView>
      <Modal visible={settingsOpen} animationType={reduceMotion ? 'fade' : 'slide'} presentationStyle="pageSheet" onRequestClose={() => setSettingsOpen(false)}>
        <AppSettings plugin={plugin} directory={directory} readOnly={readOnly} onClose={() => setSettingsOpen(false)} />
      </Modal>
    </SafeAreaView>
  );
}

function AppSettings({ plugin, directory, readOnly, onClose }: { plugin: PluginRow; directory: DirectoryState; readOnly: boolean; onClose: () => void }): React.JSX.Element {
  const m = plugin.manifest;
  const save = (key: string, value: unknown) => {
    try {
      updatePluginSetting(plugin.id, key, value);
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : 'Unknown error');
    }
  };
  function uninstall(): void {
    Alert.alert(`Uninstall ${m.name}?`, 'Its data is deleted too.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Uninstall',
        style: 'destructive',
        onPress: () => {
          uninstallPlugin(plugin.id);
          onClose();
          router.back();
        },
      },
    ]);
  }
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.sheetHeader}>
        <Text style={styles.sheetTitle}>{m.name} settings</Text>
        <Pressable accessibilityRole="button" onPress={onClose} hitSlop={8}>
          <Text style={{ fontSize: 15, color: colors.accent, fontWeight: '600' }}>Done</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {plugin.source === 'directory' ? (
          <Updates
            plugin={plugin}
            directory={directory}
            readOnly={readOnly}
            onOpen={() => {
              onClose();
              openUpdate(plugin.id);
            }}
          />
        ) : null}
        <SettingsFields manifest={m} values={plugin.settings} disabled={readOnly} onChange={save} />
        {m.habit ? <HabitLink plugin={plugin} readOnly={readOnly} onChange={id => save(HABIT_LINK_KEY, id)} /> : null}
        {m.today ? (
          <View style={styles.switchRow}>
            <Text style={{ flex: 1, fontSize: 15, color: colors.text }}>Show on Today</Text>
            <Switch
              accessibilityLabel="Show on Today"
              value={plugin.settings[SHOW_ON_TODAY_KEY] === true}
              disabled={readOnly}
              onValueChange={v => save(SHOW_ON_TODAY_KEY, v)}
              trackColor={{ true: colors.accent, false: colors.border }}
            />
          </View>
        ) : null}
        <Button kind="ghost" label="Uninstall" onPress={uninstall} disabled={readOnly} textStyle={{ color: colors.accent }} style={styles.uninstall} />
        <Text style={styles.footer}>
          {m.id} · v{m.version}
          {m.author ? ` · ${m.author}` : ''}
          {m.license ? ` · ${m.license}` : ''}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

/** A directory app's updates: what's available, and whether small ones apply on their own. */
function Updates({ plugin, directory, readOnly, onOpen }: { plugin: PluginRow; directory: DirectoryState; readOnly: boolean; onOpen: () => void }): React.JSX.Element {
  const update = directory.updates.get(plugin.id);
  const largeText = useLargeText();
  if (directory.gone.has(plugin.id)) {
    return <Text style={styles.note}>This app is no longer in the directory. It keeps working here with all your entries, but won&apos;t get updates.</Text>;
  }
  return (
    <View style={{ gap: 6 }}>
      <Text style={ui.label}>Updates</Text>
      {update ? (
        <UpdateRow version={update.next.version} onPress={onOpen} />
      ) : directory.checked.has(plugin.id) ? (
        <Text style={styles.note}>You have the latest version ({plugin.manifest.version}).</Text>
      ) : null}
      <View style={[styles.switchRow, largeText && { flexDirection: 'column', alignItems: 'flex-start' }]}>
        <Text style={[{ fontSize: 15, color: colors.text }, !largeText && { flex: 1 }]}>Update automatically (small changes only)</Text>
        <Switch
          accessibilityLabel="Update automatically (small changes only)"
          value={plugin.autoUpdate}
          disabled={readOnly}
          onValueChange={v => setAutoUpdate(plugin.id, v)}
          trackColor={{ true: colors.accent, false: colors.border }}
        />
      </View>
    </View>
  );
}

/**
 * The user's permission for an app to count toward one of their habits: off
 * until picked here. Only habits of a type the app declares are offered.
 */
function HabitLink({ plugin, readOnly, onChange }: { plugin: PluginRow; readOnly: boolean; onChange: (id: string | null) => void }): React.JSX.Element {
  const m = plugin.manifest;
  const { habits, ready } = useHabits();
  const link = habitLinkId(plugin.settings);
  const options = habits.filter(h => !h.archived && !h.closed && habitFits(m, h));
  const linked = habits.find(h => h.id === link);
  // The connected habit stays listed when it can't take progress, so the choice shows.
  const missing = link !== undefined && !options.some(h => h.id === link);
  const unavailable = ready && link !== undefined && (missing || linked?.paused === true);
  return (
    <View style={{ gap: 6 }}>
      <Text style={ui.label}>Connect to a habit</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Chip label="Not connected" on={link === undefined} disabled={readOnly} onPress={() => onChange(null)} />
        {options.map(h => (
          <Chip key={h.id} label={h.name} on={h.id === link} disabled={readOnly} onPress={() => onChange(h.id)} />
        ))}
        {ready && missing ? <Chip label={`${linked?.name ?? 'Deleted habit'} (unavailable)`} on disabled onPress={() => {}} /> : null}
      </View>
      <Text style={{ fontSize: 12.5, color: colors.textTertiary }}>
        {unavailable
          ? 'This habit is unavailable right now (deleted, archived, ended, paused or of another type). Entries are saved, but nothing is counted.'
          : ready && options.length === 0
            ? `${m.habit!.label}: you have no habit of a type it can count toward.`
            : m.habit!.label}
      </Text>
    </View>
  );
}

function Header({ title, icon, onBack, right }: { title: string; icon?: React.ReactNode; onBack: () => void; right?: React.ReactNode }): React.JSX.Element {
  const largeText = useLargeText();
  return (
    <View style={styles.header}>
      <BackButton onPress={onBack} />
      {icon}
      <Text style={styles.headerTitle} numberOfLines={largeText ? 3 : 1} maxFontSizeMultiplier={2}>{title}</Text>
      {right ?? <View style={{ width: 21 }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 10 },
  headerTitle: { flex: 1, fontSize: 17, fontWeight: '700', color: colors.text },
  viewTabs: { paddingHorizontal: 20, gap: 6, paddingBottom: 8 },
  viewTab: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: colors.border },
  viewTabOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  viewTabText: { fontSize: 13, color: colors.textSecondary },
  viewTabTextOn: { color: colors.accent, fontWeight: '600' },
  banner: { marginHorizontal: 20, backgroundColor: colors.infoSoft, borderRadius: 10, padding: 10 },
  bannerText: { fontSize: 13, color: colors.info },
  scroll: { padding: 20, paddingBottom: 60, gap: 16 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6 },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  note: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  uninstall: { borderColor: colors.accent, marginTop: 10 },
  footer: { fontSize: 12, color: colors.textTertiary, textAlign: 'center' },
});
