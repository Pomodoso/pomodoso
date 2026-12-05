import { listAgentConnections, TokenApiClient } from '@pomodoso/api';
import { agentLastUsed, agentTransportLabel, MCP_SETUP_GUIDE_URL, MCP_STDIO_PAIR_COMMAND, type AgentConnection } from '@pomodoso/types';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors } from '@/constants/theme';
import { useAuth } from '@/hooks/useAuth';
import { API_URL } from '@/lib/supabase';

function useAgentConnections(base: string, token: string) {
  const [connections, setConnections] = useState<AgentConnection[]>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    setError(false);
    listAgentConnections(new TokenApiClient(base, token), controller.signal).then(result => {
      if (!controller.signal.aborted) setConnections(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [base, token, revision]));
  return { connections, error, refresh: () => setRevision(value => value + 1) };
}

function Connections({ base, token }: { base: string; token: string }) {
  const { connections, error, refresh } = useAgentConnections(base, token);
  return (
    <ScrollView contentContainerStyle={styles.content}>
      {process.env.EXPO_PUBLIC_MCP_LAUNCHED === 'true' && <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.name}>Connect your coding agent</Text>
        <Text style={styles.hint}>On your computer, use Node 22+ to pair. Then add npx -y @pomodoso/mcp to your client.</Text>
        <Text selectable accessibilityHint="Long press to select and copy the pairing command. The setup guide also lists the command." style={styles.command}>{MCP_STDIO_PAIR_COMMAND}</Text>
        <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(MCP_SETUP_GUIDE_URL).catch(() => {
          Alert.alert('Couldn’t open the guide', MCP_SETUP_GUIDE_URL);
        })} style={styles.refresh}>
          <Text style={styles.name}>Setup guide ↗</Text>
        </Pressable>
      </View>}
      <Text style={styles.hint}>To manage or revoke connections, open Settings → Agents on the web or in the extension.</Text>
      <Pressable accessibilityRole="button" onPress={refresh} style={styles.refresh}>
        <Text style={styles.name}>Refresh</Text>
      </Pressable>
      {error && <Text accessibilityRole="alert" style={styles.hint}>Couldn’t load your agent connections. Try refreshing.</Text>}
      {!error && connections === undefined && <Text style={styles.hint}>Loading connections…</Text>}
      {connections?.length === 0 && <Text style={styles.hint}>No agent connections yet.</Text>}
      {connections?.map(connection => (
        <View key={connection.id} style={styles.card}>
          <Text style={styles.name}>{connection.name}</Text>
          <Text style={styles.hint}>{agentTransportLabel(connection.transport)} · {agentLastUsed(connection)}</Text>
          <Text style={styles.hint}>Permissions: {connection.scopes.join(', ')}</Text>
          {connection.provider_revocation_pending && <Text style={styles.hint}>Blocked in Pomodoso. OAuth revocation is pending.</Text>}
        </View>
      ))}
    </ScrollView>
  );
}

export default function AgentsScreen() {
  const { session, entitlements, loading } = useAuth();
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable accessibilityLabel="Back" accessibilityRole="button" onPress={() => router.back()} hitSlop={8}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </Pressable>
        <Text style={styles.title}>Agents</Text>
        <View style={{ width: 24 }} />
      </View>
      {loading ? <Text style={[styles.content, styles.hint]}>Checking account…</Text>
        : session && API_URL && entitlements.features.agents
          ? <Connections key={session.user.id} base={API_URL} token={session.access_token} />
          : <Text style={[styles.content, styles.hint]}>Agent connections aren't available for this account.</Text>}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 10 },
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  content: { padding: 20, gap: 12 },
  refresh: { alignSelf: 'flex-start', borderColor: colors.border, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 12, gap: 6 },
  name: { color: colors.text, fontWeight: '600' },
  hint: { color: colors.textSecondary },
  command: { color: colors.text, fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), paddingVertical: 4 },
});
