/** Runs `action` once things have been quiet for `delay`, but never waits longer than `maxDelay`. */
export function debounce(action: () => void, delay: number, maxDelay: number): { call(): void; dispose(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstCall = 0;
  const run = () => {
    timer = undefined;
    action();
  };
  return {
    call() {
      const now = Date.now();
      if (timer === undefined) firstCall = now;
      clearTimeout(timer);
      timer = setTimeout(run, Math.max(0, Math.min(delay, firstCall + maxDelay - now)));
    },
    dispose() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
