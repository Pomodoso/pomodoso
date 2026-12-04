import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { listAgentConnections, revokeAgentConnection, signOut, TokenApiClient } from '@pomodoso/api';
import { AgentConnections } from '@pomodoso/ui';
import { Sidebar } from '../../components/Sidebar.tsx';
import { API_URL } from '../../lib/api.ts';
import { useAuth } from '../../lib/AuthContext.tsx';
import { MCP_LAUNCHED } from '../../lib/mcp-launch.ts';
import { getSupabase } from '../../lib/supabase.ts';

export default function Agents() {
  const { session, user, entitlements } = useAuth();
  const token = session?.access_token;
  const actions = useMemo(() => {
    if (!token) return null;
    const client = new TokenApiClient(API_URL, token);
    return {
      load: (signal: AbortSignal) => listAgentConnections(client, signal),
      revoke: (id: string) => revokeAgentConnection(client, id),
    };
  }, [token]);

  const email = session?.user.email ?? '';
  return (
    <div className="pomo-app">
      <Sidebar active="agents" userName={email} userEmail={email} isPro={entitlements.features.dashboard}
        onSignOut={() => void signOut(getSupabase())} />
      <main className="pomo-main">
        <div className="pomo-page-header">
          <div>
            <div className="pomo-eyebrow">Settings</div>
            <h1 className="pomo-page-title">Agents</h1>
          </div>
        </div>
        {session && user?.id !== session.user.id ? <p role="status">Checking account…</p>
          : session && actions && entitlements.features.agents ? (
            <>
              {MCP_LAUNCHED && <p><Link to="/mcp">Connection guide</Link></p>}
              <AgentConnections key={session.user.id} {...actions} buttonClassName="pomo-btn" />
            </>
          ) : <p>Agent connections aren't available for this account.</p>}
      </main>
    </div>
  );
}
