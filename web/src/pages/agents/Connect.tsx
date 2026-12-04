import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError } from '@pomodoso/api';
import { ProtectedRoute } from '../../components/ProtectedRoute.tsx';
import { useAuth } from '../../lib/AuthContext.tsx';
import { api } from '../../lib/api.ts';

const PAIR_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const CODE = /^[a-f0-9]{12}$/i;
const SCOPES = [
  ['tasks:read', 'Read tasks, projects and workspaces'], ['tasks:write', 'Create, edit and delete tasks'],
  ['time:write', 'Log focus time and delete time entries'], ['habits:read', 'Read habits and daily progress'],
  ['habits:write', 'Log habit progress'],
] as const;

type Preview = { name: string; expires_at: string };

function Consent({ id, token }: { id: string; token: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [code, setCode] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [sync, setSync] = useState(false);
  const [saving, setSaving] = useState(false);
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const path = `/agents/pair/${id}`;
  useEffect(() => {
    const controller = new AbortController();
    api.fetch<Preview>(path, { signal: controller.signal, cache: 'no-store', redirect: 'error' }, token).then(result => {
      if (!controller.signal.aborted) setPreview(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError('This request is unavailable or expired. Start a new connection from your MCP client.');
    });
    return () => { controller.abort(); request.current?.abort(); };
  }, [path, token]);

  async function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || !CODE.test(code.trim()) || scopes.length === 0 || !sync || request.current) return;
    if (Date.parse(preview.expires_at) <= Date.now()) {
      setError('This request expired. Start a new connection from your MCP client.');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      await api.fetch<void>(path, { method: 'POST', signal: controller.signal, redirect: 'error', body: JSON.stringify({
        code: code.trim(), scopes, consent_to_sync: true,
      }) }, token);
      if (!controller.signal.aborted) { setCode(''); setApproved(true); }
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof ApiError && failure.status === 404
        ? 'The code is incorrect or the request has expired. Check the code in your MCP client.'
        : 'Pomodoso could not approve this connection. Try again or start a new connection.');
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  if (approved) return <p role="status">Approved. Return to your MCP client to finish connecting.</p>;
  return <>
    {!preview && !error && <p role="status">Loading connection request…</p>}
    {preview && <form onSubmit={event => void approve(event)} className="space-y-5">
      <p>Request from <strong className="break-all">{preview.name}</strong>. Approve only if you started this connection and recognize the client.</p>
      <label className="block">Verification code from your MCP client
        <input value={code} onChange={event => setCode(event.target.value)} required maxLength={12} autoComplete="off"
          spellCheck={false} disabled={saving} className="mt-1 block w-full rounded border border-neutral-600 bg-neutral-900 p-2" />
      </label>
      <fieldset disabled={saving} className="space-y-2">
        <legend className="mb-1 font-semibold">Allow this client to:</legend>
        {SCOPES.map(([scope, label]) => <label key={scope} className="flex gap-2">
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
      <button type="submit" disabled={saving || !CODE.test(code.trim()) || scopes.length === 0 || !sync}
        className="rounded bg-green-500 px-4 py-2 font-semibold text-black disabled:opacity-50">{saving ? 'Approving…' : 'Approve connection'}</button>
    </form>}
    {error && <p className="mt-4 text-red-300" role="alert">{error}</p>}
  </>;
}

function SignedInConsent({ id }: { id: string }) {
  const { session, entitlements, user } = useAuth();
  if (!session) return null;
  if (!user || user.id !== session.user.id) return <p role="status">Checking account…</p>;
  if (!entitlements.features.agents) return <p>Agent connections aren't available for this account.</p>;
  return <Consent key={`${id}:${session.user.id}:${session.expires_at}`} id={id} token={session.access_token} />;
}

export default function Connect() {
  const [params] = useSearchParams();
  const id = params.get('p');
  const enabled = import.meta.env.VITE_AGENTS_ENABLED === 'true';
  return <main className="mx-auto min-h-screen max-w-lg px-6 py-16">
    <h1 className="mb-5 text-2xl font-bold">Connect a Pomodoso agent</h1>
    {!enabled ? <p>Agent connections aren't available yet.</p>
      : id && PAIR_ID.test(id) && params.getAll('p').length === 1
        ? <ProtectedRoute><SignedInConsent id={id} /></ProtectedRoute>
        : <p>Open the connection link shown in your MCP client.</p>}
  </main>;
}
