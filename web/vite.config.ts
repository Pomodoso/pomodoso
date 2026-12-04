/// <reference types="vite-react-ssg" />
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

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
    // Prerender the public pages — dashboard/login/settings stay a
    // client-only SPA, served through the app-shell fallback below.
    includedRoutes: () => ['/', '/apps', '/apps/build', '/apps/docs', '/apps/validate',
      ...(loadEnv(mode, process.cwd(), 'VITE_').VITE_MCP_LAUNCHED === 'true' ? ['/mcp'] : [])],
    onFinished: () => {
      writeAppShell()
    },
  },
}))
