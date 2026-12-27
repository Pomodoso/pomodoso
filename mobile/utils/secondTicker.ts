// One interval for every running clock on screen (the mini timer and Focus),
// however many of them there are.
const listeners = new Set<() => void>();
let interval: ReturnType<typeof setInterval> | null = null;

export function onEverySecond(listener: () => void): () => void {
  listeners.add(listener);
  interval ??= setInterval(() => listeners.forEach(l => l()), 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && interval) {
      clearInterval(interval);
      interval = null;
    }
  };
}
