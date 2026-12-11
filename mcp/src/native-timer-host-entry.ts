import { NATIVE_TIMER_CHROME_ORIGIN, nativeTimerDirectory, startNativeTimerHost } from './native-timer-host.ts';

// Native Messaging supplies the caller origin as argv[2]. The eventual Chrome
// manifest will pin the same origin. This is not a guard against the OS user.
async function main() {
  if (process.argv[2] !== NATIVE_TIMER_CHROME_ORIGIN) throw new Error('unexpected Chrome origin');
  const host = await startNativeTimerHost({ directory: nativeTimerDirectory(), input: process.stdin, output: process.stdout });
  process.once('SIGINT', host.close);
  process.once('SIGTERM', host.close);
  await host.done;
}

void main().catch(() => {
  // stdout is exclusively framed protocol; don't expose paths or Chrome data.
  process.stderr.write('Pomodoso native timer host could not start\n');
  process.exitCode = 1;
}).finally(() => process.stdin.destroy());
