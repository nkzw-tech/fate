import type { RequestOptions } from './client.ts';
import { isFieldFailure } from './field-errors.ts';

export type RequestStateOptions = Omit<RequestOptions, 'mode'> & {
  /** Cancel pending work when the last subscriber leaves. Defaults to false. */
  cancelOnUnsubscribe?: boolean | undefined;
  enabled?: boolean | undefined;
  /** Local observer metadata. Never sent over the wire or used for request identity. */
  meta?: unknown;
  mode?: RequestOptions['mode'] | 'cache-only';
  /** One subscribed owner per shared read, after normalization. Cache hits and cancellations do not notify. */
  onSettled?: ((result: { error?: unknown }) => void) | undefined;
  /** Attach a resource while this observer has subscribers. */
  onSubscribe?: (() => void | (() => void)) | undefined;
};

export type RequestState<T> = Readonly<{
  data: T | undefined;
  error: unknown;
  isFetching: boolean;
  refetch: () => Promise<T>;
  status: 'disabled' | 'missing' | 'pending' | 'ready' | 'error';
}>;

export type RequestObserver<T> = Readonly<{
  cancel: () => void;
  getSnapshot: () => RequestState<T>;
  /** Refresh an observed selection once after any pending read. */
  invalidate: () => Promise<void>;
  meta?: unknown;
  subscribe: (listener: () => void) => () => void;
}>;

export const createRequestObserver = <T>({
  cancelOnUnsubscribe,
  enabled,
  getSignal,
  meta,
  mode,
  read,
  restore,
  retain,
  start,
  subscribe,
}: {
  cancelOnUnsubscribe: boolean;
  enabled: boolean;
  getSignal: () => AbortSignal | undefined;
  meta?: unknown;
  mode: NonNullable<RequestStateOptions['mode']>;
  /** Returns the same result identity until its request data changes. */
  read: () => T | undefined;
  restore?: () => Promise<void>;
  retain: () => { dispose: () => void };
  start: (refresh: boolean, signal: AbortSignal | undefined) => Promise<T>;
  subscribe: (listener: () => void) => () => void;
}): RequestObserver<T> => {
  const cacheOnly = mode === 'cache-only';
  const listeners = new Set<{ listener: () => void }>();
  let snapshot: RequestState<T> | undefined;
  let requestError: unknown;
  let fetching = false;
  let started = false;
  let reader: AbortSignal | undefined;
  let release: AbortController | undefined;
  let releasedWithData = false;
  let inFlight: Promise<T> | undefined;
  let trailing: Promise<void> | undefined;
  let completed = false;
  let unsubscribe: (() => void) | undefined;
  let retained: { dispose: () => void } | undefined;

  const getSnapshot = (): RequestState<T> => {
    let data: T | undefined;
    let error = requestError;
    if (enabled && (mode !== 'network-only' || completed)) {
      try {
        data = read();
      } catch (error_) {
        if (!isFieldFailure(error_)) {
          throw error_;
        }
        error = error_;
      }
    }
    const next: RequestState<T> = {
      data,
      error,
      isFetching: fetching,
      refetch,
      status: !enabled
        ? 'disabled'
        : data !== undefined
          ? 'ready'
          : error !== undefined
            ? 'error'
            : (cacheOnly && !fetching && (!restore || started)) || (completed && !fetching)
              ? 'missing'
              : 'pending',
    };
    if (
      snapshot &&
      snapshot.status === next.status &&
      snapshot.error === error &&
      snapshot.isFetching === fetching &&
      Object.is(snapshot.data, data)
    ) {
      return snapshot;
    }
    snapshot = next;
    return next;
  };
  const notify = () => {
    const previous = snapshot;
    if (getSnapshot() !== previous) {
      for (const { listener } of listeners) {
        listener();
      }
    }
  };
  const execute = (refresh: boolean): Promise<T> => {
    if (!enabled || cacheOnly) {
      return Promise.reject(new Error('fate: Cannot refetch a disabled or cache-only request.'));
    }
    if (inFlight) {
      return inFlight;
    }
    // A queued refetch belongs to the reader who requested it, even if the
    // observer gets a new signal before the transport starts.
    reader = getSignal();
    release = new AbortController();
    const signal = reader ? AbortSignal.any([reader, release.signal]) : release.signal;
    started = true;
    fetching = true;
    requestError = undefined;
    inFlight = Promise.resolve()
      .then(() => start(refresh, signal))
      .then(
        (data) => {
          completed = true;
          return data;
        },
        (error) => {
          requestError = error;
          throw error;
        },
      )
      .finally(() => {
        inFlight = undefined;
        fetching = false;
        notify();
      });
    notify();
    return inFlight;
  };
  const refetch = () => execute(true);
  return {
    cancel() {
      trailing = undefined;
      if (inFlight) {
        release?.abort();
      }
    },
    getSnapshot,
    invalidate() {
      if (!listeners.size || !enabled || cacheOnly) {
        return Promise.resolve();
      }
      if (trailing) {
        return trailing;
      }
      if (!inFlight) {
        return refetch().then(() => {});
      }
      const refresh = async () => {
        if (trailing !== next) {
          return;
        }
        trailing = undefined;
        await refetch();
      };
      const next = inFlight.then(refresh, refresh);
      trailing = next;
      return next;
    },
    meta,
    subscribe(listener) {
      const subscription = { listener };
      listeners.add(subscription);
      if (listeners.size === 1 && enabled) {
        retained = retain();
        unsubscribe = subscribe(notify);
        if (!started && cacheOnly && restore) {
          started = true;
          fetching = true;
          const restoreCache = async () => {
            try {
              await restore();
            } catch (error) {
              requestError = error;
            } finally {
              fetching = false;
              notify();
            }
          };
          void restoreCache();
          notify();
        }
        if (!started && !cacheOnly) {
          // Automatic work reports failures through the snapshot; explicit refetches reject.
          void execute(false).catch(() => {});
        } else if (!cacheOnly && (releasedWithData || reader?.aborted || release?.signal.aborted)) {
          // A replacement reader may arrive while cancellation is settling.
          const signal = getSignal();
          const resume = () => {
            if (!listeners.size || signal?.aborted || inFlight) {
              return;
            }
            const { data, error, status } = getSnapshot();
            const interrupted = release?.signal.aborted && error === release.signal.reason;
            const cancelled = reader?.aborted && error === reader.reason;
            if (interrupted && !reader?.aborted) {
              void execute(data !== undefined).catch(() => {});
            } else if (
              data === undefined &&
              ((releasedWithData && (status === 'missing' || interrupted || cancelled)) ||
                (!cancelOnUnsubscribe && cancelled))
            ) {
              void execute(false).catch(() => {});
            }
          };
          if (inFlight) {
            void inFlight.catch(resume);
          } else {
            resume();
          }
        }
      }
      return () => {
        if (listeners.delete(subscription) && !listeners.size) {
          // A synchronous reconnect (including React StrictMode) keeps the same execution.
          if (cancelOnUnsubscribe && release && inFlight) {
            const current = release;
            queueMicrotask(() => {
              if (!listeners.size && inFlight && release === current) {
                current.abort();
              }
            });
          }
          trailing = undefined;
          releasedWithData = snapshot?.data !== undefined;
          unsubscribe?.();
          unsubscribe = undefined;
          retained?.dispose();
          retained = undefined;
        }
      };
    },
  };
};
