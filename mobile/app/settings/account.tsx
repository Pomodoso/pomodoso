import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ApiError } from '@pomodoso/api';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { ProUpsell } from '@/components/ProUpsell';
import { colors } from '@/constants/theme';
import { useAuth } from '@/hooks/useAuth';
import { agentSyncDeviceStatus, syncNow, useThisDeviceForAgentSync } from '@/utils/sync';

// Ports extension's SettingsState.tsx AccountPage.
export default function AccountSettingsScreen(): React.JSX.Element {
  const auth = useAuth();
  const isPro = auth.entitlements.features.sync;
  const limited = !isPro && auth.entitlements.features.agent_sync;
  const [syncing, setSyncing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState<Awaited<ReturnType<typeof agentSyncDeviceStatus>>>('ready');

  useEffect(() => {
    let current = true;
    setDeviceStatus('ready');
    if (limited && auth.session) {
      void agentSyncDeviceStatus().then(status => {
        if (current) setDeviceStatus(status);
      }).catch(() => { /* Sync now can retry. */ });
    }
    return () => { current = false; };
  }, [limited, auth.session?.user.id]);

  function handleSignOut(): void {
    Alert.alert('Sign out?', 'Sync stays off either way — this device keeps all its local data.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void auth.signOut() },
    ]);
  }

  // Two steps on purpose: this cannot be undone, and an App Store subscription
  // outlives the account unless the person cancels it themselves.
  function handleDeleteAccount(): void {
    Alert.alert(
      'Delete account?',
      'This permanently deletes your Pomodoso account and everything synced to it: tasks, sessions, habits and settings on our servers. It cannot be undone.\n\nIf you subscribed through the App Store, deleting your account does not cancel it. Cancel it in Settings → Apple ID → Subscriptions.\n\nData stored on this device stays here.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete account',
          style: 'destructive',
          onPress: () =>
            Alert.alert('Are you sure?', `${auth.session?.user.email ?? 'This account'} will be deleted permanently.`, [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Delete permanently', style: 'destructive', onPress: () => void confirmDelete() },
            ]),
        },
      ],
    );
  }

  async function confirmDelete(): Promise<void> {
    setDeleting(true);
    try {
      await auth.deleteAccount();
      Alert.alert('Account deleted', 'Your account and its data have been removed.');
    } catch (err) {
      // Closing the Apple confirmation (Sign in with Apple accounts) is the
      // user changing their mind, not a failure.
      if ((err as { code?: string }).code === 'ERR_REQUEST_CANCELED') return;
      Alert.alert('Could not delete account', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setDeleting(false);
    }
  }

  async function handleSyncNow(): Promise<void> {
    setSyncing(true);
    try {
      await syncNow();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.message === 'device_limit') setDeviceStatus('elsewhere');
      else if (err instanceof ApiError && err.status === 403 && err.message === 'agent_sync_draining') setDeviceStatus('draining_elsewhere');
      else Alert.alert('Sync failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSyncing(false);
    }
  }

  function confirmSwitchDevice(): void {
    Alert.alert('Sync with this device instead?', 'The previous device keeps its local data, but its future changes won’t sync.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Use this device', onPress: () => void switchDevice() },
    ]);
  }

  async function switchDevice(): Promise<void> {
    setSyncing(true);
    try {
      await useThisDeviceForAgentSync();
      setDeviceStatus('ready');
    } catch (err) {
      const limit = err instanceof ApiError && err.message === 'device_switch_limit';
      Alert.alert('Could not switch devices', limit
        ? 'You can switch the agent sync device once every 24 hours.'
        : 'Try again from Account & Sync. Your local data hasn’t been removed.');
    } finally {
      setSyncing(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <BackButton />
        <Text style={styles.headerTitle}>Account & Sync</Text>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        {!auth.isConfigured || auth.loading ? (
          <ActivityIndicator color={colors.textTertiary} style={{ marginTop: 40 }} />
        ) : auth.session ? (
          <>
            <View style={styles.accountRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.accountEmail}>{auth.session.user.email}</Text>
                <Text style={[styles.hint, isPro && styles.proHint]}>{isPro ? '✓ Pro' : 'Free plan'}</Text>
              </View>
              <Pressable accessibilityRole="button" style={styles.actionBtnOutline} onPress={handleSignOut}>
                <Text style={styles.actionBtnOutlineText}>Sign out</Text>
              </Pressable>
            </View>

            {limited && deviceStatus !== 'ready' && (
              <Text style={styles.hint}>{deviceStatus === 'elsewhere'
                ? 'Agent sync is on another device. Changes on this device stay here.'
                : 'The other device can download the last agent changes. Changes on this device stay here.'}</Text>
            )}
            {limited && deviceStatus === 'elsewhere' && (
              <Pressable accessibilityRole="button" style={[styles.actionBtnOutlineFull, syncing && styles.actionBtnDisabled]} onPress={confirmSwitchDevice} disabled={syncing}>
                <Text style={styles.actionBtnOutlineText}>Use this device instead</Text>
              </Pressable>
            )}
            {(isPro || limited && deviceStatus === 'ready') && (
              <Pressable accessibilityRole="button" style={[styles.actionBtnOutlineFull, syncing && styles.actionBtnDisabled]} onPress={() => void handleSyncNow()} disabled={syncing} accessibilityLabel="Sync now">
                {syncing ? (
                  <ActivityIndicator color={colors.text} size="small" />
                ) : (
                  <>
                    <Ionicons name="sync-outline" size={15} color={colors.text} />
                    <Text style={styles.actionBtnOutlineText}>Sync now</Text>
                  </>
                )}
              </Pressable>
            )}
            {!isPro && (
              <ProUpsell
                title="Upgrade to Pro"
                benefit="Sync across devices · Unlimited workspaces · Web dashboard · Full history"
              />
            )}

            <Pressable
              accessibilityRole="button"
              style={[styles.deleteBtn, deleting && styles.actionBtnDisabled]}
              onPress={handleDeleteAccount}
              disabled={deleting}
              accessibilityLabel="Delete account"
            >
              {deleting ? (
                <ActivityIndicator color={colors.accent} size="small" />
              ) : (
                <>
                  <Ionicons name="trash-outline" size={15} color={colors.accent} />
                  <Text style={styles.deleteBtnText}>Delete account</Text>
                </>
              )}
            </Pressable>
          </>
        ) : (
          <View style={styles.field}>
            {/* "once they launch" was written before billing shipped and
                stopped being true. */}
            <Text style={styles.hint}>
              Sign in to sync this device with your other ones. Everything you already have keeps working offline
              without an account.
            </Text>
            <Pressable accessibilityRole="button" style={styles.actionBtn} onPress={() => router.push('/login')}>
              <Ionicons name="log-in-outline" size={15} color={colors.surface} />
              <Text style={styles.actionBtnText}>Sign in</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  headerTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  scroll: { paddingHorizontal: 20, paddingBottom: 40 },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 14,
  },
  accountEmail: { fontSize: 13.5, fontWeight: '600', color: colors.text },
  proHint: { color: colors.accent, fontWeight: '700' },
  field: { marginBottom: 18 },
  fieldLabel: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginBottom: 8 },
  hint: { fontSize: 11, color: colors.textTertiary, marginTop: 6 },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.accent,
    borderRadius: 10,
    paddingVertical: 12,
    marginTop: 10,
  },
  actionBtnText: { fontSize: 13.5, fontWeight: '700', color: colors.surface },
  actionBtnOutline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  actionBtnOutlineText: { fontSize: 13.5, fontWeight: '700', color: colors.text },
  actionBtnDisabled: { opacity: 0.6 },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 28,
    paddingVertical: 12,
  },
  deleteBtnText: { fontSize: 13.5, fontWeight: '600', color: colors.accent },
  actionBtnOutlineFull: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    width: '100%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 12,
  },
});
