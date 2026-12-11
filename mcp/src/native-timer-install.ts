import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { NATIVE_TIMER_CHROME_ORIGIN } from './native-timer-host.ts';

export const NATIVE_TIMER_HOST_NAME = 'com.pomodoso.timer';
const BUNDLE = 'native-timer-host.cjs';
const LAUNCHER = 'launch-timer-host';

export class NativeTimerInstallError extends Error {}

async function paths() {
  const platform = process.platform;
  if ((platform !== 'darwin' && platform !== 'linux') || !process.getuid) {
    throw new NativeTimerInstallError('The timer host requires desktop Chrome on macOS or Linux.');
  }
  const uid = process.getuid();
  if (uid === 0) throw new NativeTimerInstallError('Run the timer host command as your Chrome user, not as root or with sudo.');
  const home = homedir();
  if (!isAbsolute(home) || !await checkDirectory(home, uid, false)) throw new NativeTimerInstallError('The Chrome user needs a private, user-owned home directory.');
  const directory = join(home, '.pomodoso-timer');
  const configHome = [process.env.CHROME_CONFIG_HOME, process.env.XDG_CONFIG_HOME].find(value => value && isAbsolute(value)) ?? join(home, '.config');
  const nativeDir = platform === 'darwin'
    ? join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts')
    : join(configHome, 'google-chrome', 'NativeMessagingHosts');
  return { uid, directory, nativeDir, bundle: join(directory, BUNDLE), launcher: join(directory, LAUNCHER),
    manifest: join(nativeDir, `${NATIVE_TIMER_HOST_NAME}.json`) };
}

async function checkDirectory(path: string, uid: number, privateOnly: boolean) {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== uid || (privateOnly ? (stat.mode & 0o777) !== 0o700 : (stat.mode & 0o022) !== 0)) {
    throw new NativeTimerInstallError('Check that the Chrome and Pomodoso directories are owned by your user and not writable by others. The Pomodoso directory requires mode 0700.');
  }
  return true;
}

async function pathExists(path: string) {
  return lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

async function replaceFile(path: string, contents: string | Buffer, mode: number) {
  const temp = join(dirname(path), `.${basename(path)}-${randomUUID()}.tmp`);
  const fd = await open(temp, 'wx', mode);
  try {
    try { await fd.writeFile(contents); } finally { await fd.close(); }
    await rename(temp, path); // Replace rather than following an existing symlink.
  } finally { await removeFile(temp); }
}

async function removeFile(path: string) {
  await unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
}

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export async function installNativeTimerHost(bundlePath: string): Promise<void> {
  const p = await paths();
  if (!isAbsolute(process.execPath) || Buffer.byteLength(join(p.directory, 'bridge.sock')) > 103) {
    throw new NativeTimerInstallError('The local timer socket path is too long or the Node path is invalid.');
  }
  const bundle = await readFile(bundlePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new NativeTimerInstallError('The native timer bundle is missing. Build or reinstall the MCP package.');
    throw error;
  });
  if (!(await checkDirectory(p.directory, p.uid, true))) await mkdir(p.directory, { mode: 0o700 });
  if (!(await checkDirectory(p.nativeDir, p.uid, false))) await mkdir(p.nativeDir, { recursive: true, mode: 0o700 });
  if (!(await checkDirectory(p.directory, p.uid, true)) || !(await checkDirectory(p.nativeDir, p.uid, false))) throw new Error('missing native timer installation directory');
  if (await pathExists(join(p.directory, 'bridge.sock'))) throw new NativeTimerInstallError('A timer socket is present. Quit Chrome and try again. If it persists with Chrome closed, a crash left it behind: remove ~/.pomodoso-timer/bridge.sock (only that file) and retry.');
  // Pin Node, the installed bundle and the Chrome origin; never run from the
  // transient npm cache or invoke a shell with arguments from a timer request.
  await replaceFile(p.bundle, bundle, 0o600);
  await replaceFile(p.launcher, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(p.bundle)} "$@"\n`, 0o700);
  await replaceFile(p.manifest, JSON.stringify({
    name: NATIVE_TIMER_HOST_NAME, description: 'Pomodoso local timer bridge', path: p.launcher,
    type: 'stdio', allowed_origins: [NATIVE_TIMER_CHROME_ORIGIN],
  }, null, 2) + '\n', 0o600);
}

export async function removeNativeTimerHost(): Promise<void> {
  const p = await paths();
  const directoryExists = await checkDirectory(p.directory, p.uid, true);
  if (directoryExists && await pathExists(join(p.directory, 'bridge.sock'))) throw new NativeTimerInstallError('A timer socket is present. Quit Chrome and try again. If it persists with Chrome closed, a crash left it behind: remove ~/.pomodoso-timer/bridge.sock (only that file) and retry.');
  if (await checkDirectory(p.nativeDir, p.uid, false)) await removeFile(p.manifest);
  if (directoryExists) {
    await removeFile(p.launcher);
    await removeFile(p.bundle);
    // Never delete a socket, repair lock, or unrecognized file in this directory.
  }
}
