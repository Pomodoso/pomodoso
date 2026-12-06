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
