/** Serialize timer operations in one background worker. Keep the caller's
 * result or error separate from the tail so a failure doesn't block later work.
 * Operations must call internal timer actions directly, never enqueue and wait
 * for another operation on the same queue. */
export function createTimerQueue() {
  let tail = Promise.resolve();
  return function enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = tail.then(operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
}

/** Best-effort UI effects cannot hold the timer queue behind a hung tab. */
export async function runTimerUiEffect(effect: (signal: AbortSignal) => Promise<void>, timeoutMs = 300): Promise<void> {
  const deadline = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      new Promise<void>(resolve => {
        timeout = setTimeout(() => { deadline.abort(); resolve(); }, timeoutMs);
      }),
      effect(deadline.signal),
    ]);
  } catch { /* a missing or unresponsive UI does not undo a timer transition */ }
  finally { clearTimeout(timeout); }
}
