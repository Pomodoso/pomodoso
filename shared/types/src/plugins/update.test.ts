import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PluginManifest } from './manifest.ts';
import { applyOnceSynced } from './update.ts';

const manifest = (version: string) => ({ id: 'a', version, collections: [] }) as unknown as PluginManifest;

function run(catchUp: () => Promise<boolean>, stored: { manifest: PluginManifest; deletedAt?: string } | undefined, timeoutMs = 20) {
  let applied = 0;
  const outcome = applyOnceSynced(manifest('1.1.0'), { catchUp, read: () => stored, apply: () => void applied++ }, () => true, timeoutMs);
  return outcome.then((o) => ({ o, applied: () => applied }));
}

const behind = { manifest: manifest('1.0.0') };

test('applies once synced, to a live install that is still behind', async () => {
  assert.equal((await run(async () => true, behind)).o, 'applied');
  assert.equal((await run(async () => true, { manifest: manifest('1.1.0') })).o, 'skipped');
  assert.equal((await run(async () => true, { ...behind, deletedAt: 'x' })).o, 'skipped');
  assert.equal((await run(async () => true, undefined)).o, 'skipped');
});

test('a sync that fails, throws or never ends writes nothing', async () => {
  assert.equal((await run(async () => false, behind)).o, 'not-synced');
  assert.equal((await run(async () => Promise.reject(new Error('x')), behind)).o, 'not-synced');
  assert.equal((await run(() => new Promise<boolean>(() => {}), behind)).o, 'not-synced');
});

test('a sync that ends after the deadline applies nothing', async () => {
  let finish: (v: boolean) => void = () => {};
  const late = await run(() => new Promise<boolean>((r) => (finish = r)), behind, 5);
  finish(true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(late.o, 'not-synced');
  assert.equal(late.applied(), 0);
});
