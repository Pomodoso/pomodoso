import { ViteReactSSG } from 'vite-react-ssg'
import type { RouteRecord } from 'vite-react-ssg'
import * as Sentry from '@sentry/react'
import Root from './Root'
import { ProtectedRoute } from './components/ProtectedRoute.tsx'
import Landing from './pages/Landing.tsx'
import Login from './pages/Login.tsx'
import ResetPassword from './pages/ResetPassword.tsx'
import AppCallback from './pages/AppCallback.tsx'
import Dashboard from './pages/dashboard/Dashboard.tsx'
import Billing from './pages/settings/Billing.tsx'
import Agents from './pages/settings/Agents.tsx'
import Pricing from './pages/Pricing.tsx'
import Support from './pages/Support.tsx'
import Goodbye from './pages/Goodbye.tsx'
import Privacy from './pages/legal/Privacy'
import Terms from './pages/legal/Terms.tsx'
import Refund from './pages/legal/Refund.tsx'
import Gdpr from './pages/legal/Gdpr.tsx'
import Directory from './pages/apps/Directory.tsx'
import { capturePublishDraft } from './lib/publishDraft.ts'
import './index.css'

declare global {
  interface Window {
    dataLayer: unknown[]
    gtag: (...args: unknown[]) => void
  }
}

export const routes: RouteRecord[] = [
  // Outside Root on purpose: AuthProvider would consume the session in the
  // URL hash, which belongs to the mobile app (see AppCallback.tsx).
  { path: '/app-callback', element: <AppCallback /> },
  // Also outside Root: the uninstall survey is anonymous, so it must not
  // restore a saved session or identify anyone to analytics.
  { path: '/goodbye', element: <Goodbye /> },
  {
    path: '/',
    element: <Root />,
    children: [
      { index: true, element: <Landing /> },
      { path: 'login', element: <Login /> },
      { path: 'reset-password', element: <ResetPassword /> },
      { path: 'privacy', element: <Privacy /> },
      { path: 'terms', element: <Terms /> },
      { path: 'refund', element: <Refund /> },
      { path: 'gdpr', element: <Gdpr /> },
      { path: 'pricing', element: <Pricing /> },
      { path: 'ios', lazy: () => import('./pages/Ios.tsx').then((m) => ({ Component: m.default })) },
      { path: 'mcp', lazy: () => import('./pages/Mcp.tsx').then((m) => ({ Component: m.default })) },
      { path: 'support', element: <Support /> },
      { path: 'agents/connect', lazy: () => import('./pages/agents/Connect.tsx').then((m) => ({ Component: m.default })) },
      { path: 'oauth/consent', lazy: () => import('./pages/agents/OAuthConsent.tsx').then((m) => ({ Component: m.default })) },
      // The public app directory. The app page and the build guide bring the
      // plugin validator and components (zod, yaml), so they load on their own;
      // so do the docs, which render every block live.
      { path: 'apps', element: <Directory /> },
      { path: 'apps/docs', lazy: () => import('./pages/apps/DocsPage.tsx').then((m) => ({ Component: m.default })) },
      { path: 'apps/validate', lazy: () => import('./pages/apps/ValidatePage.tsx').then((m) => ({ Component: m.default })) },
      { path: 'apps/build', lazy: () => import('./pages/apps/BuildPage.tsx').then((m) => ({ Component: m.default })) },
      { path: 'apps/:slug', lazy: () => import('./pages/apps/AppPage.tsx').then((m) => ({ Component: m.default })) },
      {
        path: 'dashboard',
        element: (
          <ProtectedRoute>
            <Dashboard />
          </ProtectedRoute>
        ),
      },
      {
        path: 'dashboard/tasks',
        element: (
          <ProtectedRoute>
            <Dashboard page="tasks" />
          </ProtectedRoute>
        ),
      },
      {
        path: 'dashboard/projects',
        element: (
          <ProtectedRoute>
            <Dashboard page="projects" />
          </ProtectedRoute>
        ),
      },
      {
        path: 'dashboard/habits',
        element: (
          <ProtectedRoute>
            <Dashboard page="habits" />
          </ProtectedRoute>
        ),
      },
      {
        path: 'dashboard/history',
        element: (
          <ProtectedRoute>
            <Dashboard page="history" />
          </ProtectedRoute>
        ),
      },
      {
        path: 'dashboard/workspaces',
        element: (
          <ProtectedRoute>
            <Dashboard page="workspaces" />
          </ProtectedRoute>
        ),
      },
      {
        path: 'dashboard/apps',
        element: (
          <ProtectedRoute>
            <Dashboard page="apps" />
          </ProtectedRoute>
        ),
      },
      {
        path: 'settings/agents',
        element: <ProtectedRoute><Agents /></ProtectedRoute>,
      },
      {
        path: 'settings/billing',
        element: (
          <ProtectedRoute>
            <Billing />
          </ProtectedRoute>
        ),
      },
    ],
  },
]

export const createRoot = ViteReactSSG({ routes }, ({ isClient, router }) => {
  // Browser-only side effects (skipped during static build render).
  if (!isClient) return
  // An app file sent to the publish form travels in the URL fragment: out of
  // the URL before Sentry or analytics below can record the address. The
  // router read the URL before this runs, so its location drops it too.
  if (capturePublishDraft()) {
    void router?.navigate({ pathname: window.location.pathname, search: window.location.search }, { replace: true })
  }
  // The mobile auth bridge carries session tokens in its URL until it strips
  // them; nothing that records page URLs should load there.
  if (window.location.pathname === '/app-callback') return
  // The uninstall survey promises anonymity: no analytics or error reporting
  // there either.
  if (window.location.pathname === '/goodbye') return
  // Keep authorization request locators out of analytics, including the
  // sign-in roundtrip that preserves the pending request in `next`.
  const pathname = window.location.pathname.replace(/\/$/, '')
  const next = new URLSearchParams(window.location.search).get('next')?.split('?')[0]
  const connectPaths = ['/agents/connect', '/oauth/consent']
  if (connectPaths.includes(pathname) || (pathname === '/login' && next && connectPaths.includes(next))) return

  // Error reporting — only active when VITE_SENTRY_DSN is set.
  if (import.meta.env.VITE_SENTRY_DSN) {
    Sentry.init({
      dsn: import.meta.env.VITE_SENTRY_DSN,
      environment: import.meta.env.MODE,
      // Default 20% trace sampling; override with VITE_SENTRY_TRACES_SAMPLE_RATE.
      tracesSampleRate: Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? 0.2),
      // Default integrations already capture uncaught errors + promise rejections;
      // this also forwards explicit console.error(...) calls to Sentry.
      integrations: [Sentry.captureConsoleIntegration({ levels: ['error'] })],
    })
  }

  // Google Analytics — only loaded when VITE_GA_ID is set (no empty-id requests).
  const GA_ID = import.meta.env.VITE_GA_ID as string | undefined
  if (GA_ID) {
    const s = document.createElement('script')
    s.async = true
    s.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`
    document.head.appendChild(s)
    window.dataLayer = window.dataLayer || []
    // Must push the `arguments` object exactly like Google's snippet — gtag.js only
    // treats Arguments objects as commands, so a plain array is silently ignored
    // and `config` never fires the page_view. Exposed on window so events can be
    // sent from anywhere (and tested from the console).
    function gtag(..._args: unknown[]) {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer.push(arguments)
    }
    window.gtag = gtag
    gtag('js', new Date())
    gtag('config', GA_ID)
  }
})
