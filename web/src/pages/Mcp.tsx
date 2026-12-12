import { useState, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { MCP_EXAMPLES } from '../lib/mcp-examples.ts';
import {
  MCP_FREE_LIMIT,
  MCP_LAUNCHED,
  MCP_REMOTE_URL,
  MCP_TIMER_LAUNCHED,
} from '../lib/mcp-launch.ts';
import { Seo } from '../seo.tsx';
import { useAuth } from '../lib/AuthContext.tsx';

// ─── Design tokens (matches Landing.tsx) ─────────────────────────────────────

const ACCENT = '#f97316';
const CONTACT = 'hello@pomodoso.com';
const BG = 'linear-gradient(175deg, #111118 0%, #0a0a0e 60%, #08080b 100%)';
const GRID_BG: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
  backgroundSize: '52px 52px',
};
// Extra top offset so anchor links clear the fixed nav (52 px) + breathing room.
const SCROLL_MT: React.CSSProperties = { scrollMarginTop: 72 };

// ─── Shared components ────────────────────────────────────────────────────────

function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" fill="none">
      <circle cx="48" cy="48" r="36" stroke="#C8553D" strokeWidth="6" />
      <circle cx="74" cy="22" r="9" fill="#C8553D" />
      <circle cx="48" cy="48" r="10" fill="#1A1A17" />
    </svg>
  );
}

function McpNav({ authed }: { authed: boolean }) {
  const lnk = (e: React.MouseEvent) =>
    ((e.currentTarget as HTMLElement).style.color = '#fff');
  const lnkOut = (e: React.MouseEvent) =>
    ((e.currentTarget as HTMLElement).style.color = 'rgba(255,255,255,0.45)');

  // Nav links that always appear
  const baseLinks: [string, string][] = [['/', 'Home'], ['/apps', 'Apps']];
  // Links that only make sense when MCP is live
  const mcpLinks: [string, string][] = MCP_LAUNCHED
    ? [['#install', 'Install'], ['#examples', 'Examples'], ['#limits', 'Limits']]
    : [];
  const allLinks = [...baseLinks, ...mcpLinks];

  return (
    <nav
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 50,
        borderBottom: '1px solid rgba(255,255,255,0.06)',
        backdropFilter: 'blur(14px)',
        background: 'rgba(11,11,16,0.85)',
      }}
    >
      <div
        style={{
          maxWidth: 1100,
          margin: '0 auto',
          padding: '0 20px',
          height: 52,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
          <Link
            to="/"
            style={{ display: 'flex', alignItems: 'center', gap: 8, textDecoration: 'none' }}
          >
            <Logo size={22} />
            <span style={{ fontWeight: 700, fontSize: 15, letterSpacing: '-0.02em', color: '#fff' }}>
              Pomodoso
            </span>
          </Link>
          <div className="lp-nav-links" style={{ display: 'flex', gap: 22 }}>
            {allLinks.map(([href, label]) => (
              <a
                key={label}
                href={href}
                style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', textDecoration: 'none' }}
                onMouseEnter={lnk}
                onMouseLeave={lnkOut}
              >
                {label}
              </a>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {authed ? (
            <Link
              to="/dashboard"
              style={{
                fontSize: 13,
                fontWeight: 600,
                padding: '6px 14px',
                borderRadius: 8,
                background: ACCENT,
                color: '#fff',
                textDecoration: 'none',
                boxShadow: `0 2px 10px ${ACCENT}40`,
              }}
            >
              Dashboard
            </Link>
          ) : (
            <>
              <Link
                to="/login"
                style={{
                  fontSize: 13,
                  color: 'rgba(255,255,255,0.45)',
                  padding: '6px 12px',
                  textDecoration: 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                Sign in
              </Link>
              <Link
                to="/login?mode=signup"
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  padding: '6px 14px',
                  borderRadius: 8,
                  border: `1px solid ${ACCENT}`,
                  color: '#fff',
                  textDecoration: 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                Sign up
              </Link>
            </>
          )}
        </div>
      </div>
    </nav>
  );
}

function McpFooter() {
  const s: React.CSSProperties = {
    fontSize: 13,
    color: 'rgba(255,255,255,0.38)',
    textDecoration: 'none',
  };
  const h = (e: React.MouseEvent) =>
    ((e.currentTarget as HTMLElement).style.color = 'rgba(255,255,255,0.75)');
  const l = (e: React.MouseEvent) =>
    ((e.currentTarget as HTMLElement).style.color = 'rgba(255,255,255,0.38)');
  return (
    <footer style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: '18px 20px' }}>
      <div
        style={{
          maxWidth: 1100,
          margin: '0 auto',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <Link
          to="/"
          style={{ display: 'flex', alignItems: 'center', gap: 7, textDecoration: 'none' }}
        >
          <Logo size={18} />
          <span style={{ fontSize: 13, fontWeight: 600, color: 'rgba(255,255,255,0.45)' }}>
            Pomodoso
          </span>
        </Link>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
          <Link to="/terms" style={s} onMouseEnter={h} onMouseLeave={l}>Terms of Service</Link>
          <Link to="/privacy" style={s} onMouseEnter={h} onMouseLeave={l}>Privacy Policy</Link>
          <Link to="/refund" style={s} onMouseEnter={h} onMouseLeave={l}>Refund Policy</Link>
          <Link to="/gdpr" style={s} onMouseEnter={h} onMouseLeave={l}>GDPR</Link>
          <a
            href="https://github.com/Pomodoso/pomodoso"
            target="_blank"
            rel="noopener noreferrer"
            style={s}
            onMouseEnter={h}
            onMouseLeave={l}
          >
            GitHub
          </a>
          <a href={`mailto:${CONTACT}`} style={s} onMouseEnter={h} onMouseLeave={l}>Contact</a>
        </div>
      </div>
    </footer>
  );
}

// ─── Code block with copy button ─────────────────────────────────────────────
// Copy button lives in a header bar above the code — no overlap at any width.
// white-space:pre + overflow-x:auto keeps tokens whole.

type CopyState = 'idle' | 'copied' | 'error';

function CodeBlock({ code, lang = 'sh' }: { code: string; lang?: string }) {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
    setTimeout(() => setCopyState('idle'), 1800);
  }, [code]);

  const btnLabel =
    copyState === 'copied' ? '✓ Copied' : copyState === 'error' ? '✕ Failed' : 'Copy';
  const btnColor =
    copyState === 'copied' ? ACCENT : copyState === 'error' ? '#f87171' : 'rgba(255,255,255,0.5)';
  const btnBg =
    copyState === 'copied'
      ? 'rgba(249,115,22,0.18)'
      : copyState === 'error'
        ? 'rgba(248,113,113,0.12)'
        : 'rgba(255,255,255,0.07)';

  return (
    <div
      style={{
        marginTop: 8,
        background: 'rgba(0,0,0,0.45)',
        border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 10,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 10px 6px 14px',
          borderBottom: '1px solid rgba(255,255,255,0.06)',
          background: 'rgba(255,255,255,0.03)',
        }}
      >
        <span
          style={{
            fontSize: 11,
            color: 'rgba(255,255,255,0.3)',
            fontFamily: 'ui-monospace,monospace',
          }}
        >
          {lang}
        </span>
        <button
          onClick={copy}
          aria-label={
            copyState === 'error'
              ? 'Copy failed — clipboard may be unavailable'
              : 'Copy code'
          }
          style={{
            background: btnBg,
            border: `1px solid ${copyState === 'copied' ? ACCENT + '50' : copyState === 'error' ? 'rgba(248,113,113,0.4)' : 'rgba(255,255,255,0.1)'}`,
            borderRadius: 5,
            padding: '2px 8px',
            fontSize: 11,
            color: btnColor,
            cursor: 'pointer',
            transition: 'all 0.15s',
            lineHeight: 1.6,
            fontFamily: 'inherit',
          }}
        >
          {btnLabel}
        </button>
      </div>
      <pre
        style={{
          overflowX: 'auto',
          whiteSpace: 'pre',
          margin: 0,
          padding: '14px 16px',
          fontSize: 13,
          lineHeight: 1.6,
          color: '#fbbf79',
          fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace',
        }}
        aria-label={`${lang} code`}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

// ─── Client install tabs ──────────────────────────────────────────────────────

type ClientTab = 'claude-code' | 'codex' | 'cursor' | 'other' | 'remote';

const CLIENT_TABS: { id: ClientTab; label: string }[] = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'other', label: 'Other MCP clients' },
  { id: 'remote', label: 'Remote HTTP' },
];

// Revocation note for a fixed named profile (e.g. claude-code).
function RevocationNoteFixed({ profile }: { profile: string }) {
  return (
    <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', lineHeight: 1.6, margin: '8px 0 0' }}>
      If the connection is revoked from Pomodoso, remove only the credential file for that
      profile first:{' '}
      <code style={{ color: '#fbbf79' }}>{`~/.config/pomodoso/mcp-${profile}.json`}</code>. Then
      run <code style={{ color: '#fbbf79' }}>connect</code> again with{' '}
      <code style={{ color: '#fbbf79' }}>{`--profile ${profile}`}</code> and restart the agent.
    </p>
  );
}

// Revocation note for the generic case (Codex, Cursor, Other) where the user
// may have used any --profile NAME or the default.
function RevocationNoteGeneric() {
  return (
    <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', lineHeight: 1.6, margin: '8px 0 0' }}>
      If the connection is revoked from Pomodoso, remove only the credential file for the
      revoked profile:{' '}
      <code style={{ color: '#fbbf79' }}>~/.config/pomodoso/mcp-NAME.json</code> (use{' '}
      <code style={{ color: '#fbbf79' }}>mcp-default.json</code> if no{' '}
      <code style={{ color: '#fbbf79' }}>--profile</code> was passed). Then run{' '}
      <code style={{ color: '#fbbf79' }}>connect</code> again with the same{' '}
      <code style={{ color: '#fbbf79' }}>--profile NAME</code> and restart the agent.
    </p>
  );
}

function InstallTabs() {
  const [active, setActive] = useState<ClientTab>('claude-code');
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const activeIndex = CLIENT_TABS.findIndex((t) => t.id === active);

  function handleKeyDown(e: React.KeyboardEvent) {
    let next = activeIndex;
    if (e.key === 'ArrowRight') next = (activeIndex + 1) % CLIENT_TABS.length;
    else if (e.key === 'ArrowLeft') next = (activeIndex - 1 + CLIENT_TABS.length) % CLIENT_TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = CLIENT_TABS.length - 1;
    else return;
    e.preventDefault();
    const target = CLIENT_TABS[next]!;
    setActive(target.id);
    tabRefs.current[target.id]?.focus();
  }

  return (
    <div>
      {/* Tab bar */}
      <div
        role="tablist"
        aria-label="Installation method by agent"
        onKeyDown={handleKeyDown}
        style={{
          display: 'flex',
          gap: 4,
          flexWrap: 'wrap',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          marginBottom: 20,
        }}
      >
        {CLIENT_TABS.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            role="tab"
            aria-selected={active === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={active === t.id ? 0 : -1}
            ref={(el) => { tabRefs.current[t.id] = el; }}
            onClick={() => setActive(t.id)}
            style={{
              background: 'none',
              border: 'none',
              borderBottom: active === t.id ? `2px solid ${ACCENT}` : '2px solid transparent',
              color: active === t.id ? '#fff' : 'rgba(255,255,255,0.45)',
              fontSize: 13,
              fontWeight: active === t.id ? 600 : 400,
              padding: '6px 12px',
              cursor: 'pointer',
              marginBottom: -1,
              transition: 'color 0.15s',
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* All panels kept in DOM; inactive ones are hidden so aria-controls resolves. */}
      {CLIENT_TABS.map((t) => (
        <div
          key={t.id}
          id={`panel-${t.id}`}
          role="tabpanel"
          aria-labelledby={`tab-${t.id}`}
          // tabIndex on the panel gives Tab a landing point before the first CodeBlock
          tabIndex={active === t.id ? 0 : -1}
          hidden={active !== t.id}
          style={{ outlineOffset: 2 }}
        >
          {t.id === 'claude-code' && <ClaudeCodePanel />}
          {t.id === 'codex' && <CodexPanel />}
          {t.id === 'cursor' && <CursorPanel />}
          {t.id === 'other' && <OtherPanel />}
          {t.id === 'remote' && <RemotePanel />}
        </div>
      ))}
    </div>
  );
}

// ─── Individual tab panel content ────────────────────────────────────────────

function ClaudeCodePanel() {
  return (
    <>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginBottom: 12 }}>
        The recommended path installs the MCP server <em>and</em> the Pomodoso skills in one
        step, using the Claude Code plugin. Run these commands{' '}
        <strong style={{ color: '#fff' }}>inside Claude Code</strong>:
      </p>
      <CodeBlock code="/plugin install pomodoso --marketplace Pomodoso/pomodoso-mcp" />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Before Claude Code 2.1.275, use the two-step form:
      </p>
      <CodeBlock
        code={`/plugin marketplace add Pomodoso/pomodoso-mcp\n/plugin install pomodoso@pomodoso`}
      />
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        Then pair the plugin's profile from your terminal (Unix, Node.js 22+):
      </p>
      <CodeBlock
        code={`npx -y @pomodoso/mcp connect --name "Claude Code" --profile claude-code`}
      />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Open the printed URL, enter the verification code, approve the permissions, then restart
        Claude Code so it loads the tools. The plugin uses stdio — don't also add the remote URL
        in Claude Code.
      </p>
      <RevocationNoteFixed profile="claude-code" />
      <PluginSkillNote />
    </>
  );
}

function CodexPanel() {
  return (
    <>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginBottom: 12 }}>
        Pair on the machine that runs Codex (Unix, Node.js 22+):
      </p>
      <CodeBlock code={`npx -y @pomodoso/mcp connect --name "Codex"`} />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Open the printed URL, enter the verification code and approve the permissions. This saves
        a credential as the <code style={{ color: '#fbbf79' }}>default</code> profile. To run
        multiple agents on the same machine, pass the same{' '}
        <code style={{ color: '#fbbf79' }}>--profile NAME</code> to both{' '}
        <code style={{ color: '#fbbf79' }}>connect</code> and the{' '}
        <code style={{ color: '#fbbf79' }}>args</code> array below.
      </p>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        Add to <code style={{ color: '#fbbf79' }}>~/.codex/config.toml</code>:
      </p>
      <CodeBlock
        lang="toml"
        code={`[mcp_servers.pomodoso]\ncommand = "npx"\nargs    = ["-y", "@pomodoso/mcp"]`}
      />
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        Restart Codex so it loads the tools. Install the skill so Codex knows when and how to use
        them:
      </p>
      <CodeBlock code="npx skills add Pomodoso/pomodoso-mcp" />
      <RevocationNoteGeneric />
      <SeparateSkillNote />
    </>
  );
}

function CursorPanel() {
  return (
    <>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginBottom: 12 }}>
        Pair on the machine that runs Cursor (Unix, Node.js 22+):
      </p>
      <CodeBlock code={`npx -y @pomodoso/mcp connect --name "Cursor"`} />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Open the printed URL, enter the verification code and approve the permissions. This saves
        a credential as the <code style={{ color: '#fbbf79' }}>default</code> profile. To run
        multiple agents on the same machine, pass the same{' '}
        <code style={{ color: '#fbbf79' }}>--profile NAME</code> to both{' '}
        <code style={{ color: '#fbbf79' }}>connect</code> and the{' '}
        <code style={{ color: '#fbbf79' }}>args</code> array below.
      </p>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        Add to <code style={{ color: '#fbbf79' }}>~/.cursor/mcp.json</code>:
      </p>
      <CodeBlock
        lang="json"
        code={`{\n  "mcpServers": {\n    "pomodoso": { "command": "npx", "args": ["-y", "@pomodoso/mcp"] }\n  }\n}`}
      />
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        Restart Cursor so it loads the tools. Install the skill:
      </p>
      <CodeBlock code="npx skills add Pomodoso/pomodoso-mcp" />
      <RevocationNoteGeneric />
      <SeparateSkillNote />
    </>
  );
}

function OtherPanel() {
  return (
    <>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginBottom: 12 }}>
        Any MCP client that supports stdio can connect. Pair on the machine that runs the agent
        (Unix, Node.js 22+):
      </p>
      <CodeBlock code={`npx -y @pomodoso/mcp connect --name "My agent"`} />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Open the printed URL, enter the verification code and approve the permissions. This saves
        a credential as the <code style={{ color: '#fbbf79' }}>default</code> profile. To run
        multiple agents on the same machine, pass the same{' '}
        <code style={{ color: '#fbbf79' }}>--profile NAME</code> to both{' '}
        <code style={{ color: '#fbbf79' }}>connect</code> and your client's configuration.
        Configure the client with <code style={{ color: '#fbbf79' }}>npx</code> as the executable
        and <code style={{ color: '#fbbf79' }}>-y @pomodoso/mcp</code> as its arguments, then
        restart it.
      </p>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        If your client supports{' '}
        <a href="https://skills.sh" target="_blank" rel="noopener noreferrer" style={{ color: ACCENT }}>
          skills.sh
        </a>
        , install the skill:
      </p>
      <CodeBlock code="npx skills add Pomodoso/pomodoso-mcp" />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Or copy{' '}
        <a
          href="https://github.com/Pomodoso/pomodoso-mcp/tree/main/skills"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: ACCENT }}
        >
          skills/
        </a>{' '}
        from the mirror repo to your agent's skills folder.
      </p>
      <RevocationNoteGeneric />
    </>
  );
}

function RemotePanel() {
  return (
    <>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginBottom: 12 }}>
        In any client that supports OAuth + Streamable HTTP, point it at:
      </p>
      <CodeBlock code={MCP_REMOTE_URL} lang="text" />
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        In Claude Code:
      </p>
      <CodeBlock code={`claude mcp add --transport http pomodoso ${MCP_REMOTE_URL}`} />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Then open the <code style={{ color: '#fbbf79' }}>/mcp</code> command in Claude Code,
        select <code style={{ color: '#fbbf79' }}>pomodoso</code>, and complete the OAuth sign-in
        in your browser to approve the permissions.
      </p>
      <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', marginTop: 16, marginBottom: 8 }}>
        Install the skill so your agent knows when and how to use the tools:
      </p>
      <CodeBlock code="npx skills add Pomodoso/pomodoso-mcp" />
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 8 }}>
        Or copy{' '}
        <a
          href="https://github.com/Pomodoso/pomodoso-mcp/tree/main/skills"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: ACCENT }}
        >
          skills/
        </a>{' '}
        from the mirror repo following your client's instructions.
      </p>
      <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', marginTop: 10 }}>
        The remote connection does not support the Chrome timer bridge or local stdio profiles.
        If you use Claude Code, the plugin (stdio) tab is the recommended setup — don't use both
        under the same name.
      </p>
    </>
  );
}

function PluginSkillNote() {
  return (
    <div
      style={{
        marginTop: 16,
        padding: '12px 14px',
        background: 'rgba(249,115,22,0.07)',
        border: `1px solid ${ACCENT}25`,
        borderRadius: 10,
        fontSize: 13,
        color: 'rgba(255,255,255,0.6)',
      }}
    >
      <span style={{ color: ACCENT, fontWeight: 600 }}>Skills included.</span> The plugin bundles
      both Pomodoso skills — no separate install needed. If you connected another way, install them
      separately with{' '}
      <code style={{ color: '#fbbf79' }}>npx skills add Pomodoso/pomodoso-mcp</code>.
    </div>
  );
}

function SeparateSkillNote() {
  return (
    <div
      style={{
        marginTop: 16,
        padding: '12px 14px',
        background: 'rgba(249,115,22,0.07)',
        border: `1px solid ${ACCENT}25`,
        borderRadius: 10,
        fontSize: 13,
        color: 'rgba(255,255,255,0.6)',
      }}
    >
      <span style={{ color: ACCENT, fontWeight: 600 }}>Why install the skill?</span> The MCP tools
      connect the server, but the skill teaches your agent when and how to use Pomodoso well.
      Without it the tools are available but the agent has no context for them.
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function Mcp() {
  const { session, loading } = useAuth();
  const authed = !loading && !!session;

  return (
    <div
      style={{
        background: BG,
        color: '#f1f1f2',
        fontFamily: 'system-ui,-apple-system,sans-serif',
        minHeight: '100vh',
      }}
    >
      <Seo
        title="Pomodoso MCP — Connect your AI agent"
        description="Let Claude Code, Codex, Cursor or any MCP client manage your tasks, log focus time and read your Pomodoso data."
        path="/mcp"
      />
      <McpNav authed={authed} />

      {/* Hero */}
      <section
        style={{
          paddingTop: 120,
          paddingBottom: 72,
          textAlign: 'center',
          position: 'relative',
          overflow: 'hidden',
          ...GRID_BG,
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: -60,
            left: '50%',
            transform: 'translateX(-50%)',
            width: 700,
            height: 400,
            background: `radial-gradient(ellipse at 50% 0%, ${ACCENT}18 0%, transparent 60%)`,
            pointerEvents: 'none',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'linear-gradient(to bottom, transparent 60%, #0a0a0e 100%)',
            pointerEvents: 'none',
          }}
        />
        <div style={{ maxWidth: 680, margin: '0 auto', padding: '0 20px', position: 'relative' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              padding: '4px 12px',
              borderRadius: 999,
              border: `1px solid ${ACCENT}35`,
              background: 'rgba(249,115,22,0.07)',
              fontSize: 12,
              color: ACCENT,
              marginBottom: 24,
              fontWeight: 600,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
            }}
          >
            Model Context Protocol
          </div>
          <h1
            style={{
              fontSize: 'clamp(2rem,5vw,3.25rem)',
              fontWeight: 800,
              letterSpacing: '-0.03em',
              lineHeight: 1.1,
              margin: '0 0 16px',
              color: '#fff',
            }}
          >
            Your AI agent,{' '}
            <span style={{ color: ACCENT }}>inside Pomodoso.</span>
          </h1>
          <p
            style={{
              fontSize: 16,
              color: 'rgba(255,255,255,0.5)',
              lineHeight: 1.7,
              maxWidth: 500,
              margin: '0 auto 32px',
            }}
          >
            Connect Claude Code, Codex, Cursor or any MCP client. Your agent plans your day, logs
            focus time, keeps your habits and writes your weekly report — without leaving your flow.
          </p>
          {!MCP_LAUNCHED && (
            <p
              style={{
                fontSize: 14,
                color: 'rgba(255,255,255,0.4)',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: 10,
                padding: '10px 16px',
                display: 'inline-block',
              }}
            >
              Agent connections aren't available yet. Check back soon.
            </p>
          )}
        </div>
      </section>

      {MCP_LAUNCHED && (
        <main style={{ maxWidth: 820, margin: '0 auto', padding: '0 20px 80px' }}>

          {/* ── 1. Install ──────────────────────────────────────────────────── */}
          <section
            id="install"
            aria-labelledby="install-heading"
            style={{ marginBottom: 64, ...SCROLL_MT }}
          >
            <SectionLabel number={1} label="Install" />
            <h2
              id="install-heading"
              style={{
                fontSize: 'clamp(1.4rem,3vw,1.9rem)',
                fontWeight: 700,
                letterSpacing: '-0.025em',
                margin: '0 0 8px',
                color: '#fff',
              }}
            >
              Connect your agent
            </h2>
            <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.5)', margin: '0 0 24px', lineHeight: 1.6 }}>
              Pick your client below. The Claude Code plugin is the recommended path — it installs
              the MCP server and the skills in one step.
            </p>
            <Card>
              <InstallTabs />
            </Card>
          </section>

          {/* ── 2. What to ask ──────────────────────────────────────────────── */}
          <section
            id="examples"
            aria-labelledby="examples-heading"
            style={{ marginBottom: 64, ...SCROLL_MT }}
          >
            <SectionLabel number={2} label="Use it" />
            <h2
              id="examples-heading"
              style={{
                fontSize: 'clamp(1.4rem,3vw,1.9rem)',
                fontWeight: 700,
                letterSpacing: '-0.025em',
                margin: '0 0 8px',
                color: '#fff',
              }}
            >
              What to ask your agent
            </h2>
            <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.5)', margin: '0 0 24px', lineHeight: 1.6 }}>
              Each example maps to real MCP tools.
            </p>
            <ul
              style={{
                listStyle: 'none',
                padding: 0,
                margin: 0,
                display: 'grid',
                gap: 14,
                gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
              }}
            >
              {MCP_EXAMPLES.map((e) => (
                <li
                  key={e.title}
                  style={{
                    background:
                      'linear-gradient(150deg, rgba(255,255,255,0.055) 0%, rgba(255,255,255,0.02) 100%)',
                    border: '1px solid rgba(255,255,255,0.07)',
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.09)',
                    borderRadius: 14,
                    padding: '18px 20px',
                  }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: '0.07em',
                      textTransform: 'uppercase',
                      color: ACCENT,
                      marginBottom: 10,
                    }}
                  >
                    {e.title}
                  </div>
                  <p style={{ fontSize: 14, color: '#fff', margin: '0 0 8px', lineHeight: 1.5, fontStyle: 'italic' }}>
                    "{e.ask}"
                  </p>
                  <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', margin: 0, lineHeight: 1.5 }}>
                    {e.does}
                  </p>
                </li>
              ))}
            </ul>
          </section>

          {/* ── 3. Timer bridge (optional) ──────────────────────────────────── */}
          {MCP_TIMER_LAUNCHED && (
            <section
              id="timer"
              aria-labelledby="timer-heading"
              style={{ marginBottom: 64, ...SCROLL_MT }}
            >
              <SectionLabel number={3} label="Optional" />
              <h2
                id="timer-heading"
                style={{
                  fontSize: 'clamp(1.4rem,3vw,1.9rem)',
                  fontWeight: 700,
                  letterSpacing: '-0.025em',
                  margin: '0 0 8px',
                  color: '#fff',
                }}
              >
                Chrome timer bridge
              </h2>
              <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.5)', margin: '0 0 24px', lineHeight: 1.6 }}>
                A local stdio connection can read and control the Pomodoro in the Pomodoso Chrome
                extension on the same macOS or Linux machine. Remote connections and the iOS app
                can't. Install the bridge from your terminal, then allow it in the extension under{' '}
                <strong style={{ color: 'rgba(255,255,255,0.7)' }}>Settings → Agents</strong>.
                Reading the timer and controlling it are two separate opt-ins in the extension.
              </p>
              <Card>
                <CodeBlock code="npx -y @pomodoso/mcp install-timer-host" />
                <details style={{ marginTop: 20 }}>
                  <summary
                    style={{
                      fontSize: 13,
                      color: 'rgba(255,255,255,0.45)',
                      cursor: 'pointer',
                      userSelect: 'none',
                    }}
                  >
                    How to use it and uninstall
                  </summary>
                  <div style={{ marginTop: 12 }}>
                    <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6, margin: '0 0 10px' }}>
                      This requires a manually configured stdio entry (not the Claude Code plugin,
                      whose arguments are fixed). Add{' '}
                      <code style={{ color: '#fbbf79' }}>--local-timer-status</code> to read the
                      timer, or{' '}
                      <code style={{ color: '#fbbf79' }}>--local-timer-control</code> to also start,
                      pause, resume and cancel it. Each flag requires the corresponding opt-in in
                      the extension under Settings → Agents.
                    </p>
                    <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6, margin: '0 0 10px' }}>
                      Pause, resume and cancel only apply to the Pomodoro the agent last read.
                      Cancelling never logs time and is refused while a task is attached. Start only
                      works while the timer is idle. After upgrading or switching Node, quit Chrome
                      and run <code style={{ color: '#fbbf79' }}>install-timer-host</code> again (it
                      refuses while Chrome holds the bridge open).
                    </p>
                    <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6, margin: 0 }}>
                      To uninstall, revoke access in the extension, quit Chrome and run:
                    </p>
                    <CodeBlock code="npx -y @pomodoso/mcp remove-timer-host" />
                  </div>
                </details>
              </Card>
            </section>
          )}

          {/* ── 4. Limits and permissions ────────────────────────────────────── */}
          <section
            id="limits"
            aria-labelledby="limits-heading"
            style={{ marginBottom: 32, ...SCROLL_MT }}
          >
            <SectionLabel number={MCP_TIMER_LAUNCHED ? 4 : 3} label="Limits &amp; permissions" />
            <h2
              id="limits-heading"
              style={{
                fontSize: 'clamp(1.4rem,3vw,1.9rem)',
                fontWeight: 700,
                letterSpacing: '-0.025em',
                margin: '0 0 8px',
                color: '#fff',
              }}
            >
              Limits and permissions
            </h2>
            <Card>
              <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', lineHeight: 1.7, margin: '0 0 12px' }}>
                Free accounts include{' '}
                <strong style={{ color: '#fff' }}>{MCP_FREE_LIMIT} changes a day</strong>, shared
                across every connected agent and renewed at midnight in your time zone. Changes,
                reports and App computed values count; reading your tasks, habits, meetings and Apps
                doesn't. Free agent sync requires your consent and covers one Pomodoso device.{' '}
                <Link to="/pricing" style={{ color: ACCENT }}>
                  Pro and Founder Lifetime
                </Link>{' '}
                have unlimited MCP uses.
              </p>
              <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.65)', lineHeight: 1.7, margin: 0 }}>
                Only grant the scopes a client needs. You can review and revoke connections from{' '}
                <strong style={{ color: 'rgba(255,255,255,0.8)' }}>Settings → Agents</strong>.
              </p>
            </Card>
          </section>
        </main>
      )}

      <McpFooter />
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function SectionLabel({ number, label }: { number: number; label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 26,
          height: 26,
          borderRadius: '50%',
          background: `${ACCENT}25`,
          border: `1px solid ${ACCENT}50`,
          fontSize: 12,
          fontWeight: 700,
          color: ACCENT,
          flexShrink: 0,
        }}
      >
        {number}
      </span>
      <span
        style={{
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          color: ACCENT,
        }}
        dangerouslySetInnerHTML={{ __html: label }}
      />
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        background:
          'linear-gradient(150deg, rgba(255,255,255,0.045) 0%, rgba(255,255,255,0.015) 100%)',
        border: '1px solid rgba(255,255,255,0.07)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.07)',
        borderRadius: 16,
        padding: '24px 24px',
      }}
    >
      {children}
    </div>
  );
}
