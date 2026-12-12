import { useState, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../lib/AuthContext.tsx'
import { useCrisp } from '../lib/useCrisp.ts'
import { Seo } from '../seo.tsx'
import { MCP_EXAMPLES } from '../lib/mcp-examples.ts'
import { MCP_FREE_FEATURE, MCP_FREE_LIMIT, MCP_LAUNCHED, MCP_PRO_FEATURE } from '../lib/mcp-launch.ts'

const CHROME_URL = 'https://chromewebstore.google.com/detail/pomodoso/kloaflkoffpkpldhaipegeabhhkijhbj'
const EDGE_URL = 'https://microsoftedge.microsoft.com/addons/detail/efkjbpejobbkcngnabdmnoeabhaajblm'

type Store = { url: string; browser: 'Chrome' | 'Edge' }
const CHROME_STORE: Store = { url: CHROME_URL, browser: 'Chrome' }
const EDGE_STORE: Store = { url: EDGE_URL, browser: 'Edge' }

// Chrome by default (that's what gets prerendered); Edge visitors are switched
// after mount so the prerendered HTML and the first client render match.
function useStore(): Store {
  const [store, setStore] = useState(CHROME_STORE)
  useEffect(() => {
    if (navigator.userAgent.includes('Edg/')) setStore(EDGE_STORE)
  }, [])
  return store
}

const ACCENT = '#f97316'
const CONTACT = 'hello@pomodoso.com'

const card: React.CSSProperties = {
  background: 'linear-gradient(150deg, rgba(255,255,255,0.055) 0%, rgba(255,255,255,0.02) 100%)',
  border: '1px solid rgba(255,255,255,0.07)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.09)',
  borderRadius: 14,
}

function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" fill="none">
      <circle cx="48" cy="48" r="36" stroke="#C8553D" strokeWidth="6" />
      <circle cx="74" cy="22" r="9" fill="#C8553D" />
      <circle cx="48" cy="48" r="10" fill="#1A1A17" />
    </svg>
  )
}

export default function Landing() {
  const { session, loading } = useAuth()
  const authed = !loading && !!session
  const store = useStore()
  useCrisp()
  return (
    <div style={{ background: 'linear-gradient(175deg, #111118 0%, #0a0a0e 60%, #08080b 100%)', color: '#f1f1f2', fontFamily: 'system-ui,-apple-system,sans-serif', minHeight: '100vh' }}>
      <Seo
        title="Pomodoso — Track your work, not your energy"
        description={MCP_LAUNCHED
          ? 'The agentic productivity app: a Pomodoro timer, tasks, habits and your own apps in Chrome, and your AI agent can work with your tasks, habits and apps through MCP.'
          : 'Chrome extension that auto-detects Linear and GitHub tickets, integrates a Pomodoro timer, tracks habits, and connects to Google Calendar.'}
        path="/"
      />
      <Nav authed={authed} store={store} />
      <Hero authed={authed} store={store} />
      {/* Agentic is the headline once MCP is public: its examples come first. */}
      {MCP_LAUNCHED && <McpSection />}
      <FeatureCarousel />
      <Apps />
      <HowItWorks />
      <Pricing authed={authed} store={store} />
      <FAQ />
      <PageFooter />
    </div>
  )
}

// ─── Nav ─────────────────────────────────────────────────────────────────────

function Nav({ authed, store }: { authed: boolean; store: Store }) {
  const lnk = (e: React.MouseEvent) => ((e.currentTarget as HTMLElement).style.color = '#fff')
  const lnkOut = (e: React.MouseEvent) => ((e.currentTarget as HTMLElement).style.color = 'rgba(255,255,255,0.45)')
  return (
    <nav style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 50, borderBottom: '1px solid rgba(255,255,255,0.06)', backdropFilter: 'blur(14px)', background: 'rgba(11,11,16,0.85)' }}>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '0 20px', height: 52, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
          <Link to="/" style={{ display: 'flex', alignItems: 'center', gap: 8, textDecoration: 'none' }}>
            <Logo size={22} />
            <span style={{ fontWeight: 700, fontSize: 15, letterSpacing: '-0.02em', color: '#fff' }}>Pomodoso</span>
          </Link>
          <div className="lp-nav-links" style={{ display: 'flex', gap: 22 }}>
            {[['#features', 'Features'], ['/apps', 'Apps'], ...(MCP_LAUNCHED ? [['/mcp', 'MCP']] : []), ['#pricing', 'Pricing'], ['#faq', 'FAQ']].map(([href, label]) => (
              <a key={label} href={href} style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', textDecoration: 'none' }} onMouseEnter={lnk} onMouseLeave={lnkOut}>{label}</a>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {authed ? (
            <Link to="/dashboard" style={{ fontSize: 13, fontWeight: 600, padding: '6px 14px', borderRadius: 8, background: ACCENT, color: '#fff', textDecoration: 'none', boxShadow: `0 2px 10px ${ACCENT}40` }}>Dashboard</Link>
          ) : (
            <>
              <Link to="/login" style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', padding: '6px 12px', textDecoration: 'none', whiteSpace: 'nowrap' }}>Sign in</Link>
              <Link to="/login?mode=signup" style={{ fontSize: 13, fontWeight: 600, padding: '6px 14px', borderRadius: 8, border: `1px solid ${ACCENT}`, color: '#fff', textDecoration: 'none', whiteSpace: 'nowrap' }}>Sign up</Link>
              <a href={store.url} style={{ fontSize: 13, fontWeight: 600, padding: '6px 14px', borderRadius: 8, background: ACCENT, color: '#fff', textDecoration: 'none', whiteSpace: 'nowrap', boxShadow: `0 2px 10px ${ACCENT}40` }}>Add to {store.browser}</a>
            </>
          )}
        </div>
      </div>
    </nav>
  )
}

// ─── Hero ─────────────────────────────────────────────────────────────────────

function Hero({ authed, store }: { authed: boolean; store: Store }) {
  const gridBg = {
    backgroundImage: 'linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
    backgroundSize: '52px 52px',
  }
  return (
    <section style={{ paddingTop: 140, paddingBottom: 90, position: 'relative', overflow: 'hidden', ...gridBg }}>
      <div style={{ position: 'absolute', top: -60, left: '50%', transform: 'translateX(-50%)', width: 800, height: 500, background: `radial-gradient(ellipse at 50% 0%, ${ACCENT}18 0%, transparent 60%)`, pointerEvents: 'none' }} />
      <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to bottom, transparent 60%, #0a0a0e 100%)', pointerEvents: 'none' }} />

      {MCP_LAUNCHED ? (
        /* Two-column layout on wide screens */
        <div className="lp-hero-outer">
          {/* Left: text */}
          <div className="lp-hero-text">
            <Link to="/mcp" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '5px 13px 5px 5px', borderRadius: 999, border: `1px solid ${ACCENT}35`, background: 'rgba(249,115,22,0.07)', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 26, textDecoration: 'none' }}>
              <NewPill />
              Pomodoso is now agentic: connect your AI agent <span style={{ opacity: 0.5 }}>›</span>
            </Link>
            <h1 className="lp-hero-h1" style={{ fontWeight: 800, letterSpacing: '-0.035em', lineHeight: 1.07, margin: '0 0 18px', color: '#fff' }}>
              Your focus, tasks and habits.<br />
              <span style={{ color: ACCENT }}>Now agentic.</span>
            </h1>
            <p className="lp-hero-p" style={{ fontSize: 16, color: 'rgba(255,255,255,0.45)', lineHeight: 1.7, maxWidth: 540 }}>
              A Pomodoro timer, tasks, habits and your own apps, right in Chrome. And now your AI agent can work with your tasks, habits and apps: it plans your day, logs your time, keeps your habits and writes your weekly report, while you stay in the flow.
            </p>
            <div className="lp-hero-btns" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <a href={store.url} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '11px 22px', borderRadius: 10, background: ACCENT, color: '#fff', fontWeight: 700, fontSize: 14, textDecoration: 'none', boxShadow: `0 0 0 1px ${ACCENT}90, 0 6px 20px ${ACCENT}35` }}>
                {store.browser === 'Edge' ? (
                  <i className="ti ti-brand-edge" style={{ fontSize: 16, flexShrink: 0 }} aria-hidden="true" />
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
                    <circle cx="12" cy="12" r="4" fill="currentColor" opacity="0.9" />
                    <path d="M12 8h8.5M12 8a4 4 0 0 0-4 4m4-4H3.5M8 12a4 4 0 0 0 4 4m-4-4H3.5a8.5 8.5 0 0 0 4.74 7.53M16 12a4 4 0 0 1-4 4m4-4h4.5a8.5 8.5 0 0 1-4.74 7.53M12 16l-3.26 5.53" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                )}
                Add to {store.browser} - It's free
              </a>
              {authed ? (
                <Link to="/dashboard" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '11px 20px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.8)', fontSize: 14, textDecoration: 'none', fontWeight: 500 }}>
                  Open Dashboard
                </Link>
              ) : (
                <Link to="/mcp" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '11px 20px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.8)', fontSize: 14, textDecoration: 'none', fontWeight: 500 }}>
                  Connect your AI agent <span style={{ opacity: 0.5 }}>›</span>
                </Link>
              )}
            </div>
            {/* Browser strip */}
            <div className="lp-hero-browsers" style={{ marginTop: 22, display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
              {[
                { name: 'Chrome', icon: 'ti-brand-chrome', url: CHROME_URL },
                { name: 'Edge', icon: 'ti-brand-edge', url: EDGE_URL },
                { name: 'Firefox', icon: 'ti-brand-firefox', url: null },
                { name: 'Safari', icon: 'ti-brand-safari', url: null },
              ].map(b => {
                const style: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: b.url ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.2)', textDecoration: 'none' }
                const content = (
                  <>
                    <i className={`ti ${b.icon}`} style={{ fontSize: 16 }} aria-hidden="true" />
                    {b.name}{!b.url && <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.25)' }}> soon</span>}
                  </>
                )
                return b.url
                  ? <a key={b.name} href={b.url} style={style}>{content}</a>
                  : <div key={b.name} style={style}>{content}</div>
              })}
            </div>
            <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.2)', marginTop: 10 }}>100% local by default · No account required · Open source</p>
          </div>

          {/* Right: agent console */}
          <div className="lp-hero-console">
            <AgentConsole />
          </div>
        </div>
      ) : (
        /* Single-column layout (non-MCP) */
        <div style={{ maxWidth: 720, margin: '0 auto', padding: '0 20px', position: 'relative', textAlign: 'center' }}>
          <h1 style={{ fontSize: 'clamp(2.5rem,6vw,4rem)', fontWeight: 800, letterSpacing: '-0.035em', lineHeight: 1.07, margin: '0 0 18px', color: '#fff' }}>
            Track your work,<br />
            <span style={{ color: ACCENT }}>not your energy.</span>
          </h1>
          <p style={{ fontSize: 16, color: 'rgba(255,255,255,0.45)', lineHeight: 1.7, maxWidth: 480, margin: '0 auto 34px' }}>
            Auto-detects your tickets as you browse, runs your pomodoro timer, tracks habits, and assembles your daily report without breaking your flow.
          </p>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <a href={store.url} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '11px 22px', borderRadius: 10, background: ACCENT, color: '#fff', fontWeight: 700, fontSize: 14, textDecoration: 'none', boxShadow: `0 0 0 1px ${ACCENT}90, 0 6px 20px ${ACCENT}35` }}>
              {store.browser === 'Edge' ? (
                <i className="ti ti-brand-edge" style={{ fontSize: 16, flexShrink: 0 }} aria-hidden="true" />
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
                  <circle cx="12" cy="12" r="4" fill="currentColor" opacity="0.9" />
                  <path d="M12 8h8.5M12 8a4 4 0 0 0-4 4m4-4H3.5M8 12a4 4 0 0 0 4 4m-4-4H3.5a8.5 8.5 0 0 0 4.74 7.53M16 12a4 4 0 0 1-4 4m4-4h4.5a8.5 8.5 0 0 1-4.74 7.53M12 16l-3.26 5.53" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              )}
              Add to {store.browser} - It's free
            </a>
            {authed ? (
              <Link to="/dashboard" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '11px 20px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.8)', fontSize: 14, textDecoration: 'none', fontWeight: 500 }}>
                Open Dashboard
              </Link>
            ) : (
              <a href="#pricing" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '11px 20px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.8)', fontSize: 14, textDecoration: 'none', fontWeight: 500 }}>
                See cloud plans <span style={{ opacity: 0.5 }}>›</span>
              </a>
            )}
          </div>
          {/* Browser strip */}
          <div style={{ marginTop: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
            {[
              { name: 'Chrome', icon: 'ti-brand-chrome', url: CHROME_URL },
              { name: 'Edge', icon: 'ti-brand-edge', url: EDGE_URL },
              { name: 'Firefox', icon: 'ti-brand-firefox', url: null },
              { name: 'Safari', icon: 'ti-brand-safari', url: null },
            ].map(b => {
              const style: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: b.url ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.2)', textDecoration: 'none' }
              const content = (
                <>
                  <i className={`ti ${b.icon}`} style={{ fontSize: 16 }} aria-hidden="true" />
                  {b.name}{!b.url && <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.25)' }}> soon</span>}
                </>
              )
              return b.url
                ? <a key={b.name} href={b.url} style={style}>{content}</a>
                : <div key={b.name} style={style}>{content}</div>
            })}
          </div>
          <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.2)', marginTop: 10 }}>100% local by default · No account required · Open source</p>
        </div>
      )}
    </section>
  )
}

/** The NEW pill: what's just arrived (agents, on the hero and in pricing). */
function NewPill() {
  return (
    <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', padding: '2px 7px', borderRadius: 999, background: ACCENT, color: '#1a1a17', flexShrink: 0 }}>NEW</span>
  )
}

/**
 * What working with an agent looks like: one request and what Pomodoso
 * hands back. Illustrative, but every line is something the MCP tools do.
 */
function AgentConsole() {
  const line = (color: string, text: React.ReactNode) => <div style={{ color, whiteSpace: 'pre-wrap' }}>{text}</div>
  return (
    <div aria-label="An AI agent planning the day with Pomodoso" style={{ width: '100%', textAlign: 'left', borderRadius: 14, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(8,8,12,0.85)', boxShadow: `0 24px 60px rgba(0,0,0,0.45), 0 0 0 1px ${ACCENT}12`, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
        {['#ff5f57', '#febc2e', '#28c840'].map(c => <span key={c} style={{ width: 9, height: 9, borderRadius: '50%', background: c, opacity: 0.8 }} />)}
        <span style={{ marginLeft: 8, fontSize: 11, color: 'rgba(255,255,255,0.6)', fontFamily: 'ui-monospace, monospace' }}>your AI agent · pomodoso MCP</span>
      </div>
      <div style={{ padding: '16px 18px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, lineHeight: 1.75 }}>
        {line('#fff', <><span style={{ color: ACCENT }}>›</span> Plan my day from Pomodoso. Don’t move anything yet.</>)}
        {line('rgba(255,255,255,0.6)', '  ⏺ pomodoso · get_today')}
        {line('rgba(255,255,255,0.75)', '    3 priorities · 2 meetings · 4 habits due')}
        {line('rgba(255,255,255,0.85)', '  Start with API-42 before your 11:00 standup, then the review.')}
        {line('#fff', <><span style={{ color: ACCENT }}>›</span> Log my last 25 minutes on API-42.</>)}
        {line('rgba(255,255,255,0.6)', '  ⏺ pomodoso · log_time')}
        {line('#4ade80', '    ✓ 25 min logged on API-42')}
      </div>
    </div>
  )
}

// ─── Main Features (6 impactful) ──────────────────────────────────────────────

// ─── Feature Carousel ────────────────────────────────────────────────────────

const SLIDES = [
  {
    src: '/screenshots/screenshot_1_timer_1280x800.png',
    tab: 'Timer',
    label: 'Stay in the flow',
  },
  {
    src: '/screenshots/screenshot_2_tasks_1280x800.png',
    tab: 'Tasks',
    label: 'Prioritize what matters',
  },
  {
    src: '/screenshots/screenshot_3_detection_1280x800.png',
    tab: 'Detection',
    label: 'Detect tasks automatically',
  },
  {
    src: '/screenshots/screenshot_4_calendar_1280x800.png',
    tab: 'Calendar',
    label: 'Your calendar, always visible',
  },
  {
    src: '/screenshots/screenshot_5_habits_1280x800.png',
    tab: 'Habits',
    label: 'Build habits that stick',
  },
]

function FeatureCarousel() {
  const [active, setActive] = useState(0)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const startTimer = () => {
    timerRef.current = setInterval(() => {
      setActive(i => (i + 1) % SLIDES.length)
    }, 4000)
  }

  useEffect(() => {
    startTimer()
    return () => { if (timerRef.current) clearInterval(timerRef.current) }
  }, [])

  const goTo = (i: number) => {
    if (timerRef.current) clearInterval(timerRef.current)
    setActive(i)
    startTimer()
  }

  return (
    <section id="features" style={{ padding: '80px 0 60px' }}>
      <div style={{ textAlign: 'center', marginBottom: 40, padding: '0 20px' }}>
        <p style={{ fontSize: 11, color: ACCENT, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', marginBottom: 10 }}>Features</p>
        <h2 style={{ fontSize: 'clamp(1.7rem,3.5vw,2.5rem)', fontWeight: 800, letterSpacing: '-0.025em', margin: '0 0 10px', color: '#fff' }}>
          Everything you need,{' '}
          <span style={{ color: ACCENT }}>nothing you don't</span>
        </h2>
        <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.38)', maxWidth: 420, margin: '0 auto' }}>Built for developers who already have enough tools open.</p>
      </div>

      {/* Tab nav */}
      <div style={{ display: 'flex', justifyContent: 'center', gap: 4, marginBottom: 28, padding: '0 20px', flexWrap: 'wrap' }}>
        {SLIDES.map((s, i) => (
          <button key={s.tab} onClick={() => goTo(i)} style={{
            padding: '6px 16px', borderRadius: 999, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, transition: 'all 0.2s',
            background: active === i ? ACCENT : 'rgba(255,255,255,0.06)',
            color: active === i ? '#fff' : 'rgba(255,255,255,0.45)',
            boxShadow: active === i ? `0 2px 10px ${ACCENT}50` : 'none',
          }}>
            {s.tab}
          </button>
        ))}
      </div>

      {/* Screenshot */}
      <div style={{ maxWidth: 960, margin: '0 auto', padding: '0 20px', position: 'relative' }}>
        <div style={{ borderRadius: 16, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.07)', boxShadow: '0 24px 60px rgba(0,0,0,0.5)', position: 'relative' }}>
          {SLIDES.map((s, i) => (
            <img key={s.src} src={s.src} alt={s.label} style={{
              width: '100%', display: 'block',
              position: i === 0 ? 'relative' : 'absolute',
              top: i === 0 ? undefined : 0, left: i === 0 ? undefined : 0,
              opacity: active === i ? 1 : 0,
              transition: 'opacity 0.4s ease',
              pointerEvents: active === i ? 'auto' : 'none',
            }} />
          ))}
        </div>

        {/* Progress dots */}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 6, marginTop: 16 }}>
          {SLIDES.map((_, i) => (
            <button key={i} onClick={() => goTo(i)} style={{
              width: active === i ? 20 : 6, height: 6, borderRadius: 999, border: 'none', cursor: 'pointer',
              background: active === i ? ACCENT : 'rgba(255,255,255,0.2)',
              transition: 'all 0.3s', padding: 0,
            }} />
          ))}
        </div>
      </div>
    </section>
  )
}

// ─── Apps ─────────────────────────────────────────────────────────────────────

const APP_EXAMPLES = ['Water', 'Reading list', 'Year in pixels', 'Quit smoking', 'Workouts', 'Sleep', 'Gratitude journal', 'Movies to watch']

const APP_STEPS = [
  { n: '01', title: 'Create it', desc: 'Describe what you want to track to your AI assistant, or pick one from the directory.' },
  { n: '02', title: 'Make it yours', desc: 'Ask for a new field, a chart or a goal and paste the new version. Your entries carry over.' },
  { n: '03', title: 'Share it', desc: 'Publish it to the directory so anyone can install and remix it, or keep it private.' },
]

const APP_HOOKS = [
  { icon: 'ti-layout-dashboard', title: 'On your Today tab', desc: 'A counter, a quick pick or a number, one tap away from your timer.' },
  { icon: 'ti-coffee', title: 'Asks during breaks', desc: '“Did you stretch?” One question per break, answered in a tap.' },
  { icon: 'ti-file-text', title: 'In your reports', desc: 'Your daily and weekly reports include the numbers you care about.' },
  { icon: 'ti-world', title: 'Share or keep private', desc: 'Publish to the directory for everyone, or keep your apps just for you.', pro: true },
]

function Apps() {
  const week = [5, 8, 6, 8, 7, 4, 6]
  return (
    <section id="apps" style={{ padding: '80px 20px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
      <div style={{ maxWidth: 980, margin: '0 auto' }}>
        <div style={{ textAlign: 'center', marginBottom: 44 }}>
          <p style={{ fontSize: 11, color: ACCENT, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', marginBottom: 10 }}>Apps</p>
          <h2 style={{ fontSize: 'clamp(1.7rem,3.5vw,2.5rem)', fontWeight: 800, letterSpacing: '-0.025em', margin: '0 0 10px', color: '#fff' }}>
            Track anything.{' '}
            <span style={{ color: ACCENT }}>Just describe it.</span>
          </h2>
          <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.45)', maxWidth: 560, margin: '0 auto', lineHeight: 1.7 }}>
            Ask ChatGPT, Claude or any AI assistant for the tracker you want. Paste what it writes into Pomodoso and it becomes an app, right next to your timer. Change it whenever you like, and share it with everyone.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 10, marginBottom: 12 }}>
          {APP_STEPS.map(s => (
            <div key={s.n} style={{ ...card, padding: '18px 20px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: ACCENT, fontFamily: 'monospace', marginBottom: 8, letterSpacing: '0.08em' }}>{s.n}</div>
              <div style={{ fontSize: 14, fontWeight: 650, color: '#fff', marginBottom: 5 }}>{s.title}</div>
              <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.42)', lineHeight: 1.6 }}>{s.desc}</div>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: 12, alignItems: 'stretch' }}>
          {/* The ask */}
          <div style={{ ...card, padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'rgba(255,255,255,0.35)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>You ask</div>
            <div style={{ alignSelf: 'flex-end', maxWidth: '88%', padding: '10px 14px', borderRadius: '14px 14px 4px 14px', background: `${ACCENT}22`, border: `1px solid ${ACCENT}40`, fontSize: 13.5, color: '#fff', lineHeight: 1.55 }}>
              Make me a Pomodoso app to count my glasses of water. Goal: 8 a day.
            </div>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'rgba(255,255,255,0.35)', letterSpacing: '0.08em', textTransform: 'uppercase', marginTop: 4 }}>It writes</div>
            <pre style={{ margin: 0, padding: '12px 14px', borderRadius: 10, background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.06)', fontSize: 'clamp(10.5px, 2.8vw, 12px)', lineHeight: 1.6, color: 'rgba(255,255,255,0.7)', overflowX: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
{`id: water
name: Water
collections:
  - key: glass
    kind: event
computed:
  today: { count: glass, range: today }
views:
  - blocks:
    - { type: counter-button, adds: glass }
    - { type: progress, value: $today, max: 8 }`}
            </pre>
            <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)' }}>Pomodoso checks the file and shows you the app before it installs.</div>
          </div>

          {/* The app */}
          <div style={{ ...card, padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'rgba(255,255,255,0.35)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>You get</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ width: 34, height: 34, borderRadius: 9, background: 'rgba(56,189,248,0.15)', color: '#38bdf8', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <i className="ti ti-droplet" style={{ fontSize: 18 }} aria-hidden="true" />
              </span>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#fff' }}>Water</div>
                <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>12-day streak</div>
              </div>
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 8 }}>
                <span style={{ fontSize: 34, fontWeight: 800, color: '#fff', letterSpacing: '-0.03em' }}>6</span>
                <span style={{ fontSize: 14, color: 'rgba(255,255,255,0.4)' }}>of 8 glasses today</span>
              </div>
              <div style={{ height: 8, borderRadius: 999, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                <div style={{ width: '75%', height: '100%', borderRadius: 999, background: '#38bdf8' }} />
              </div>
            </div>
            <div style={{ alignSelf: 'flex-start', padding: '9px 18px', borderRadius: 9, background: '#38bdf8', color: '#0a0a0e', fontSize: 13, fontWeight: 700 }}>+ 1 glass</div>
            <div style={{ marginTop: 'auto' }}>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 6 }}>This week</div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 54 }}>
                {week.map((n, i) => (
                  <div key={i} style={{ flex: 1, height: `${(n / 8) * 100}%`, borderRadius: 4, background: n >= 8 ? '#38bdf8' : 'rgba(56,189,248,0.35)' }} />
                ))}
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, margin: '22px 0 34px' }}>
          {APP_EXAMPLES.map(e => (
            <span key={e} style={{ fontSize: 12, padding: '5px 12px', borderRadius: 999, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.03)', color: 'rgba(255,255,255,0.55)' }}>{e}</span>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 10 }}>
          {APP_HOOKS.map(h => (
            <div key={h.title} style={{ ...card, padding: '20px 20px' }}>
              <i className={`ti ${h.icon}`} style={{ fontSize: 20, color: ACCENT }} aria-hidden="true" />
              <div style={{ fontSize: 14, fontWeight: 650, color: '#fff', margin: '10px 0 6px', display: 'flex', alignItems: 'center', gap: 6 }}>
                {h.title}
                {h.pro ? <span style={{ fontSize: 9.5, fontWeight: 700, padding: '2px 6px', borderRadius: 999, background: `${ACCENT}20`, border: `1px solid ${ACCENT}35`, color: ACCENT, whiteSpace: 'nowrap' }}>PRO</span> : null}
              </div>
              <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', lineHeight: 1.6 }}>{h.desc}</div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginTop: 28 }}>
          <Link to="/apps" style={{ display: 'inline-flex', alignItems: 'center', padding: '11px 20px', borderRadius: 10, background: ACCENT, color: '#fff', fontWeight: 700, fontSize: 14, textDecoration: 'none', boxShadow: `0 6px 20px ${ACCENT}35` }}>Browse apps</Link>
          <Link to="/apps/build" style={{ display: 'inline-flex', alignItems: 'center', padding: '11px 20px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.8)', fontSize: 14, textDecoration: 'none', fontWeight: 500 }}>Build one with AI</Link>
        </div>
        <p style={{ textAlign: 'center', fontSize: 12, color: 'rgba(255,255,255,0.3)', marginTop: 20, lineHeight: 1.7 }}>
          Free and unlimited with an account. An app is a file, not code: it can't run scripts or send your data anywhere.
          <br />
          Writing one with an AI assistant? Point it to <a href="/llms.txt" style={{ color: 'rgba(255,255,255,0.55)' }}>pomodoso.com/llms.txt</a>.
        </p>
      </div>
    </section>
  )
}

// ─── How It Works ─────────────────────────────────────────────────────────────

function HowItWorks() {
  const steps = [
    { n: '01', title: 'Install the extension', desc: 'Add Pomodoso to Chrome in one click. No account, no setup, no config files.' },
    { n: '02', title: 'Browse your tools', desc: 'Open an issue, PR, or any tracked page and the ticket appears in the popup automatically.' },
    { n: '03', title: 'Start your pomodoro', desc: 'Hit start and work. Pomodoso logs time, tickets, habits, and meetings quietly in the background.' },
  ]
  return (
    <section style={{ borderTop: '1px solid rgba(255,255,255,0.05)', borderBottom: '1px solid rgba(255,255,255,0.05)', background: 'rgba(255,255,255,0.018)', padding: '72px 20px' }}>
      <div style={{ maxWidth: 900, margin: '0 auto' }}>
        <div style={{ textAlign: 'center', marginBottom: 44 }}>
          <h2 style={{ fontSize: 'clamp(1.5rem,3vw,2.1rem)', fontWeight: 800, letterSpacing: '-0.02em', color: '#fff', margin: '0 0 8px' }}>Up and running in 60 seconds</h2>
          <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.38)' }}>No API keys, no accounts, no config needed.</p>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 }}>
          {steps.map(s => (
            <div key={s.n} style={{ ...card, padding: '24px 26px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: ACCENT, fontFamily: 'monospace', marginBottom: 14, letterSpacing: '0.08em' }}>{s.n}</div>
              <div style={{ fontSize: 14, fontWeight: 650, color: '#fff', marginBottom: 7 }}>{s.title}</div>
              <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', lineHeight: 1.65 }}>{s.desc}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function McpSection() {
  return (
    <section id="agents" aria-labelledby="mcp-title" style={{ maxWidth: 1000, margin: '0 auto', padding: '64px 20px' }}>
      <div style={{ textAlign: 'center', marginBottom: 36 }}>
        <p style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, color: ACCENT, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', margin: '0 0 10px' }}>
          <NewPill /> Agentic · Pomodoso MCP
        </p>
        <h2 id="mcp-title" style={{ fontSize: 'clamp(1.7rem, 3.5vw, 2.5rem)', fontWeight: 800, letterSpacing: '-0.025em', color: '#fff', margin: '0 0 12px' }}>
          Ask your agent. Pomodoso does the rest.
        </h2>
        <p style={{ maxWidth: 600, margin: '0 auto', color: 'rgba(255,255,255,0.5)', fontSize: 15, lineHeight: 1.65 }}>
          Connect Claude Code, or another AI client that supports remote MCP servers with OAuth or local ones over stdio, to your Pomodoso account and talk to it in plain language. It plans with your real tasks, logs the time, keeps your habits and apps up to date, and tracks its own work.
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: 12 }}>
        {MCP_EXAMPLES.map(e => (
          <div key={e.title} style={{ ...card, padding: '20px 20px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: ACCENT, letterSpacing: '0.08em', textTransform: 'uppercase' }}>{e.title}</div>
            <div style={{ fontSize: 14, color: '#fff', lineHeight: 1.55, padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.07)' }}>
              “{e.ask}”
            </div>
            <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6, display: 'flex', gap: 8 }}>
              <span style={{ color: '#4ade80', flexShrink: 0 }}>✓</span>{e.does}
            </div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 22, flexWrap: 'wrap', marginTop: 26, fontSize: 13, color: 'rgba(255,255,255,0.45)' }}>
        <span>🔐 You choose what each agent can see or change</span>
        <span>↩︎ Revoke access anytime in Settings → Agents</span>
        <span>⚡ Free includes {MCP_FREE_LIMIT} changes a day (reading is unlimited)</span>
      </div>
      <div style={{ textAlign: 'center', marginTop: 24 }}>
        <Link to="/mcp" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '11px 22px', borderRadius: 10, background: ACCENT, color: '#1a1a17', fontWeight: 700, fontSize: 14, textDecoration: 'none', boxShadow: `0 6px 20px ${ACCENT}35` }}>
          Connect your AI agent →
        </Link>
      </div>
    </section>
  )
}

// ─── Pricing ──────────────────────────────────────────────────────────────────

const FREE_FEATURES = [
  'Full Chrome extension',
  'Pomodoro + Stopwatch timer',
  'Tasks, priorities and recurrent (no limit)',
  'Habit tracking + weekly history',
  'Task auto-detection + select & convert',
  'Google Calendar',
  'Apps: install or build your own trackers',
  'Data import and export',
  'Full history in the extension',
  '1 workspace - Local storage',
  ...(MCP_LAUNCHED ? [MCP_FREE_FEATURE] : []),
]

const PRO_FEATURES = [
  'Everything in Free',
  'Multi-device sync (encrypted in transit)',
  'Web dashboard and analytics',
  'Full history in the extension and web',
  'Unlimited workspaces',
  'Private apps, just for you',
  ...(MCP_LAUNCHED ? [MCP_PRO_FEATURE] : []),
  'No upgrade prompts',
]

function Pricing({ authed, store }: { authed: boolean; store: Store }) {
  const [annual, setAnnual] = useState(true)

  const btnBase: React.CSSProperties = { display: 'block', textAlign: 'center', padding: '11px', borderRadius: 9, fontSize: 13, fontWeight: 700, textDecoration: 'none', cursor: 'pointer', border: 'none', width: '100%' }

  return (
    <section id="pricing" style={{ maxWidth: 880, margin: '0 auto', padding: '80px 20px' }}>
      <div style={{ textAlign: 'center', marginBottom: 44 }}>
        <p style={{ fontSize: 11, color: ACCENT, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', marginBottom: 10 }}>Pricing</p>
        <h2 style={{ fontSize: 'clamp(1.7rem,3.5vw,2.5rem)', fontWeight: 800, letterSpacing: '-0.025em', color: '#fff', margin: '0 0 10px' }}>Simple, honest pricing</h2>
        <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.38)' }}>The extension is free forever. Pay only for cloud features.</p>
        {/* Toggle */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 0, marginTop: 24, padding: '4px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.03)' }}>
          {[{ key: 'monthly', label: 'Monthly' }, { key: 'annual', label: 'Yearly' }].map(({ key, label }) => {
            const active = annual ? key === 'annual' : key === 'monthly'
            return (
              <button key={key} onClick={() => setAnnual(key === 'annual')}
                style={{ padding: '6px 16px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, background: active ? '#fff' : 'transparent', color: active ? '#111' : 'rgba(255,255,255,0.45)', transition: 'all 0.15s' }}>
                {label}
                {key === 'annual' && <span style={{ marginLeft: 5, fontSize: 10, background: `${ACCENT}20`, color: ACCENT, padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>-43%</span>}
              </button>
            )
          })}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: 12, alignItems: 'stretch' }}>
        {/* Free */}
        <div style={{ ...card, padding: '28px 28px 24px', display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.38)', fontWeight: 600, marginBottom: 10 }}>Free</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 3, marginBottom: 4 }}>
            <span style={{ fontSize: 44, fontWeight: 800, color: '#fff', letterSpacing: '-0.04em' }}>$0</span>
          </div>
          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.28)', marginBottom: 24 }}>forever</div>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 24px', display: 'flex', flexDirection: 'column', gap: 9, flex: 1 }}>
            {FREE_FEATURES.map(f => (
              <li key={f} style={{ display: 'flex', alignItems: 'flex-start', gap: 9, fontSize: 13, color: 'rgba(255,255,255,0.6)' }}>
                <span style={{ color: '#4ade80', fontSize: 11, flexShrink: 0, marginTop: 2 }}>✓</span> <span>{f}{f === MCP_FREE_FEATURE && <> <NewPill /></>}</span>
              </li>
            ))}
          </ul>
          <a href={store.url} style={{ ...btnBase, background: 'transparent', border: '1px solid rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.6)' }}>
            Add to {store.browser}
          </a>
        </div>

        {/* Pro */}
        <div style={{ borderRadius: 16, border: `1px solid ${ACCENT}45`, background: `linear-gradient(155deg, ${ACCENT}08 0%, rgba(255,255,255,0.02) 60%)`, boxShadow: `inset 0 1px 0 ${ACCENT}30`, padding: '28px 28px 24px', position: 'relative', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 1, background: `linear-gradient(90deg, transparent 0%, ${ACCENT}70 50%, transparent 100%)` }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <div style={{ fontSize: 12, color: ACCENT, fontWeight: 700 }}>Pro</div>
            <div style={{ fontSize: 10, fontWeight: 700, padding: '3px 8px', borderRadius: 999, background: `${ACCENT}20`, border: `1px solid ${ACCENT}35`, color: ACCENT }}>MOST POPULAR</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 4, marginBottom: 4 }}>
            <span style={{ fontSize: 44, fontWeight: 800, color: '#fff', letterSpacing: '-0.04em' }}>{annual ? '$49' : '$7'}</span>
            <span style={{ fontSize: 14, color: 'rgba(255,255,255,0.4)' }}>{annual ? '/year' : '/month'}</span>
          </div>
          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.28)', marginBottom: 24 }}>
            {annual ? '~$4/month - cancel anytime' : 'or $49/year (save 43%)'}
          </div>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 24px', display: 'flex', flexDirection: 'column', gap: 9, flex: 1 }}>
            {PRO_FEATURES.map(f => (
              <li key={f} style={{ display: 'flex', alignItems: 'flex-start', gap: 9, fontSize: 13, color: 'rgba(255,255,255,0.75)' }}>
                <span style={{ color: ACCENT, fontSize: 11, flexShrink: 0, marginTop: 2 }}>✓</span> <span>{f}{f === MCP_PRO_FEATURE && <> <NewPill /></>}</span>
              </li>
            ))}
          </ul>
          {authed ? (
            <Link to={`/settings/billing?checkout=${annual ? 'annual' : 'monthly'}`} style={{ ...btnBase, background: ACCENT, color: '#fff', boxShadow: `0 4px 16px ${ACCENT}45` }}>
              Get Pro
            </Link>
          ) : (
            <Link to={`/login?mode=signup&next=${encodeURIComponent(`/settings/billing?checkout=${annual ? 'annual' : 'monthly'}`)}`} style={{ ...btnBase, background: ACCENT, color: '#fff', boxShadow: `0 4px 16px ${ACCENT}45` }}>
              Get Pro
            </Link>
          )}
        </div>
      </div>

      {/* Founder Lifetime */}
      <div style={{ marginTop: 12, borderRadius: 14, border: '1px solid rgba(255,200,0,0.18)', background: 'linear-gradient(135deg, rgba(251,191,36,0.05) 0%, rgba(255,255,255,0.015) 100%)', boxShadow: 'inset 0 1px 0 rgba(251,191,36,0.1)', padding: '18px 24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>Founder Lifetime Deal</span>
            <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: 'rgba(251,191,36,0.12)', border: '1px solid rgba(251,191,36,0.25)', color: '#fbbf24' }}>LIMITED TIME</span>
          </div>
          <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', margin: 0 }}>
            Own Pomodoso forever. $99 once, all future Pro features included, no recurring fees.
          </p>
        </div>
        {authed ? (
          <Link to="/settings/billing?checkout=lifetime" style={{ flexShrink: 0, padding: '8px 18px', borderRadius: 8, background: 'rgba(251,191,36,0.12)', border: '1px solid rgba(251,191,36,0.3)', color: '#fbbf24', fontSize: 13, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap' }}>Get Lifetime</Link>
        ) : (
          <Link to={`/login?mode=signup&next=${encodeURIComponent('/settings/billing?checkout=lifetime')}`} style={{ flexShrink: 0, padding: '8px 18px', borderRadius: 8, background: 'rgba(251,191,36,0.12)', border: '1px solid rgba(251,191,36,0.3)', color: '#fbbf24', fontSize: 13, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap' }}>Get Lifetime</Link>
        )}
      </div>

      <p style={{ textAlign: 'center', fontSize: 12, color: 'rgba(255,255,255,0.22)', marginTop: 14 }}>
        Refund available if the product does not work as described
      </p>
    </section>
  )
}

// ─── FAQ ──────────────────────────────────────────────────────────────────────

const FAQS = [
  { q: 'Does Pomodoso work without an account?', a: 'Yes. The full extension works completely offline, no account required. Everything is stored locally on your device. An account is only needed for Pro cloud features like multi-device sync and the web dashboard' + (MCP_LAUNCHED ? ', for apps, and to connect an AI agent.' : '.') },
  { q: 'Does Pomodoso read my browser history or ticket content?', a: 'No. Pomodoso only detects tickets on pages you currently have open, by reading the URL and page title. It never reads body content, sends browsing history to any server, or tracks you across sites.' },
  { q: 'What happens to my data if I cancel Pro?', a: 'Your data stays on your device forever. If you cancel Pro, sync and the web dashboard become unavailable but all your local data remains intact. Nothing is deleted.' },
  { q: 'What are Pomodoso apps?', a: 'Small trackers that live inside Pomodoso: a water counter, a reading list, a mood calendar. Install one from the directory, or describe what you want to ChatGPT, Claude or any AI assistant and paste the file it writes. Apps are free and unlimited with an account; keeping your own apps private is part of Pro.' },
  { q: 'Are apps safe to install?', a: 'An app is a single file that describes what to show, not code. Pomodoso checks it before installing and shows you the app first. It cannot run scripts or send your data anywhere, and its data stays with the rest of yours.' },
  { q: 'Is Pomodoso open source?', a: 'Yes. The Chrome extension is MIT licensed and fully auditable on GitHub. The backend sync server is source-available.' },
  { q: 'What is the Founder Lifetime Deal?', a: 'A one-time payment that gives you Pro forever, including all future features. Available for a limited time after launch as a thank-you to early supporters. Once it closes, it is gone.' },
  { q: 'Can I use Pomodoso on multiple devices?', a: (MCP_LAUNCHED ? 'The Free plan is single-device: data stays in local storage unless you connect an AI agent, which keeps a server copy for that one device.' : 'The Free plan is single-device (local storage only).') + ' Pro includes sync across unlimited devices via encrypted-in-transit cloud sync.' },
  ...(MCP_LAUNCHED ? [{ q: 'Which AI agents work with Pomodoso?', a: `Claude Code, and other clients that support MCP (the Model Context Protocol): remotely, if the client supports HTTP servers with OAuth, or on your own machine over stdio with Node.js 22 or later. The /mcp page has the setup for both. You choose what each agent can read or change, and you can revoke it anytime. Free includes ${MCP_FREE_LIMIT} changes a day across all your agents, renewed at your midnight; reports and app calculations count too, while reading your tasks, habits, meetings and apps is unlimited. Pro and Founder Lifetime are unlimited.` }] : []),
  { q: 'Which browsers are supported?', a: 'Chrome and Edge are fully supported today. Firefox and Safari support is planned.' },
]

function FAQ() {
  const [open, setOpen] = useState<number | null>(null)
  return (
    <section id="faq" style={{ maxWidth: 720, margin: '0 auto', padding: '0 20px 80px' }}>
      <h2 style={{ textAlign: 'center', fontSize: 'clamp(1.5rem,3vw,2rem)', fontWeight: 800, letterSpacing: '-0.02em', color: '#fff', marginBottom: 32 }}>Frequently asked questions</h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {FAQS.map((faq, i) => (
          <div key={i} style={{ ...card, overflow: 'hidden' }}>
            <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} aria-controls={`faq-answer-${i}`}
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '15px 20px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', gap: 12 }}>
              <span style={{ fontSize: 14, fontWeight: 550, color: '#fff' }}>{faq.q}</span>
              <span style={{ fontSize: 18, color: 'rgba(255,255,255,0.3)', flexShrink: 0, transition: 'transform 0.2s', transform: open === i ? 'rotate(90deg)' : 'none', display: 'inline-block' }}>›</span>
            </button>
            {open === i && (
              <div id={`faq-answer-${i}`} style={{ padding: '0 20px 15px', fontSize: 13, color: 'rgba(255,255,255,0.48)', lineHeight: 1.7 }}>{faq.a}</div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

// ─── Footer ───────────────────────────────────────────────────────────────────

function PageFooter() {
  const s: React.CSSProperties = { fontSize: 13, color: 'rgba(255,255,255,0.38)', textDecoration: 'none' }
  const h = (e: React.MouseEvent) => ((e.currentTarget as HTMLElement).style.color = 'rgba(255,255,255,0.75)')
  const l = (e: React.MouseEvent) => ((e.currentTarget as HTMLElement).style.color = 'rgba(255,255,255,0.38)')
  return (
    <footer style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: '18px 20px' }}>
      <div style={{ maxWidth: 1100, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <Link to="/" style={{ display: 'flex', alignItems: 'center', gap: 7, textDecoration: 'none' }}>
          <Logo size={18} />
          <span style={{ fontSize: 13, fontWeight: 600, color: 'rgba(255,255,255,0.45)' }}>Pomodoso</span>
        </Link>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
          <Link to="/terms" style={s} onMouseEnter={h} onMouseLeave={l}>Terms of Service</Link>
          <Link to="/privacy" style={s} onMouseEnter={h} onMouseLeave={l}>Privacy Policy</Link>
          <Link to="/refund" style={s} onMouseEnter={h} onMouseLeave={l}>Refund Policy</Link>
          <Link to="/gdpr" style={s} onMouseEnter={h} onMouseLeave={l}>GDPR</Link>
          <a href="https://github.com/Pomodoso/pomodoso" target="_blank" rel="noopener noreferrer" style={s} onMouseEnter={h} onMouseLeave={l}>GitHub</a>
          <a href={`mailto:${CONTACT}`} style={s} onMouseEnter={h} onMouseLeave={l}>Contact</a>
        </div>
      </div>
    </footer>
  )
}
