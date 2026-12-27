// What an app update asks before writing: is what other devices wrote here?
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';

const stubs = new URL('../test-support/catch-up.ts', import.meta.url).href;
const STUBBED = ['@pomodoso/api', './db', './habitTimer', './supabaseClient', './syncChoice'];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/syncEngine.ts') && STUBBED.includes(specifier)) return { url: stubs, shortCircuit: true };
    // Extensionless imports, as Vite resolves them.
    if (context.parentURL && !context.parentURL.includes('/node_modules/') && specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
      const found = ['.ts', '/index.ts'].map((end) => new URL(specifier + end, context.parentURL)).find((u) => existsSync(u));
      if (found) return { url: found.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  // Vite's `import.meta.env`, which node doesn't have.
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith('/src/syncEngine.ts')) return loaded;
    return { ...loaded, source: String(loaded.source).replaceAll('import.meta.env', "({ VITE_API_URL: 'http://api.test' })") };
  },
});

const { ApiError, world } = await import('../test-support/catch-up.ts');
const { catchUpSync } = await import('./syncEngine.ts');

beforeEach(() => {
  Object.assign(world, { signedIn: true, features: { sync: false, agent_sync: false }, failure: undefined, questionPending: true });
  world.settings.clear();
});
const cached = (features: { sync: boolean; agent_sync?: boolean }) => world.settings.set('entitlements', { features });

test('no session, as when a token refresh fails: nothing to write over', async () => {
  cached({ sync: false });
  world.signedIn = false;
  assert.equal(await catchUpSync(), false);
});

test('sync off, cached or asked when the plan is not known yet', async () => {
  assert.equal(await catchUpSync(), true);
  cached({ sync: false });
  assert.equal(await catchUpSync(), true);
});

test('a pending merge-or-replace question holds the update', async () => {
  cached({ sync: true });
  assert.equal(await catchUpSync(), false);
  world.settings.clear();
  world.features = { sync: true, agent_sync: false };
  assert.equal(await catchUpSync(), false);
});

test('a failed sync holds it; a mirror held by another device does not', async () => {
  cached({ sync: false, agent_sync: true });
  world.failure = new TypeError('offline');
  assert.equal(await catchUpSync(), false);
  world.failure = new ApiError(403, 'device_limit');
  assert.equal(await catchUpSync(), true);
  world.failure = new ApiError(403, 'forbidden');
  assert.equal(await catchUpSync(), false);
});
