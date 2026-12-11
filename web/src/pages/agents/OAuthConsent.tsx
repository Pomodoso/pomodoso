import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError } from '@pomodoso/api';
import { ProtectedRoute } from '../../components/ProtectedRoute.tsx';
import { useAuth } from '../../lib/AuthContext.tsx';
import { api } from '../../lib/api.ts';
import { AGENT_SCOPES } from './scopes.ts';

// Supabase authorization IDs are opaque and distinct from OAuth client UUIDs.
const isAuthorizationId = (id: string) => id.length > 0 && id.length <= 128 && !/[^A-Za-z0-9_-]/.test(id);

type Preview = { client_id: string; client_name: string; redirect_uri: string; identity_scope: string };

function callback(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.hash) {
    throw new Error('Invalid callback.');
  }
  return url;
}

function Consent({ id, token, email }: { id: string; token: string; email: string | undefined }) {
  const [detail, setDetail] = useState<Preview>();
  const [scopes, setScopes] = useState<string[]>([]);
  const [sync, setSync] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const localAgent = useRef<string>();
  const path = `/agents/oauth/${id}`;

  useEffect(() => {
    const controller = new AbortController();
    api.fetch<Preview>(path, { signal: controller.signal, cache: 'no-store', redirect: 'error' }, token).then(preview => {
      if (controller.signal.aborted) return;
      setDetail({ ...preview, redirect_uri: callback(preview.redirect_uri).href });
    }).catch(() => {
      if (!controller.signal.aborted) setError('This request is unavailable or expired. Start a new connection from your MCP client.');
    });
    return () => { controller.abort(); request.current?.abort(); };
  }, [path, token]);

  async function decide(approve: boolean) {
    if (!detail || request.current || (approve && (!sync || scopes.length === 0))) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setSaving(true);
    try {
      const target = approve ? path : `${path}/deny`;
      const options = { method: 'POST', signal: controller.signal, redirect: 'error' } as const;
      const body = approve ? JSON.stringify({ agent_id: (localAgent.current ??= crypto.randomUUID()), client_id: detail.client_id,
        scopes, consent_to_sync: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }) : undefined;
      const result = await api.fetch<{ redirect_url: string }>(target, body === undefined ? options : { ...options, body }, token);
      if (controller.signal.aborted) return;
      const registered = callback(detail.redirect_uri);
      const destination = callback(result.redirect_url);
      if (destination.origin !== registered.origin || destination.pathname !== registered.pathname) throw new Error('Unexpected callback.');
      window.location.replace(destination.href);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const code = failure instanceof ApiError && failure.status === 409 ? failure.message : '';
      setError(code === 'oauth_revocation_cooling_down' ? 'The previous connection was just revoked. Wait a few seconds and try again.'
        : code === 'oauth_provider_revocation_pending' ? 'The previous connection is blocked in Pomodoso, but its OAuth revocation is still pending. Finish revoking it before connecting again.'
        : code === 'oauth_grant_exists' ? 'This client is already connected to Pomodoso.'
        : 'Pomodoso couldn’t complete the request. Check the connection and try again.');
      request.current = null;
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void decide(true);
  }

  return <>
    {!detail && !error && <p role="status">Loading connection request…</p>}
    {detail && <form onSubmit={submit} className="space-y-5">
      <p><strong className="break-all">{detail.client_name}</strong> wants to connect to Pomodoso{email ? <> as <strong className="break-all">{email}</strong></> : null}. Approve only a connection you started.</p>
      <div className="rounded border border-neutral-700 bg-neutral-900 p-3 text-sm text-neutral-300">
        <p>Returns to: <code className="break-all">{callback(detail.redirect_uri).origin + callback(detail.redirect_uri).pathname}</code></p>
        <p className="mt-1">Identity scopes requested: <code className="break-all">{detail.identity_scope || 'none'}</code></p>
      </div>
      <fieldset disabled={saving} className="space-y-2">
        <legend className="mb-1 font-semibold">Allow this client to:</legend>
        {AGENT_SCOPES.map(([scope, label]) => <label key={scope} className="flex gap-2">
          <input type="checkbox" checked={scopes.includes(scope)} onChange={event => {
            const checked = event.target.checked;
            setScopes(current => checked ? [...current, scope] : current.filter(value => value !== scope));
          }} />{label}
        </label>)}
      </fieldset>
      <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={sync} disabled={saving}
        onChange={event => setSync(event.target.checked)} />
        <span>I agree to sync eligible Pomodoso data to the server so this agent can access it. On Free, agent sync is limited to one synced device.</span>
      </label>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={saving || !sync || scopes.length === 0} className="rounded bg-green-500 px-4 py-2 font-semibold text-black disabled:opacity-50">Approve connection</button>
        <button type="button" disabled={saving} onClick={() => void decide(false)} className="rounded border border-neutral-600 px-4 py-2 font-semibold disabled:opacity-50">Deny</button>
      </div>
      {saving && <p role="status">Finishing connection request…</p>}
    </form>}
    {error && <p className="mt-4 text-red-300" role="alert">{error}</p>}
  </>;
}

function SignedInConsent({ id }: { id: string }) {
  const { session, entitlements, user } = useAuth();
  if (!session) return null;
  if (!user || user.id !== session.user.id) return <p role="status">Checking account…</p>;
  if (!entitlements.features.agents) return <p>Agent connections aren't available for this account.</p>;
  return <Consent key={`${id}:${session.user.id}:${session.expires_at}`} id={id} token={session.access_token} email={session.user.email} />;
}

export default function OAuthConsent() {
  const [params] = useSearchParams();
  const id = params.get('authorization_id');
  return <main className="mx-auto min-h-screen max-w-lg px-6 py-16">
    <h1 className="mb-5 text-2xl font-bold">Connect a Pomodoso agent</h1>
    {import.meta.env.VITE_AGENTS_ENABLED !== 'true' ? <p>Agent connections aren't available yet.</p>
      : id && isAuthorizationId(id) && params.getAll('authorization_id').length === 1
        ? <ProtectedRoute><SignedInConsent id={id} /></ProtectedRoute>
        : <p>Start a new connection from your MCP client.</p>}
  </main>;
}
