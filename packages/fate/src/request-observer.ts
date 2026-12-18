import type { RequestOptions } from './client.ts';
import { isFieldFailure } from './field-errors.ts';

export type RequestStateOptions = Omit<RequestOptions, 'mode'> & {
  enabled?: boolean | undefined;
  mode?: RequestOptions['mode'] | 'cache-only';
};

export type RequestState<T> = Readonly<{
  data: T | undefined;
  error: unknown;
  isFetching: boolean;
  refetch: () => Promise<T>;
  status: 'disabled' | 'missing' | 'pending' | 'ready' | 'error';
}>;

export type RequestObserver<T> = Readonly<{
  getSnapshot: () => RequestState<T>;
  subscribe: (listener: () => void) => () => void;
}>;

export const createRequestObserver = <T>({
  enabled,
  getSignal,
  mode,
  read,
  restore,
  retain,
  start,
  subscribe,
}: {
  enabled: boolean;
  getSignal: () => AbortSignal | undefined;
  mode: NonNullable<RequestStateOptions['mode']>;
  /** Returns the same result identity until its request data changes. */
  read: () => T | undefined;
  restore?: () => Promise<void>;
  retain: () => { dispose: () => void };
  start: (refresh: boolean, signal: AbortSignal | undefined) => Promise<T>;
  subscribe: (listener: () => void) => () => void;
}): RequestObserver<T> => {
  const cacheOnly = mode === 'cache-only';
  const listeners = new Set<() => void>();
  let snapshot: RequestState<T> | undefined;
  let requestError: unknown;
  let fetching = false;
  let started = false;
  let executionSignal: AbortSignal | undefined;
  let releasedWithData = false;
  let inFlight: Promise<T> | undefined;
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
      for (const listener of listeners) {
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
    const signal = getSignal();
    executionSignal = signal;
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
    getSnapshot,
    subscribe(listener) {
      listeners.add(listener);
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
        } else if (
          !cacheOnly &&
          (releasedWithData || executionSignal?.aborted) &&
          getSnapshot().data === undefined
        ) {
          // A released result can be collected. A replacement reader can
          // also arrive before the previous reader's cancellation settles.
          const signal = getSignal();
          const restoreMissing = () => {
            if (!listeners.size || signal?.aborted || inFlight) {
              return;
            }
            const { error, status } = getSnapshot();
            if (
              (releasedWithData && status === 'missing') ||
              (status === 'error' && executionSignal?.aborted && error === executionSignal.reason)
            ) {
              void execute(false).catch(() => {});
            }
          };
          if (inFlight) {
            void inFlight.catch(restoreMissing);
          } else {
            restoreMissing();
          }
        }
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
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
