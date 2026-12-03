import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, getDirectoryPage, getMyPlugin, myPlugins, publishPlugin, takeDownPlugin, type DirectoryListing, type DirectoryVisibility } from '@pomodoso/api';
import {
  STARTER_PROMPT,
  checkUpdate,
  compareVersions,
  manifestToYaml,
  parsePluginFile,
  requiredAppsVersion,
  validatePluginData,
  worksWith,
  type PluginIssue,
  type PluginManifest,
  type UpdateReport,
} from '@pomodoso/types/plugins';
import { api } from '../../lib/api.ts';
import { CHROME_STORE_URL, appStatusInExtension, installInExtension } from '../../lib/extension.ts';
import { useInstalledApps } from '../../lib/installedApps.ts';
import { takePublishDraft } from '../../lib/publishDraft.ts';
import { useAuth } from '../../lib/AuthContext.tsx';
import { InstalledApps } from './InstalledApps.tsx';

// Dashboard → Apps: the apps you've published to the directory. Publish a new
// one or a new version (checked here like the CLI does, and again by the
// server), choose who sees it, take it down. Private is a Pro feature.

const message = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

function where(i: PluginIssue): string {
  const at = i.path || 'file';
  return i.line !== undefined ? `${at} (line ${i.line})` : at;
}

// ─── Publish ───────────────────────────────────────────────────────────────────

type Checked =
  | { ok: false; issues: PluginIssue[] }
  | { ok: true; manifest: PluginManifest; current: DirectoryListing | null; update: UpdateReport | null; error: string | null };

/** A file handed to the form from elsewhere: a link (the extension's Publish) or an installed app's Publish here. */
export interface PublishSeed {
  text: string;
  from: 'link' | 'installed';
}

function PublishPanel({ mine, seed, onSeedUsed, onPublished }: { mine: DirectoryListing[]; seed: PublishSeed | null; onSeedUsed: () => void; onPublished: () => void }) {
  const { entitlements } = useAuth();
  const canPrivate = entitlements.features.private_plugins;
  const [text, setText] = useState('');
  const panel = useRef<HTMLDivElement>(null);

  // A seeded file replaces what's in the box, once, and the form comes into view.
  // A file from a link says so: the user checks it's theirs before publishing.
  const [fromLink, setFromLink] = useState(false);
  useEffect(() => {
    if (!seed) return;
    setText(seed.text);
    setFromLink(seed.from === 'link');
    onSeedUsed();
    panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [seed, onSeedUsed]);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [visibility, setVisibility] = useState<DirectoryVisibility>('public');
  const [changelog, setChangelog] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Re-checked as the file changes; a new version is compared with what's published.
  useEffect(() => {
    if (!text.trim()) {
      setChecked(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      const r = parsePluginFile(text);
      if (!r.ok) {
        setChecked({ ok: false, issues: r.issues });
        return;
      }
      const current = mine.find((l) => l.slug === r.manifest.id) ?? null;
      if (!current) {
        // Not one of yours: if the directory already lists this id, it's
        // another author's app and the server would refuse it.
        setChecked({ ok: true, manifest: r.manifest, current: null, update: null, error: null });
        getDirectoryPage(api, r.manifest.id)
          .then((page) => {
            if (!live) return;
            const by = page.author ? ` by ${page.author}` : '';
            setChecked({
              ok: true, manifest: r.manifest, current: null, update: null,
              error: `The id "${r.manifest.id}" belongs to another app in the directory ("${page.name}"${by}). Change \`id\` in the file to publish this as your own app.`,
            });
          })
          .catch((e: unknown) => {
            // 404 is the good case: the id is free (or private to someone; the server says so then).
            if (!(e instanceof ApiError && e.status === 404)) console.warn('[apps] id check', e);
          });
        return;
      }
      getMyPlugin(api, current.slug)
        .then((page) => {
          if (!live) return;
          const prev = validatePluginData(page.manifest);
          let err: string | null = null;
          if (compareVersions(r.manifest.version, current.latest_version) <= 0) {
            err = `Version ${r.manifest.version} is already published. Raise it above ${current.latest_version}.`;
          }
          setChecked({ ok: true, manifest: r.manifest, current, update: prev.ok ? checkUpdate(prev.manifest, r.manifest) : null, error: err });
        })
        .catch((e: unknown) => live && setChecked({ ok: true, manifest: r.manifest, current, update: null, error: message(e, "Couldn't load the published version.") }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, mine]);

  // A new version keeps the listing's visibility unless changed; a lapsed
  // subscriber's private app has to go public to get a new version.
  const current = checked?.ok ? checked.current : null;
  useEffect(() => {
    setVisibility(current && (current.visibility === 'public' || canPrivate) ? current.visibility : 'public');
  }, [current?.slug, current?.visibility, canPrivate]);

  const loadFile = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((t) => {
      setText(t);
      setFromLink(false);
    });
  };

  const blocked =
    !checked || !checked.ok || checked.error !== null || (checked.update !== null && checked.update.issues.length > 0) || (visibility === 'private' && !canPrivate);

  const publish = async () => {
    if (blocked || !checked?.ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      const kind = checked.update?.kind;
      await publishPlugin(api, {
        manifest: checked.manifest,
        visibility,
        changelog: changelog.trim() || undefined,
        change_kind: kind === 'breaking' ? 'breaking' : checked.current ? 'additive' : undefined,
        min_apps_version: requiredAppsVersion(checked.manifest),
      });
      setText('');
      setChangelog('');
      setFromLink(false);
      onPublished();
    } catch (e) {
      setError(message(e, "Couldn't publish. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const copyPrompt = () => {
    void navigator.clipboard.writeText(STARTER_PROMPT).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div ref={panel} className="pomo-card" style={{ maxWidth: 720, scrollMarginTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
        <h2 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>Publish an app</h2>
        <button className="pomo-link-btn" onClick={copyPrompt}>{copied ? 'Copied' : 'Copy a prompt for your AI assistant'}</button>
      </div>
      <p style={{ fontSize: 12.5, color: 'var(--text-sec)', lineHeight: 1.6, marginBottom: 10 }}>
        Paste the app's file or pick it from your computer. Its <code>id</code> names the app for good: keep it the same and raise <code>version</code> to update one of your apps, and everyone who installed it gets the new version. A different <code>id</code> is a new app, and the people using the old one won't get it.
      </p>
      {fromLink ? (
        <div style={{ fontSize: 12, color: 'var(--text-sec)', background: 'var(--bg-darker)', borderRadius: 6, padding: '6px 10px', marginBottom: 8 }}>
          Loaded from a link. Check it's your app before publishing.
        </div>
      ) : null}
      <textarea
        className="pomo-input"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setFromLink(false);
        }}
        placeholder="schema_version: 1&#10;id: my-app&#10;…"
        spellCheck={false}
        rows={8}
        style={{ width: '100%', fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 12, resize: 'vertical' }}
      />
      <label className="pomo-btn" style={{ display: 'inline-flex', marginTop: 8, fontSize: 12, cursor: 'pointer' }}>
        <i className="ti ti-upload" style={{ marginRight: 6 }} />
        Choose a file
        <input type="file" accept=".yaml,.yml,.json,text/yaml,application/json" hidden onChange={(e) => loadFile(e.target.files?.[0])} />
      </label>

      {checked && !checked.ok ? (
        <div style={{ marginTop: 12, fontSize: 12.5, color: 'var(--accent)' }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            {checked.issues.length} problem{checked.issues.length === 1 ? '' : 's'} to fix
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
            {checked.issues.slice(0, 20).map((i, n) => (
              <li key={n}><code>{where(i)}</code>: {i.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {checked?.ok ? (
        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: 'var(--text)' }}>
            <b>{checked.manifest.name}</b> <span style={{ color: 'var(--text-tert)' }}>· {checked.manifest.id} · v{checked.manifest.version}</span>
            <div style={{ fontSize: 12, color: 'var(--text-sec)', marginTop: 2 }}>
              {checked.current ? `New version of your app (published: v${checked.current.latest_version}).` : 'A new app.'} Works with {worksWith(requiredAppsVersion(checked.manifest))}.
            </div>
          </div>

          {checked.error ? <div style={{ fontSize: 12.5, color: 'var(--accent)' }}>{checked.error}</div> : null}

          {checked.update ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-sec)', lineHeight: 1.6 }}>
              <div style={{ color: 'var(--text)' }}>
                {checked.update.kind === 'breaking'
                  ? `Breaking update${checked.update.migrates ? ': installed copies run its migrate steps' : ''}.`
                  : checked.update.kind === 'additive'
                    ? 'Additive update: installed copies can update automatically.'
                    : 'Only the version changed.'}
              </div>
              {checked.update.changes.length > 0 ? (
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {checked.update.changes.slice(0, 12).map((c, n) => (
                    <li key={n}>{c.kind === 'breaking' ? '⚠ ' : ''}<code>{c.path}</code>: {c.message}</li>
                  ))}
                </ul>
              ) : null}
              {checked.update.issues.map((i, n) => (
                <div key={n} style={{ color: 'var(--accent)' }}><code>{where(i)}</code>: {i.message}</div>
              ))}
            </div>
          ) : null}

          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <legend style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>Who can see it</legend>
            <label style={{ display: 'flex', gap: 8, fontSize: 12.5, color: 'var(--text)', alignItems: 'baseline' }}>
              <input type="radio" name="visibility" checked={visibility === 'public'} onChange={() => setVisibility('public')} />
              <span>Public <span style={{ color: 'var(--text-sec)' }}>— in the directory, anyone can install it</span></span>
            </label>
            <label style={{ display: 'flex', gap: 8, fontSize: 12.5, color: canPrivate ? 'var(--text)' : 'var(--text-tert)', alignItems: 'baseline' }}>
              <input type="radio" name="visibility" disabled={!canPrivate} checked={visibility === 'private'} onChange={() => setVisibility('private')} />
              <span>
                Private <span style={{ color: 'var(--text-sec)' }}>— only you see it and install it, from here</span>{' '}
                <span style={{ fontSize: 10.5, fontWeight: 600, padding: '1px 6px', borderRadius: 4, background: 'var(--bg-darker)', color: 'var(--text-sec)' }}>PRO</span>
                {!canPrivate ? <> · <Link to="/pricing" style={{ color: 'var(--accent)' }}>Upgrade</Link></> : null}
              </span>
            </label>
            {checked.current?.visibility === 'private' && !canPrivate ? (
              <div style={{ fontSize: 12, color: 'var(--text-sec)' }}>This app is private. Without Pro, a new version has to be public; the current one stays private.</div>
            ) : null}
          </fieldset>

          {checked.current ? (
            <textarea
              className="pomo-input"
              value={changelog}
              onChange={(e) => setChangelog(e.target.value)}
              placeholder="What's new (optional)"
              maxLength={2000}
              rows={2}
              style={{ width: '100%', fontSize: 12.5, resize: 'vertical' }}
            />
          ) : null}

          {error ? <div style={{ fontSize: 12.5, color: 'var(--accent)' }}>{error}</div> : null}
          <div>
            <button className="pomo-btn pomo-btn-primary" disabled={blocked || busy} onClick={() => void publish()}>
              {busy ? 'Publishing…' : checked.current ? `Publish v${checked.manifest.version}` : 'Publish'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ─── Your apps ─────────────────────────────────────────────────────────────────

/** What's known about an app being installed: by sync (with the dashboard's id to open it) or by the extension. */
interface InstalledInfo {
  /** The synced install's id: the dashboard can open it. */
  id?: string;
  version: string;
}

function AppRow({ app, synced, onTakenDown }: { app: DirectoryListing; synced: InstalledInfo | undefined; onTakenDown: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [install, setInstall] = useState<'opened' | 'waiting' | 'no-extension' | null>(null);
  // This browser's extension knows even without sync. Asked again when the tab
  // gets focus: the install finishes in the popup, outside this page.
  const [local, setLocal] = useState<{ installed: boolean; version?: string } | null>(null);
  useEffect(() => {
    let live = true;
    // Replies can arrive out of order (one may time out after a later one
    // answered): only the latest counts, and no answer never unsays one.
    let latest = 0;
    const ask = () => {
      const n = ++latest;
      void appStatusInExtension(app.slug).then((r) => {
        if (live && n === latest && r !== null) setLocal(r);
      });
    };
    ask();
    window.addEventListener('focus', ask);
    return () => {
      live = false;
      window.removeEventListener('focus', ask);
    };
  }, [app.slug]);
  // The extension in this browser wins over sync: it's the copy an Install here would change.
  const installed: InstalledInfo | null = local?.installed && local.version
    ? { ...(synced?.id ? { id: synced.id } : {}), version: local.version }
    : local?.installed === false ? null : synced ?? null;
  const outdated = installed !== null && compareVersions(installed.version, app.latest_version) < 0;
  const upToDate = installed !== null && !outdated;
  // Installed now: the "confirm it in the popup" hint is done.
  useEffect(() => {
    if (upToDate) setInstall(null);
  }, [upToDate]);

  const installApp = () => {
    void installInExtension(app.slug).then((r) => setInstall(!r?.ok ? 'no-extension' : r.opened ? 'opened' : 'waiting'));
  };

  const takeDown = () => {
    setError(null);
    takeDownPlugin(api, app.slug)
      .then(onTakenDown)
      .catch((e: unknown) => setError(message(e, "Couldn't take it down.")));
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
      <span style={{ width: 28, height: 28, borderRadius: 7, background: 'var(--bg-darker)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, color: 'var(--text-sec)', flexShrink: 0 }}>
        {app.name[0]?.toUpperCase()}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text)', fontWeight: 500 }}>
          {app.visibility === 'public' ? (
            <Link to={`/apps/${app.slug}`} style={{ color: 'inherit' }}>{app.name}</Link>
          ) : (
            app.name
          )}{' '}
          <span style={{ fontSize: 11.5, fontWeight: 400, color: 'var(--text-tert)' }}>
            v{app.latest_version} · {app.visibility === 'private' ? 'Private' : 'Public'}
            {app.has_today ? ' · Today widget' : ''}
          </span>
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-sec)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {app.description ?? app.slug}
        </div>
        {error ? <div style={{ fontSize: 11.5, color: 'var(--accent)' }}>{error}</div> : null}
        {install === 'opened' ? (
          <div style={{ fontSize: 11.5, color: 'var(--text-sec)' }}>Opened in Pomodoso. Confirm the install there.</div>
        ) : install === 'waiting' ? (
          <div style={{ fontSize: 11.5, color: 'var(--text-sec)' }}>Click the Pomodoso icon in Chrome's toolbar to finish installing.</div>
        ) : install === 'no-extension' ? (
          <div style={{ fontSize: 11.5, color: 'var(--text-sec)' }}>
            Installing needs the Pomodoso extension for Chrome (1.4 or later), signed in with this account.{' '}
            <a href={CHROME_STORE_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>Get it</a>
          </div>
        ) : null}
      </div>
      {installed && !outdated ? (
        installed.id ? (
          <Link className="pomo-btn" style={{ fontSize: 11.5, padding: '4px 10px' }} aria-label={`Open ${app.name}`} to={`/dashboard/apps?open=${installed.id}`}>
            <i className="ti ti-check" style={{ marginRight: 4 }} />
            Installed · Open
          </Link>
        ) : (
          <span className="pomo-btn" style={{ fontSize: 11.5, padding: '4px 10px', cursor: 'default', color: 'var(--text-sec)' }} aria-label={`${app.name} is installed`}>
            <i className="ti ti-check" style={{ marginRight: 4 }} />
            Installed
          </span>
        )
      ) : (
        <button className="pomo-btn" style={{ fontSize: 11.5, padding: '4px 10px' }} aria-label={`${outdated ? 'Update' : 'Install'} ${app.name}`} title={outdated ? `You have v${installed.version}` : undefined} onClick={installApp}>
          <i className={`ti ti-${outdated ? 'refresh' : 'download'}`} style={{ marginRight: 4 }} />
          {outdated ? `Update to v${app.latest_version}` : 'Install'}
        </button>
      )}
      {confirming ? (
        <button
          className="pomo-btn"
          style={{ fontSize: 11, padding: '4px 8px', color: 'var(--accent)', borderColor: 'var(--accent)' }}
          onClick={takeDown}
          onBlur={() => setConfirming(false)}
          autoFocus
        >
          Confirm take down
        </button>
      ) : (
        <button className="pomo-btn pomo-btn-icon" aria-label={`Take down ${app.name}`} title="Take down" onClick={() => setConfirming(true)}>
          <i className="ti ti-trash" />
        </button>
      )}
    </div>
  );
}

// ─── Page ──────────────────────────────────────────────────────────────────────

export default function AppsPage() {
  const [params] = useSearchParams();
  const { entitlements } = useAuth();
  const installedApps = useInstalledApps(entitlements.features.sync);
  // The extension's "Publish this app" (captured from the URL at boot), else an installed app's Publish below.
  const [seed, setSeed] = useState<PublishSeed | null>(null);
  // Taken once by the form: coming back to the list doesn't refill it.
  const clearSeed = useCallback(() => setSeed(null), []);
  useEffect(() => {
    const text = takePublishDraft();
    if (text !== null) setSeed({ text, from: 'link' });
  }, []);
  const [mine, setMine] = useState<DirectoryListing[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    setError(null);
    myPlugins(api)
      .then(setMine)
      .catch((e: unknown) => setError(message(e, "Couldn't load your apps.")));
  };

  useEffect(refresh, []);

  // An install or update finishes in the extension's popup, outside this page:
  // read the synced installs again when the tab gets focus back. Not while an
  // app is open: there Published by you is hidden, and a reload racing a save
  // could put the older copy back on screen.
  const reloadInstalled = installedApps.reload;
  const appOpen = params.get('open') !== null;
  useEffect(() => {
    if (appOpen) return;
    window.addEventListener('focus', reloadInstalled);
    return () => window.removeEventListener('focus', reloadInstalled);
  }, [reloadInstalled, appOpen]);

  return (
    <>
      <div className="pomo-page-header">
        <div>
          <div className="pomo-eyebrow">Your extension</div>
          <h1 className="pomo-page-title">Apps</h1>
        </div>
        <Link to="/apps" className="pomo-link-btn" style={{ fontSize: 13 }}>Browse the directory →</Link>
      </div>

      <InstalledApps state={installedApps} onPublish={(a) => setSeed({ text: manifestToYaml(a.manifest), from: 'installed' })} />

      {/* An open app takes the page; publishing is for the list. */}
      {params.get('open') ? null : (
      <>
      {error && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 12 }}>{error}</p>}

      <div className="pomo-card" style={{ maxWidth: 720, marginBottom: 16 }}>
        <div className="pomo-card-header">
          <div className="pomo-card-title"><i className="ti ti-world-upload" /> Published by you</div>
        </div>
        {mine === null && !error ? (
          <div style={{ color: 'var(--text-tert)', fontSize: 13, padding: '8px 0' }}>Loading…</div>
        ) : mine?.length === 0 ? (
          <div className="pomo-empty">
            <i className="ti ti-apps" />
            You haven't published any apps yet.
          </div>
        ) : (
          mine?.map((a) => {
            const s = installedApps.apps?.find((x) => x.slug === a.slug);
            return <AppRow key={a.slug} app={a} synced={s ? { id: s.id, version: s.manifest.version } : undefined} onTakenDown={refresh} />;
          })
        )}
      </div>

      <PublishPanel mine={mine ?? []} seed={seed} onSeedUsed={clearSeed} onPublished={refresh} />
      </>
      )}
    </>
  );
}
