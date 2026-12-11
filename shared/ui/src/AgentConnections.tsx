import { useEffect, useRef, useState } from 'react';
import { agentLastUsed, agentTransportLabel, type AgentConnection, type AgentUsage } from '@pomodoso/types';
import { AgentUsageMeter } from './AgentUsageMeter.js';

interface AgentConnectionsProps {
  load: (signal: AbortSignal) => Promise<AgentConnection[]>;
  revoke: (id: string) => Promise<'revoked' | 'provider-pending'>;
  /** Today's agent changes; loaded with the list and on Refresh. */
  loadUsage?: (signal: AbortSignal) => Promise<AgentUsage>;
  /** Where "Pro is unlimited" links when the daily limit is reached. */
  upgradeHref?: string;
  /** In-app navigation for that link (web's router). */
  onUpgrade?: () => void;
  buttonClassName?: string;
}

/** Usage is secondary: a failure hides the meter instead of blocking the list. */
function useAgentUsage(loadUsage: AgentConnectionsProps['loadUsage'], revision: number) {
  const [usage, setUsage] = useState<AgentUsage>();
  useEffect(() => {
    if (!loadUsage) return;
    const controller = new AbortController();
    loadUsage(controller.signal).then(result => {
      if (!controller.signal.aborted) setUsage(result);
    }).catch(() => {
      if (!controller.signal.aborted) setUsage(undefined);
    });
    return () => controller.abort();
  }, [loadUsage, revision]);
  return usage;
}

function useAgentConnections({ load, revoke }: AgentConnectionsProps) {
  const [connections, setConnections] = useState<AgentConnection[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const mutation = useRef(false);

  function refresh() {
    setError('');
    setStatus('');
    setLoading(true);
    setRevision(value => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    load(controller.signal).then(result => {
      if (!controller.signal.aborted) setConnections(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Couldn’t load your agent connections. Try refreshing.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [load, revision]);

  async function disconnect(id: string) {
    if (mutation.current) return;
    mutation.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const outcome = await revoke(id);
      setConnections(current => current?.flatMap(connection => {
        if (connection.id !== id) return [connection];
        return outcome === 'provider-pending' ? [{ ...connection, provider_revocation_pending: true }] : [];
      }));
      setLoading(true);
      setRevision(value => value + 1);
      setStatus(outcome === 'provider-pending'
        ? 'Access to Pomodoso is blocked. OAuth revocation is still pending.'
        : 'Agent connection revoked.');
    } catch {
      setError('Couldn’t confirm the revocation. Refresh to check the connection, or try again.');
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }

  return { connections, busy, error, status, loading, refresh, disconnect, revision };
}

/** Key this component by account so switching users discards the previous list immediately. */
export function AgentConnections(props: AgentConnectionsProps) {
  const { connections, busy, error, status, loading, refresh, disconnect, revision } = useAgentConnections(props);
  const { buttonClassName, upgradeHref, onUpgrade } = props;
  const usage = useAgentUsage(props.loadUsage, revision);
  const [confirm, setConfirm] = useState<string>();
  return (
    <section aria-label="Agent connections" style={{ display: 'grid', gap: 12, overflowWrap: 'anywhere' }}>
      <div>
        <button type="button" className={buttonClassName} disabled={loading || busy} onClick={() => { setConfirm(undefined); refresh(); }}>Refresh</button>
      </div>
      {usage && <AgentUsageMeter usage={usage} upgradeHref={upgradeHref} onUpgrade={onUpgrade} />}
      {loading && <div role="status">Loading connections…</div>}
      {error && <div role="alert">{error}</div>}
      {status && <div role="status">{status}</div>}
      {connections?.length === 0 && !loading && <div>No agent connections yet. Start a connection from your MCP client.</div>}
      {connections?.map(connection => (
        <article key={connection.id} style={{ border: '1px solid var(--agent-border, #8b8b8b70)', borderRadius: 8, padding: 12, display: 'grid', gap: 6 }}>
          <strong>{connection.name}</strong>
          <div>{agentTransportLabel(connection.transport)} · {agentLastUsed(connection)}</div>
          <div>Permissions: {connection.scopes.join(', ')}</div>
          {connection.provider_revocation_pending ? (
            <div>
              <div>Blocked in Pomodoso. OAuth revocation is pending.</div>
              <button type="button" className={buttonClassName} disabled={loading || busy} onClick={() => void disconnect(connection.id)}>Retry OAuth revocation</button>
            </div>
          ) : confirm === connection.id ? (
            <div>
              <div>This agent will lose access immediately. Your local data will not be deleted.</div>
              <button type="button" className={buttonClassName} disabled={loading || busy} onClick={() => { setConfirm(undefined); void disconnect(connection.id); }}>Confirm revoke</button>{' '}
              <button type="button" className={buttonClassName} onClick={() => setConfirm(undefined)}>Cancel</button>
            </div>
          ) : (
            <div><button type="button" className={buttonClassName} disabled={loading || busy} onClick={() => setConfirm(connection.id)}>Revoke</button></div>
          )}
        </article>
      ))}
    </section>
  );
}
