export const isTransientStatus = (status: number) =>
  status === 408 || status === 429 || status >= 500;

// Let a healthy interval reset the backoff, even
// for quiet subscriptions that get no data between disconnects.
export function liveRetry(retry: () => void, base = 1000) {
  const initial = Number.isFinite(base) ? Math.max(100, base) : 1000;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  return {
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
    schedule() {
      if (timer !== undefined) {
        return;
      }
      const now = Date.now();
      if (now - last > 60_000) {
        attempts = 0;
      }
      last = now;
      const delay = Math.min(30_000, initial * 2 ** Math.min(attempts++, 10));
      timer = setTimeout(
        () => {
          timer = undefined;
          retry();
        },
        Math.max(100, delay * (0.5 + Math.random() / 2)),
      );
    },
  };
}

// Readers recovering from the same outage should share a timer and a request batch.
export function liveRetryGroup(base?: number) {
  const pending = new Set<() => void>();
  const timer = liveRetry(() => {
    for (const resume of pending) {
      resume();
    }
    pending.clear();
  }, base);
  return {
    cancel(resume: () => void) {
      if (pending.delete(resume) && !pending.size) {
        timer.cancel();
      }
    },
    schedule(resume: () => void) {
      pending.add(resume);
      timer.schedule();
    },
  };
}
