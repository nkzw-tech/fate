export const getAbortReason = (signal: AbortSignal): unknown =>
  signal.reason === undefined
    ? new DOMException('The operation was aborted.', 'AbortError')
    : signal.reason;

export const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw getAbortReason(signal);
  }
};

/** Wait for one reader without letting its cancellation settle another reader's promise. */
export const abortable = <T>(promise: PromiseLike<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) {
    return Promise.resolve(promise);
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(getAbortReason(signal));
    if (signal.aborted) {
      reject(getAbortReason(signal));
    } else {
      signal.addEventListener('abort', abort, { once: true });
    }
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
};

export const validateTimeout = (timeout: number | undefined) => {
  if (
    timeout !== undefined &&
    (!Number.isFinite(timeout) || timeout < 0 || timeout > 2 ** 31 - 1)
  ) {
    throw new Error(
      'fate: timeout must be a finite duration between 0 and 2147483647 milliseconds.',
    );
  }
};

export const readControl = ({
  signal,
  timeout,
}: { signal?: AbortSignal; timeout?: number } = {}) => {
  if (timeout === undefined && !signal) {
    return undefined;
  }
  const controller = new AbortController();
  const abort = () => controller.abort(signal!.reason);
  if (signal?.aborted) {
    abort();
  } else {
    signal?.addEventListener('abort', abort, { once: true });
  }
  const timer =
    timeout === undefined || controller.signal.aborted
      ? undefined
      : setTimeout(
          () =>
            controller.abort(
              new DOMException(
                `fate: Request timed out after ${timeout} milliseconds.`,
                'TimeoutError',
              ),
            ),
          timeout,
        );
  return {
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    },
    signal: controller.signal,
  };
};

type SharedRead<T, Metadata> = {
  controller: AbortController | undefined;
  metadata?: Metadata;
  promise: Promise<T>;
  readers: number;
  settled: boolean;
};

/** Pending work is shared; only the final departing reader may abort its execution. */
export class SharedReads<T, Key = string, Metadata = never> {
  private readonly pending = new Map<Key, SharedRead<T, Metadata>>();

  run(
    key: Key,
    execute: (signal?: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
    metadata?: Metadata,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(getAbortReason(signal));
    }
    let entry = this.pending.get(key);
    if (!entry) {
      const controller = signal ? new AbortController() : undefined;
      let promise: Promise<T>;
      try {
        // Preserve the calling convention of custom transports for ordinary reads.
        promise = execute(controller?.signal);
      } catch (error) {
        promise = Promise.reject(error);
      }
      entry = { controller, metadata, promise, readers: 0, settled: false };
      const current = entry;
      this.pending.set(key, current);
      const settle = () => {
        current.settled = true;
        if (this.pending.get(key) === current) {
          this.pending.delete(key);
        }
      };
      void promise.then(settle, (error) => {
        settle();
        // A failed compound read no longer needs its unfinished sibling operations.
        current.controller?.abort(error);
      });
    }
    return this.wait(key, entry, signal);
  }

  /** Observe the current execution without keeping its transport alive. */
  pendingWork(key: Key) {
    const entry = this.pending.get(key);
    return entry && abortable(entry.promise, entry.controller?.signal);
  }

  metadata(key: Key) {
    return this.pending.get(key)?.metadata;
  }

  has(key: Key): boolean {
    return this.pending.has(key);
  }

  join(key: Key, signal?: AbortSignal): Promise<T> | undefined {
    const entry = this.pending.get(key);
    if (entry) {
      return this.wait(key, entry, signal);
    }
  }

  private wait(key: Key, entry: SharedRead<T, Metadata>, signal?: AbortSignal) {
    entry.readers++;
    const release = () => {
      if (--entry.readers === 0 && !entry.settled) {
        if (this.pending.get(key) === entry) {
          this.pending.delete(key);
        }
        entry.controller?.abort(signal?.reason);
      }
    };
    return abortable(entry.promise, signal).then(
      (value) => {
        release();
        return value;
      },
      (error) => {
        release();
        throw error;
      },
    );
  }
}

/** A shared wire request stays alive while any operation in the batch still needs it. */
export const batchReadControl = (operations: ReadonlyArray<{ signal?: AbortSignal }>) => {
  const counts = new Map<AbortSignal, number>();
  for (const { signal } of operations) {
    if (signal) {
      counts.set(signal, (counts.get(signal) ?? 0) + 1);
    }
  }
  if (!counts.size) {
    return undefined;
  }
  const controller = new AbortController();
  let remaining = operations.length;
  const listeners = new Map<AbortSignal, () => void>();
  for (const signal of counts.keys()) {
    const abort = () => {
      remaining -= counts.get(signal) ?? 0;
      counts.delete(signal);
      if (remaining === 0) {
        controller.abort(signal.reason);
      }
    };
    listeners.set(signal, abort);
    if (signal.aborted) {
      abort();
    } else {
      signal.addEventListener('abort', abort, { once: true });
    }
  }
  return {
    complete: ({ signal }: { signal?: AbortSignal }) => {
      if (!signal?.aborted) {
        remaining--;
        if (signal) {
          counts.set(signal, (counts.get(signal) ?? 0) - 1);
        }
        if (!remaining) {
          controller.abort();
        }
      }
    },
    dispose: () => {
      for (const [signal, listener] of listeners) {
        signal.removeEventListener('abort', listener);
      }
    },
    signal: controller.signal,
  };
};
