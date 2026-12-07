/// <reference types="vite-react-ssg" />
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/** The public pages: prerendered for search engines and listed in the
 * sitemap, from this one list. robots.txt must not block any of them. */
const PUBLIC_PAGES: { path: string; priority: number }[] = [
  { path: '/', priority: 1.0 },
  { path: '/pricing', priority: 0.8 },
  { path: '/apps', priority: 0.7 },
  { path: '/apps/build', priority: 0.5 },
  { path: '/apps/docs', priority: 0.5 },
  { path: '/apps/validate', priority: 0.4 },
  ...['/privacy', '/terms', '/refund', '/gdpr'].map((path) => ({ path, priority: 0.3 })),
]

/** The text a visitor reads on a prerendered page (scripts and tags removed). */
function pageText(html: string): string {
  const root = html.match(/<div id="root"[^>]*>([\s\S]*)<\/div>\s*<\/body>/)?.[1] ?? html
  return root
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Each page's lastmod is the day its text last changed, not the build's: a
 * search engine stops trusting lastmod when every deploy bumps every page.
 * sitemap-dates.json (committed) keeps each page's text hash and date; a page
 * whose text changed gets today. `pnpm --filter web sitemap-dates` writes the
 * new ones, and CI fails until they're committed.
 */
const DATES_FILE = resolve(process.cwd(), 'sitemap-dates.json')

function writeSitemap() {
  const today = new Date().toISOString().slice(0, 10)
  const known: Record<string, { hash: string; date: string }> = existsSync(DATES_FILE) ? JSON.parse(readFileSync(DATES_FILE, 'utf-8')) : {}
  const dates: typeof known = {}
  const stale: string[] = []
  for (const p of PUBLIC_PAGES) {
    const file = resolve(process.cwd(), 'dist', p.path === '/' ? 'index.html' : `${p.path.slice(1)}/index.html`)
    const hash = createHash('sha256').update(pageText(readFileSync(file, 'utf-8'))).digest('hex').slice(0, 16)
    if (known[p.path]?.hash === hash) dates[p.path] = known[p.path]!
    else { dates[p.path] = { hash, date: today }; stale.push(p.path) }
  }
  if (process.env.UPDATE_SITEMAP_DATES) writeFileSync(DATES_FILE, JSON.stringify(dates, null, 2) + '\n')
  else if (stale.length && process.env.GITHUB_ACTIONS) {
    throw new Error(`These pages changed: ${stale.join(', ')}. Run \`pnpm --filter web sitemap-dates\` and commit web/sitemap-dates.json.`)
  }
  const urls = PUBLIC_PAGES.map((p) => `  <url>
    <loc>https://pomodoso.com${p.path}</loc>
    <lastmod>${dates[p.path]!.date}</lastmod>
    <priority>${p.priority.toFixed(1)}</priority>
  </url>`).join('\n')
  writeFileSync(resolve(process.cwd(), 'dist/sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`)
}

/** Neutral SPA fallback shell for every route besides "/" (dashboard, login,
 * settings — none of that needs to be crawlable, see vercel.json's catch-all
 * rewrite). Reusing the root `index.html` is wrong: it's the fully
 * prerendered Landing page, baked with Landing's own markup *and*
 * `window.__staticRouterHydrationData` for the "/" route — hydrating that on
 * `/dashboard` mismatches the current URL against data for a different
 * route, so the client gets stuck showing the landing page instead of
 * rendering the actual route. This strips the baked root content and
 * hydration data (keeping the correct, content-hashed script/link tags from
 * this build) so the client does a fresh render from `window.location`
 * instead. */
function writeAppShell() {
  const indexPath = resolve(process.cwd(), 'dist/index.html')
  let html = readFileSync(indexPath, 'utf-8')
  html = html.replace(/<title data-rh="true">[\s\S]*?(?=<meta charset)/, '<title>Pomodoso</title>')
  html = html.replace(
    /<div id="root"[^>]*>[\s\S]*?<script>window\.__staticRouterHydrationData[\s\S]*?<\/script><\/div>/,
    '<div id="root"></div>',
  )
  writeFileSync(resolve(process.cwd(), 'dist/app-shell.html'), html)
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5180,
  },
  build: {
    rollupOptions: {
      // zod 4.6 ships comments beside its @__PURE__ annotations where Rollup
      // can't keep them; Rollup drops them and the bundle is the same. Nothing
      // to fix on our side, so only that warning, from node_modules, is hushed.
      onwarn(warning, warn) {
        if (warning.code === 'INVALID_ANNOTATION' && warning.id?.includes('/node_modules/')) return
        warn(warning)
      },
      output: {
        // React and Supabase, which every page loads, in their own chunks:
        // the app chunk stays small, and a release that only touches our code
        // leaves these cached. Anything else is left to Rollup, so libraries
        // only lazy routes use (zod, yaml) stay with those routes. Matched on
        // the package's own node_modules folder, the same under pnpm.
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@remix-run\/router)\//.test(id)) return 'react'
          if (/\/node_modules\/@supabase\//.test(id)) return 'supabase'
          return undefined
        },
      },
    },
  },
  ssgOptions: {
    dirStyle: 'nested',
    // Prerender the public pages (PUBLIC_PAGES) — dashboard/login/settings stay a
    // client-only SPA, served through the app-shell fallback below.
    // The MCP guide is prerendered only once launched. It stays out of the
    // sitemap (and its dates file) until then too; add it to PUBLIC_PAGES at launch.
    includedRoutes: () => [...PUBLIC_PAGES.map((p) => p.path),
      ...(loadEnv(mode, process.cwd(), 'VITE_').VITE_MCP_LAUNCHED === 'true' ? ['/mcp'] : [])],
    onFinished: () => {
      writeAppShell()
      writeSitemap()
    },
  },
}))
