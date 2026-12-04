import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { connect, savedToken } from './connection.ts';

const BASE = 'http://127.0.0.1:8000';
const PROFILE = 'agent-test';
const ID = 'b00b2d8d-da53-4181-8c85-5f2d578bbcf5';
const CODE = 'a2'.repeat(6);
const SECRET = 'a1'.repeat(32);
const TOKEN = `pmd_${'a0'.repeat(32)}`;
const unixOnly = { skip: process.getuid === undefined };

function begin(page: string) {
  return Response.json({ id: ID, code: CODE, pair_secret: SECRET, connect_url: page, expires_at: new Date(Date.now() + 60_000).toISOString() }, { status: 201 });
}

const options = () => ({ baseUrl: BASE, name: 'Test agent', profile: PROFILE, signal: new AbortController().signal });

test('pairing polls using only the pair secret, then saves an origin-bound private credential', unixOnly, async t => {
  const home = await mkdtemp(join(tmpdir(), 'pm-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const page = `https://pomodoso.com/agents/connect?p=${ID}`;
  const prompts: string[][] = [];
  const delays: number[] = [];
  let requests = 0;
  await connect({ ...options(), showCode: (...params) => { prompts.push(params); } }, {
    home, wait: async delay => { delays.push(delay); },
    fetcher: async (url, init) => {
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), null);
      if (++requests === 1) {
        assert.equal(String(url), `${BASE}/agents/pair`);
        assert.match(String(init?.body), /"name":"Test agent"/);
        return begin(page);
      }
      assert.equal(String(url), `${BASE}/agents/pair/${ID}/token`);
      assert.equal(init?.body, JSON.stringify({ pair_secret: SECRET }));
      if (requests === 2) return new Response(null, { status: 202 });
      if (requests === 3) return new Response(null, { status: 429 });
      return Response.json({ token: TOKEN });
    },
  });
  assert.deepEqual(prompts, [[page, CODE]]);
  assert.deepEqual(delays, [2_000, 2_000, 15_000]);
  const file = join(home, '.config', 'pomodoso', `mcp-${PROFILE}.json`);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await savedToken(new URL(BASE), PROFILE, home), TOKEN);
  await assert.rejects(savedToken(new URL('https://api.pomodoso.com'), PROFILE, home), /origin/);
  await assert.rejects(connect({ ...options(), showCode: assert.fail }, { home, fetcher: async () => assert.fail() }), /already exists/);
  await chmod(file, 0o644);
  await assert.rejects(savedToken(new URL(BASE), PROFILE, home), /Unsafe/);
});

test('an unsafe connect URL or an interrupted approval cannot leave a usable local credential', unixOnly, async t => {
  const home = await mkdtemp(join(tmpdir(), 'pm-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await assert.rejects(connect({ ...options(), showCode: assert.fail }, {
    home, fetcher: async () => begin(`http://evil.invalid/agents/connect?p=${ID}`),
  }), /HTTPS/);
  assert.equal(await savedToken(new URL(BASE), PROFILE, home), undefined);
  const ctrl = new AbortController();
  await assert.rejects(connect({ ...options(), signal: ctrl.signal, showCode: () => ctrl.abort() }, {
    home, fetcher: async () => begin(`https://pomodoso.com/agents/connect?p=${ID}`),
  }), /cancelled/);
  assert.equal(await savedToken(new URL(BASE), PROFILE, home), undefined);
});
