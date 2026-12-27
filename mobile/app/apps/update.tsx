import { describeStep, disconnectsHabit, updateFor } from '@pomodoso/types/plugins';
import type { PluginRow } from '@pomodoso/types/plugins/rows';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Button, PluginIcon, ui } from '@/components/apps/primitives';
import { colors } from '@/constants/theme';
import { useAuth } from '@/hooks/useAuth';
import { isSupported, usePlugin } from '@/hooks/usePlugins';
import { latestListing, type LatestListing } from '@/utils/pluginDirectory';
import { catchUp } from '@/utils/pluginCatchUp';
import { applyPluginUpdate, updateAfterSync } from '@/utils/plugins';

// Ports the extension's UpdatePreview (AppsTab.tsx): what a newer version of
// an installed app changes, then the update. Entries are kept, and converted
// when the update breaks them.

export default function UpdateScreen(): React.JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  const plugin = usePlugin(id);
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <BackButton />
        <Text style={styles.headerTitle} accessibilityRole="header">Update app</Text>
        <View style={{ width: 24 }} />
      </View>
      {plugin === undefined ? null : plugin === null ? (
        <Text style={ui.empty}>This app is no longer installed.</Text>
      ) : !isSupported(plugin) ? (
        <Text style={ui.empty}>This app needs a newer version of Pomodoso.</Text>
      ) : (
        <Preview plugin={plugin} />
      )}
    </SafeAreaView>
  );
}

function Preview({ plugin }: { plugin: PluginRow }): React.JSX.Element {
  const { session } = useAuth();
  const [latest, setLatest] = useState<LatestListing | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    void latestListing(plugin.slug, true).then(l => {
      if (live) setLatest(l);
    });
    return () => {
      live = false;
    };
  }, [plugin.slug]);

  if (latest === undefined) return <ActivityIndicator color={colors.accent} style={{ marginTop: 40 }} />;
  if (latest === null) return <Text style={ui.empty}>Couldn&apos;t check for updates. Check your connection.</Text>;
  if (latest.gone) return <Text style={ui.empty}>This app is no longer in the directory. It keeps working here, but won&apos;t get updates.</Text>;

  // Against the stored version as it is now: sync may have updated it meanwhile.
  const update = latest.manifest ? updateFor(plugin.manifest, latest.manifest) : null;
  if (!update) return <Text style={ui.empty}>You have the latest version ({plugin.manifest.version}).</Text>;
  const { next, report } = update;
  const blocked = report.issues.length > 0;
  const breaking = report.kind === 'breaking';
  const steps = report.migrates ? next.migrate?.steps ?? [] : [];
  const unlinks = disconnectsHabit(plugin, next);

  // A breaking update rewrites records, so it syncs first. If that leaves
  // something else to say (updated or removed elsewhere, a habit connected),
  // nothing is applied and the screen, which is live, shows it.
  async function apply(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      if (breaking) {
        const outcome = await updateAfterSync(plugin.id, next, catchUp, p => disconnectsHabit(p, next) === unlinks);
        if (outcome === 'not-synced') setError("Couldn't sync first, so nothing changed. Check your connection, or answer the sync question, and try again.");
        if (outcome !== 'applied') return;
      } else {
        applyPluginUpdate(plugin.id, next);
      }
      if (onScreen.current) router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <View style={styles.top}>
        <PluginIcon icon={next.icon} name={next.name} size={52} />
        <View style={{ flex: 1 }}>
          <Text style={styles.name}>{next.name}</Text>
          <Text style={styles.meta} accessibilityLabel={`From version ${plugin.manifest.version} to ${next.version}`}>
            {plugin.manifest.version} → {next.version}
          </Text>
        </View>
      </View>

      <View style={[ui.card, { gap: 6 }, (breaking || blocked) && { borderColor: colors.accent }]}>
        {blocked ? (
          report.issues.map((i, n) => <Text key={n} style={styles.warning}>{i.message}</Text>)
        ) : breaking ? (
          <>
            <Text style={styles.item}>It changes how your entries are stored:</Text>
            {steps.map((s, i) => <Text key={i} style={styles.item}>• {describeStep(s)}</Text>)}
          </>
        ) : report.changes.length > 0 ? (
          report.changes.slice(0, 8).map((c, i) => <Text key={i} style={styles.item}>• {c.message}</Text>)
        ) : (
          <Text style={styles.item}>Only the version changes.</Text>
        )}
        {blocked ? null : <Text style={styles.meta}>Your entries and settings stay.</Text>}
        {!blocked && unlinks ? (
          <Text style={styles.warning}>This version changes what counts toward a habit, so the app is disconnected from yours. You can connect it again in its settings.</Text>
        ) : null}
      </View>

      {error ? <Text style={styles.warning} accessibilityLiveRegion="polite">{error}</Text> : null}
      {blocked ? null : (
        <Button kind="primary" label={busy ? 'Updating…' : breaking ? 'Update and convert my entries' : 'Update'} onPress={() => void apply()} disabled={session === null || busy} style={styles.button} textStyle={styles.buttonText} />
      )}
      {!blocked && session === null ? <Text style={[styles.meta, { textAlign: 'center' }]}>Sign in to update your apps.</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 10 },
  headerTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  scroll: { padding: 20, gap: 16, paddingBottom: 40 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  name: { fontSize: 19, fontWeight: '700', color: colors.text },
  meta: { fontSize: 13, color: colors.textSecondary },
  item: { fontSize: 13, lineHeight: 19, color: colors.textSecondary },
  warning: { fontSize: 13, lineHeight: 19, color: colors.accent },
  button: { minHeight: 44 },
  buttonText: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
});
