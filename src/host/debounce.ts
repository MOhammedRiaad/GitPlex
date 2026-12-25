/** Runs `action` once things have been quiet for `delay`, but never waits longer than `maxDelay`. */
export function debounce(
  action: () => void,
  delay: number,
  maxDelay: number,
): { call(): void; cancel(): void; dispose(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstCall = 0;
  let disposed = false;
  const run = () => {
    timer = undefined;
    if (!disposed) action();
  };
  return {
    call() {
      if (disposed) return;
      const now = Date.now();
      if (timer === undefined) firstCall = now;
      clearTimeout(timer);
      timer = setTimeout(run, Math.max(0, Math.min(delay, firstCall + maxDelay - now)));
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
