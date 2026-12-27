import { Ionicons } from '@expo/vector-icons';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { useLargeText } from '@/hooks/useLargeText';
import { colors } from '@/constants/theme';

// Same destination the extension's Support row opens.
const SUPPORT_URL = 'https://pomodoso.com/support';
import { useAuth } from '@/hooks/useAuth';
import { useSettings } from '@/hooks/useSettings';
import { useWorkspace } from '@/hooks/useWorkspace';

// Ports extension's SettingsState.tsx main menu — a list of nav rows into
// sub-pages rather than one long scroll. No "task detection" row: that's
// DOM-based ticket parsing on browsed pages, with no mobile equivalent.
//
// Opened from the gear on every tab. It replaced the old "More" screen. That screen was
// written during M0 and never updated, so it still advertised Account, Sign
// out and sync as "Coming soon" long after they shipped, hard-coded the
// workspace name to "Work" (contradicting the real one shown everywhere
// else), and exposed the M0 background-notification spike's test buttons to
// users.

// 'not-asked': the system dialog can still be shown. 'blocked': only the OS
// settings app can turn alerts on.
type AlertsPermission = 'granted' | 'not-asked' | 'blocked';

function useNotificationPermission(): { permission: AlertsPermission | null; request: () => void } {
  const [permission, setPermission] = useState<AlertsPermission | null>(null);

  const read = useCallback((result: Notifications.NotificationPermissionsStatus): void => {
    setPermission(result.granted ? 'granted' : result.canAskAgain ? 'not-asked' : 'blocked');
  }, []);

  useEffect(() => {
    const refresh = () => void Notifications.getPermissionsAsync().then(read);
    refresh();
    // Re-check on foreground — the way back from OS Settings, and from a
    // first session that asked for the permission.
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [read]);

  const request = useCallback(() => void Notifications.requestPermissionsAsync().then(read), [read]);

  return { permission, request };
}

interface NavRowProps {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  description: string;
  onPress: () => void;
  isLast?: boolean;
}

function NavRow({ icon, title, description, onPress, isLast }: NavRowProps): React.JSX.Element {
  const largeText = useLargeText();
  return (
    <Pressable accessibilityRole="button" style={[styles.navRow, isLast && styles.navRowLast]} onPress={onPress} accessibilityLabel={`${title}, ${description}`}>
      <View style={styles.navIcon}>
        <Ionicons name={icon} size={17} color={colors.textSecondary} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.navTitle}>{title}</Text>
        <Text style={styles.navDescription} numberOfLines={largeText ? 4 : 1}>
          {description}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
    </Pressable>
  );
}

export default function SettingsScreen(): React.JSX.Element {
  const largeText = useLargeText();
  const auth = useAuth();
  const { workspace, isAll } = useWorkspace();
  const { settings } = useSettings();
  const { permission, request } = useNotificationPermission();
  const alertsAction = permission === 'not-asked' ? request : permission === 'blocked' ? () => void Linking.openSettings() : undefined;
  const alertsText = permission === null
    ? 'Checking…'
    : permission === 'granted'
      ? 'Notifications enabled'
      : permission === 'not-asked'
        ? 'Off — tap to turn on'
        : 'Blocked — tap to open system settings';
  const isPro = auth.entitlements.features.sync;
  const showAgents = !!auth.session && auth.entitlements.features.agents;

  const accountDescription = !auth.isConfigured || auth.loading
    ? '...'
    : auth.session
      ? isPro
        ? 'Pro · syncing'
        : 'Free · upgrade for sync'
      : 'Sign in to sync across devices';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <BackButton />
        <Text style={styles.pageTitle} accessibilityRole="header" maxFontSizeMultiplier={1.6}>Settings</Text>
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.group}>
          <NavRow icon="person-circle-outline" title="Account & Sync" description={accountDescription} onPress={() => router.push('/settings/account')} isLast={!showAgents} />
          {showAgents && <NavRow icon="git-network-outline" title="Agents" description={'Connect your coding agent'} onPress={() => router.push('/settings/agents')} isLast />}
        </View>

        <View style={styles.group}>
          <NavRow icon="ellipse-outline" title="Task statuses" description="Hide defaults or add your own" onPress={() => router.push('/settings/task-statuses')} />
          <NavRow icon="timer-outline" title="Timer defaults" description="Pomodoro duration and modes" onPress={() => router.push('/settings/timer-defaults')} />
          <NavRow icon="calendar-outline" title="Calendar" description="Google Calendar connection" onPress={() => router.push('/calendar')} />
          <NavRow icon="grid-outline" title="Workspace" description={isAll ? "All workspaces" : workspace.name} onPress={() => router.push('/workspaces')} />
          <NavRow icon="folder-outline" title="Projects" description="Edit, archive or delete" onPress={() => router.push('/settings/projects')} />
          <NavRow
            icon="musical-notes-outline"
            title="Sounds"
            description={settings.soundSettings.enabled ? `On · ${Math.round(settings.soundSettings.volume * 100)}% volume` : 'Off'}
            onPress={() => router.push('/settings/sounds')}
          />
          <NavRow icon="options-outline" title="General" description={`Max ${settings.maxPriorities} priorities`} onPress={() => router.push('/settings/general')} />
          <NavRow icon="swap-vertical-outline" title="Data" description="Export or import all your data" onPress={() => router.push('/settings/data')} isLast />
        </View>

        {/* Permission state, not a preference — the timer can't announce the
            end of a session without it, and the only fix is the OS settings
            app, so this offers that rather than a toggle it cannot honour. */}
        <View style={styles.group}>
          <Pressable
            style={[styles.navRow, styles.navRowLast]}
            onPress={alertsAction}
            accessibilityRole={alertsAction ? 'button' : 'text'}
            accessibilityLabel={`Pomodoro alerts, ${alertsText.replace(' —', ',')}`}
          >
            <View style={styles.navIcon}>
              <Ionicons
                name={permission === 'granted' ? 'notifications-outline' : 'notifications-off-outline'}
                size={17}
                color={permission === 'granted' ? colors.success : colors.textSecondary}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.navTitle}>Pomodoro alerts</Text>
              <Text style={styles.navDescription} numberOfLines={largeText ? 4 : 1}>{alertsText}</Text>
            </View>
            {alertsAction && <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />}
          </Pressable>
        </View>

        {/* Opens the web support page rather than embedding a chat SDK. The
            privacy policy states that Crisp operates only on the web app, and
            it was written for Google's OAuth verification — embedding the SDK
            here would make a reviewed document false. Sending the user to the
            site keeps that true, and costs no new dependency, no app size and
            no extra third party to declare on the store privacy forms.
            Mirrors the extension's own Support row. */}
        <View style={styles.group}>
          <NavRow
            icon="help-circle-outline"
            title="Support"
            description="Get help at pomodoso.com"
            onPress={() => {
              void WebBrowser.openBrowserAsync(SUPPORT_URL).catch(() => {
                Alert.alert('Could not open support', 'Please visit pomodoso.com/support.');
              });
            }}
            isLast
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 14 },
  pageTitle: { fontSize: 27, fontWeight: '700', color: colors.text },
  scroll: { paddingHorizontal: 20, paddingBottom: 40 },
  group: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    marginBottom: 16,
    overflow: 'hidden',
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  navRowLast: { borderBottomWidth: 0 },
  navIcon: { width: 22, alignItems: 'center' },
  navTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  navDescription: { fontSize: 11.5, color: colors.textTertiary, marginTop: 2 },
});
