import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Seo, SITE } from '../seo.tsx'
import { AppStoreBadge, Phone, PhoneFan } from '../components/IosShowcase.tsx'
import { APP_STORE_URL, IOS_SHOTS } from '../lib/ios.ts'

// ─── Design tokens (matches Landing.tsx) ─────────────────────────────────────

const ACCENT = '#f97316'
const CONTACT = 'hello@pomodoso.com'
const card: React.CSSProperties = {
  background: 'linear-gradient(150deg, rgba(255,255,255,0.055) 0%, rgba(255,255,255,0.02) 100%)',
  border: '1px solid rgba(255,255,255,0.07)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.09)',
  borderRadius: 14,
}

const TITLE = 'Pomodoso for iPhone — Pomodoro timer, tasks and habit tracker'
const DESCRIPTION = 'A Pomodoro timer that logs real time on your tasks, with today’s priorities, daily habits with streaks, your meetings and a Live Activity on the Lock Screen. Free on the App Store, works offline, no account needed.'

const FEATURES = [
  { icon: 'ti-clock-play', title: 'A timer that logs your time', desc: 'Pomodoro or stopwatch, started on a task. The time is logged on it, so you know where your day went without writing it down.' },
  { icon: 'ti-device-mobile-message', title: 'On your Lock Screen', desc: 'A Live Activity shows the running session on the Lock Screen and in the Dynamic Island, counting down where you can see it.' },
  { icon: 'ti-list-check', title: 'Today’s priorities', desc: 'Pick what matters today and keep it apart from everything else you could be doing. Start a session from any task in one tap.' },
  { icon: 'ti-flame', title: 'Habits with streaks', desc: 'Daily habits with streaks computed from your real history, so a missed day counts and a kept one does too.' },
  { icon: 'ti-calendar-event', title: 'Your meetings, next to your work', desc: 'Connect Google Calendar and today’s meetings sit beside your tasks, so meeting time is part of your day too.' },
  { icon: 'ti-wifi-off', title: 'Yours, and offline', desc: 'Everything lives on your iPhone and works without a connection. No account needed: open the app and start.' },
]

const FAQS = [
  { q: 'Is Pomodoso for iPhone free?', a: 'Yes. The timer, tasks and habits are free, with no ads. Pomodoso Pro adds sync across your devices, unlimited workspaces and your full history: $7 a month or $49 a year, or a one-time Founder Lifetime purchase.' },
  { q: 'Do I need an account?', a: 'No. Everything lives on your iPhone and works offline: open the app and start. An account (email, Sign in with Apple or Google) is only needed for Pro features like sync, for installing apps and for connecting an AI agent.' },
  { q: 'Does it sync with the Chrome extension and the web dashboard?', a: 'With Pro, yes: your tasks, habits and time follow you between your iPhone, the Pomodoso extension for Chrome and Edge, and the web dashboard.' },
  { q: 'Which devices does it run on?', a: 'iPhone and iPad with iOS 16.4 or later. The Live Activity needs an iPhone with iOS 16.4 or later; the Dynamic Island, an iPhone that has one.' },
  { q: 'Is there an Android app?', a: 'Not yet. On a computer, the Pomodoso extension runs in Chrome and Edge.' },
]

const JSON_LD = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'MobileApplication',
      name: 'Pomodoso',
      alternateName: 'Pomodoso: Focus timer, tasks and habits',
      description: DESCRIPTION,
      operatingSystem: 'iOS 16.4 or later',
      applicationCategory: 'ProductivityApplication',
      url: `${SITE}/ios`,
      downloadUrl: APP_STORE_URL,
      installUrl: APP_STORE_URL,
      screenshot: IOS_SHOTS.map(s => `${SITE}${s.src}`),
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      publisher: { '@type': 'Organization', name: 'Pomodoso', url: SITE },
    },
    {
      '@type': 'FAQPage',
      mainEntity: FAQS.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
    },
  ],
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

export default function Ios() {
  return (
    <div style={{ background: 'linear-gradient(175deg, #111118 0%, #0a0a0e 60%, #08080b 100%)', color: '#f1f1f2', fontFamily: 'system-ui,-apple-system,sans-serif', minHeight: '100vh' }}>
      <Seo title={TITLE} description={DESCRIPTION} path="/ios" image={`${SITE}/og-ios.png`} imageAlt="Pomodoso for iPhone: three screens of the app, with the timer, a focus session and habits" appBanner jsonLd={JSON_LD} />
      <Nav />
      <Hero />
      <Screens />
      <Features />
      <Pro />
      <Faq />
      <Footer />
    </div>
  )
}

function Nav() {
  return (
    <nav style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 50, borderBottom: '1px solid rgba(255,255,255,0.06)', backdropFilter: 'blur(14px)', background: 'rgba(11,11,16,0.85)' }}>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '0 20px', height: 52, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Link to="/" style={{ display: 'flex', alignItems: 'center', gap: 8, textDecoration: 'none' }}>
          <Logo size={22} />
          <span style={{ fontWeight: 700, fontSize: 15, letterSpacing: '-0.02em', color: '#fff' }}>Pomodoso</span>
        </Link>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
          <Link to="/" style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)', textDecoration: 'none' }}>Chrome extension</Link>
          <a href={APP_STORE_URL} style={{ fontSize: 13, fontWeight: 600, padding: '6px 14px', borderRadius: 8, background: ACCENT, color: '#fff', textDecoration: 'none', whiteSpace: 'nowrap', boxShadow: `0 2px 10px ${ACCENT}40` }}>Get the app</a>
        </div>
      </div>
    </nav>
  )
}

function Hero() {
  return (
    <section style={{ padding: '120px 20px 60px', position: 'relative', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', top: -60, left: '50%', transform: 'translateX(-50%)', width: 800, height: 500, background: `radial-gradient(ellipse at 50% 0%, ${ACCENT}18 0%, transparent 60%)`, pointerEvents: 'none' }} />
      <div className="ios-grid" style={{ position: 'relative' }}>
        <div className="ios-grid-text">
          <p style={{ fontSize: 11, color: ACCENT, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', margin: '0 0 12px' }}>
            <i className="ti ti-brand-apple" aria-hidden="true" /> Pomodoso for iPhone
          </p>
          <h1 style={{ fontSize: 'clamp(2.2rem,5vw,3.4rem)', fontWeight: 800, letterSpacing: '-0.035em', lineHeight: 1.08, margin: '0 0 18px', color: '#fff' }}>
            Focus timer, tasks and habits,{' '}<span style={{ color: ACCENT }}>in your pocket.</span>
          </h1>
          <p style={{ fontSize: 16, color: 'rgba(255,255,255,0.5)', lineHeight: 1.7, margin: '0 0 28px' }}>
            Start a Pomodoro on a task and Pomodoso logs the time for you. Your priorities, your habits and today’s meetings sit in one place, and the running session waits on your Lock Screen.
          </p>
          <div className="ios-grid-ctas" style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <AppStoreBadge height={50} />
            <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)' }}>Free · Works offline · No account needed</span>
          </div>
        </div>
        <div className="ios-grid-art">
          <PhoneFan eager />
        </div>
      </div>
    </section>
  )
}

function Screens() {
  return (
    <section aria-labelledby="ios-screens" style={{ padding: '40px 0 70px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
      <h2 id="ios-screens" style={{ textAlign: 'center', fontSize: 'clamp(1.5rem,3vw,2.1rem)', fontWeight: 800, letterSpacing: '-0.02em', color: '#fff', margin: '30px 20px 26px' }}>
        A look inside
      </h2>
      <div className="ios-strip">
        {IOS_SHOTS.map(s => (
          <figure key={s.src}>
            <Phone src={s.src} alt={s.alt} width={220} />
            <figcaption style={{ textAlign: 'center', fontSize: 13, color: 'rgba(255,255,255,0.5)', marginTop: 12 }}>{s.label}</figcaption>
          </figure>
        ))}
      </div>
    </section>
  )
}

function Features() {
  return (
    <section aria-labelledby="ios-features" style={{ maxWidth: 1000, margin: '0 auto', padding: '20px 20px 70px' }}>
      <h2 id="ios-features" style={{ textAlign: 'center', fontSize: 'clamp(1.5rem,3vw,2.1rem)', fontWeight: 800, letterSpacing: '-0.02em', color: '#fff', margin: '0 0 30px' }}>
        Everything for a focused day
      </h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,280px),1fr))', gap: 12 }}>
        {FEATURES.map(f => (
          <div key={f.title} style={{ ...card, padding: '22px 22px' }}>
            <i className={`ti ${f.icon}`} style={{ fontSize: 22, color: ACCENT }} aria-hidden="true" />
            <h3 style={{ fontSize: 15, fontWeight: 650, color: '#fff', margin: '10px 0 6px' }}>{f.title}</h3>
            <p style={{ fontSize: 13.5, color: 'rgba(255,255,255,0.45)', lineHeight: 1.65, margin: 0 }}>{f.desc}</p>
          </div>
        ))}
      </div>
    </section>
  )
}

function Pro() {
  return (
    <section style={{ maxWidth: 880, margin: '0 auto', padding: '0 20px 70px' }}>
      <div style={{ borderRadius: 16, border: `1px solid ${ACCENT}45`, background: `linear-gradient(155deg, ${ACCENT}0d 0%, rgba(255,255,255,0.02) 60%)`, padding: '30px 30px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 20 }}>
        <div style={{ flex: '1 1 380px' }}>
          <h2 style={{ fontSize: 'clamp(1.3rem,2.6vw,1.7rem)', fontWeight: 800, color: '#fff', margin: '0 0 8px' }}>One Pomodoso, on every device</h2>
          <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.5)', lineHeight: 1.7, margin: 0 }}>
            With Pro, your phone, the <Link to="/" style={{ color: 'rgba(255,255,255,0.8)' }}>Chrome extension</Link> and the web dashboard share the same tasks, habits and time. Plus unlimited workspaces and your full history. $7 a month or $49 a year; Founder Lifetime is a one-time purchase.
          </p>
        </div>
        <Link to="/pricing" style={{ flexShrink: 0, padding: '11px 20px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.85)', fontSize: 14, textDecoration: 'none', fontWeight: 500 }}>See pricing ›</Link>
      </div>
    </section>
  )
}

function Faq() {
  const [open, setOpen] = useState<number | null>(0)
  return (
    <section aria-labelledby="ios-faq" style={{ maxWidth: 720, margin: '0 auto', padding: '0 20px 80px' }}>
      <h2 id="ios-faq" style={{ textAlign: 'center', fontSize: 'clamp(1.5rem,3vw,2rem)', fontWeight: 800, letterSpacing: '-0.02em', color: '#fff', marginBottom: 28 }}>Questions</h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {FAQS.map((f, i) => (
          <div key={f.q} style={{ ...card, overflow: 'hidden' }}>
            <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} aria-controls={`ios-faq-${i}`}
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '15px 20px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', gap: 12 }}>
              <span style={{ fontSize: 14, fontWeight: 550, color: '#fff' }}>{f.q}</span>
              <span style={{ fontSize: 18, color: 'rgba(255,255,255,0.3)', flexShrink: 0, transition: 'transform 0.2s', transform: open === i ? 'rotate(90deg)' : 'none' }}>›</span>
            </button>
            {/* Always in the HTML for crawlers; collapsed ones are just hidden. */}
            <div id={`ios-faq-${i}`} hidden={open !== i} style={{ padding: '0 20px 15px', fontSize: 13.5, color: 'rgba(255,255,255,0.5)', lineHeight: 1.7 }}>{f.a}</div>
          </div>
        ))}
      </div>
      <div style={{ textAlign: 'center', marginTop: 40 }}>
        <AppStoreBadge height={50} />
      </div>
    </section>
  )
}

function Footer() {
  const s: React.CSSProperties = { fontSize: 13, color: 'rgba(255,255,255,0.38)', textDecoration: 'none' }
  return (
    <footer style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: '18px 20px' }}>
      <div style={{ maxWidth: 1100, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <Link to="/" style={{ display: 'flex', alignItems: 'center', gap: 7, textDecoration: 'none' }}>
          <Logo size={18} />
          <span style={{ fontSize: 13, fontWeight: 600, color: 'rgba(255,255,255,0.45)' }}>Pomodoso</span>
        </Link>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
          <Link to="/support" style={s}>Support</Link>
          <Link to="/terms" style={s}>Terms of Service</Link>
          <Link to="/privacy" style={s}>Privacy Policy</Link>
          <a href={`mailto:${CONTACT}`} style={s}>Contact</a>
        </div>
      </div>
    </footer>
  )
}
