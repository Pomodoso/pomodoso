import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

import { agentTokenPattern, parseApiOrigin } from './agent-api.ts';

const token = z.string().regex(agentTokenPattern);
const credential = z.object({ origin: z.string(), token });
const started = z.object({
  id: z.uuid(), code: z.string().regex(/^[a-f0-9]{12}$/), pair_secret: z.string().regex(/^[a-f0-9]{64}$/),
  connect_url: z.string(), expires_at: z.iso.datetime({ offset: true }),
});

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function profilePath(profile: string, home: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(profile)) throw new Error('Invalid profile name. Use lowercase letters, digits, underscores or hyphens.');
  return join(home, '.config', 'pomodoso', `mcp-${profile}.json`);
}

async function privateDir(home: string, create: boolean): Promise<void> {
  if (process.getuid === undefined) throw new Error('File-based pairing requires Unix. Use an agent token from your MCP client’s secret environment instead.');
  const dir = join(home, '.config', 'pomodoso');
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error('The Pomodoso config directory must be owned by you and accessible only to you.');
  }
}

export async function savedToken(base: URL, profile: string, home = homedir()): Promise<string | undefined> {
  const file = profilePath(profile, home);
  try {
    await privateDir(home, false);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > 4096) {
        throw new Error('Unsafe Pomodoso credential file.');
      }
      const value = credential.safeParse(JSON.parse(await handle.readFile('utf8')));
      if (!value.success || value.data.origin !== base.origin) throw new Error('The stored profile does not match the Pomodoso API origin.');
      return value.data.token;
    } finally { await handle.close(); }
  } catch (error) { if (isMissing(error)) return undefined; throw error; }
}

async function post(fetcher: typeof fetch, url: URL, body: Record<string, string>, signal: AbortSignal): Promise<Response> {
  try {
    return await fetcher(url, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body),
      cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
  } catch { throw new Error('Could not reach the Pomodoso pairing API.'); }
}

export async function connect(
  options: { baseUrl: string; name: string; profile: string; showCode: (url: string, code: string) => void; signal: AbortSignal },
  deps: { fetcher?: typeof fetch; home?: string; wait?: (delay: number, signal: AbortSignal) => Promise<void> } = {},
): Promise<void> {
  const { baseUrl, name, profile, showCode, signal } = options;
  const { fetcher = fetch, home = homedir(), wait = (ms, s) => sleep(ms, undefined, { signal: s }) } = deps;
  const base = parseApiOrigin(baseUrl);
  const file = profilePath(profile, home);
  await privateDir(home, true);
  const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    .catch(() => { throw new Error('Profile already exists or could not be created. Use a new --profile.'); });
  let saved = false;
  try {
    const begin = await post(fetcher, new URL('/agents/pair', base), { agent_id: randomUUID(), name }, signal);
    if (begin.status !== 201) throw new Error(`Pairing could not start (${begin.status}).`);
    const pairing = started.parse(await begin.json());
    const page = new URL(pairing.connect_url);
    parseApiOrigin(page.origin);
    if (page.username || page.password || page.pathname !== '/agents/connect' || page.hash ||
      page.searchParams.size !== 1 || page.searchParams.get('p') !== pairing.id ||
      (base.origin === 'https://api.pomodoso.com' && page.origin !== 'https://pomodoso.com')) {
      throw new Error('Unexpected Pomodoso connection page.');
    }
    const expires = Math.min(Date.parse(pairing.expires_at), Date.now() + 10 * 60_000);
    showCode(page.href, pairing.code);
    const url = new URL(`/agents/pair/${pairing.id}/token`, base);
    let delay = 2_000;
    while (Date.now() < expires && !signal.aborted) {
      await wait(Math.min(delay, expires - Date.now()), signal);
      if (Date.now() >= expires || signal.aborted) break;
      const redeem = await post(fetcher, url, { pair_secret: pairing.pair_secret }, signal);
      if (redeem.status === 202 || redeem.status === 429) {
        await redeem.body?.cancel();
        delay = redeem.status === 429 ? 15_000 : 2_000;
        continue;
      }
      if (redeem.status !== 200) throw new Error(`Pairing could not finish (${redeem.status}).`);
      const issued = z.object({ token }).parse(await redeem.json());
      await handle.writeFile(JSON.stringify({ origin: base.origin, token: issued.token }));
      await handle.sync();
      saved = true;
      return;
    }
    throw new Error('Pairing expired or was cancelled. Start a new connection.');
  } finally {
    try { await handle.close(); }
    finally { if (!saved) await unlink(file); }
  }
}
