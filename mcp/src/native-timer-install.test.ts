import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const opts = { skip: (process.platform !== 'darwin' && process.platform !== 'linux') || process.getuid?.() === 0, timeout: 5000 };
const cli = fileURLToPath(new URL('../dist/cli.cjs', import.meta.url));

async function fixture(t: TestContext) {
  const home = await mkdtemp("/tmp/pmd 'timer-"); // shell quoting and Chrome manifest path
  t.after(() => rm(home, { recursive: true, force: true }));
  const location = process.platform === 'darwin'
    ? 'Library/Application Support/Google/Chrome/NativeMessagingHosts' : '.config/google-chrome/NativeMessagingHosts';
  const dir = join(home, '.pomodoso-timer');
  const manifest = join(home, location, 'com.pomodoso.timer.json');
  const run = (cmd: string, extra: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [cli, cmd], {
    // Installation is local and does not depend on the API URL or credentials.
    env: { ...process.env, HOME: home, CHROME_CONFIG_HOME: '', XDG_CONFIG_HOME: '', POMODOSO_API_URL: 'not-an-origin', POMODOSO_AGENT_TOKEN: '', ...extra },
    encoding: 'utf8', timeout: 3000,
  });
  return { home, dir, manifest, run };
}

test('installer pins Pomodoso Chrome, copies the host outside npm, and removes only its own files', opts, async t => {
  const { home, dir, manifest, run } = await fixture(t);
  const installed = run('install-timer-host');
  assert.equal(installed.status, 0, installed.stderr);
  const launcher = join(dir, 'launch-timer-host');
  const bundle = join(dir, 'native-timer-host.cjs');
  assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), {
    name: 'com.pomodoso.timer', description: 'Pomodoso local timer bridge', path: launcher,
    type: 'stdio', allowed_origins: ['chrome-extension://kloaflkoffpkpldhaipegeabhhkijhbj/'],
  });
  assert.equal((await lstat(dir)).mode & 0o777, 0o700);
  assert.equal((await lstat(launcher)).mode & 0o777, 0o700);
  assert.equal((await lstat(bundle)).mode & 0o777, 0o600);
  assert.equal((await lstat(manifest)).mode & 0o777, 0o600);
  const launched = spawnSync(launcher, ['chrome-extension://kloaflkoffpkpldhaipegeabhhkijhbj/'], {
    env: { ...process.env, HOME: home }, input: '', encoding: 'utf8', timeout: 3000,
  });
  assert.equal(launched.status, 0, launched.stderr);
  assert.equal(launched.stdout, '');
  const unrelated = join(dir, 'preserve');
  await writeFile(unrelated, 'keep');
  for (let i = 0; i < 2; i++) assert.equal(run('remove-timer-host').status, 0);
  for (const path of [manifest, launcher, bundle]) await assert.rejects(lstat(path), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'keep');
});

test('modify commands refuse an unsafe home subdirectory and never replace a present socket path', opts, async t => {
  const { home, dir, manifest, run } = await fixture(t);
  await symlink(home, dir, 'dir');
  assert.equal(run('install-timer-host').status, 1);
  await assert.rejects(lstat(manifest), { code: 'ENOENT' });
  await unlink(dir);
  assert.equal(run('install-timer-host').status, 0);
  await chmod(dir, 0o755);
  assert.equal(run('remove-timer-host').status, 1);
  await chmod(dir, 0o700);
  const socket = join(dir, 'bridge.sock');
  await writeFile(socket, 'leave alone');
  assert.equal(run('install-timer-host').status, 1);
  assert.equal(run('remove-timer-host').status, 1);
  assert.match(run('remove-timer-host').stderr, /timer socket is present/);
  assert.equal(await readFile(socket, 'utf8'), 'leave alone');
  assert.ok((await lstat(manifest)).isFile());
});

test('installer follows the standard Chrome config override on Linux', { ...opts, skip: opts.skip || process.platform !== 'linux' }, async t => {
  const { home, run } = await fixture(t);
  const chrome = join(home, 'chrome-config');
  const xdg = join(home, 'xdg-config');
  const overrides = { CHROME_CONFIG_HOME: chrome, XDG_CONFIG_HOME: xdg };
  assert.equal(run('install-timer-host', overrides).status, 0);
  const manifest = join(chrome, 'google-chrome', 'NativeMessagingHosts', 'com.pomodoso.timer.json');
  assert.ok((await lstat(manifest)).isFile());
  assert.equal(run('remove-timer-host', overrides).status, 0);
  await assert.rejects(lstat(manifest), { code: 'ENOENT' });
});
