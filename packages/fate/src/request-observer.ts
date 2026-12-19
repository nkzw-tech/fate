import type { RequestOptions } from './client.ts';
import { isFieldFailure } from './field-errors.ts';

export type RequestStateOptions = Omit<RequestOptions, 'mode'> & {
  enabled?: boolean | undefined;
  mode?: RequestOptions['mode'] | 'cache-only';
  /** Keep data while subscribed and skip the release buffer after unsubscribe. */
  retention?: 'mounted' | undefined;
};

export type RequestState<T> = Readonly<{
  data: T | undefined;
  error: unknown;
  /**
   * How this observer's latest request completed, including shared reads.
   * Undefined until the request succeeds. Store updates leave it unchanged.
   */
  fetchSource: 'cache' | 'network' | undefined;
  isFetching: boolean;
  refetch: () => Promise<T>;
  status: 'disabled' | 'missing' | 'pending' | 'ready' | 'error';
}>;

export type RequestObserver<T> = Readonly<{
  getSnapshot: () => RequestState<T>;
  subscribe: (listener: () => void) => () => void;
}>;

export type FetchOutcome = { source?: RequestState<unknown>['fetchSource'] };

export const createRequestObserver = <T>({
  enabled,
  mode,
  read,
  restore,
  retain,
  start,
  subscribe,
}: {
  enabled: boolean;
  mode: NonNullable<RequestStateOptions['mode']>;
  /** Returns the same result identity until its request data changes. */
  read: (requireFresh: boolean) => T | undefined;
  restore?: () => Promise<void>;
  retain: () => { dispose: () => void };
  start: (refresh: boolean, outcome: FetchOutcome) => Promise<T>;
  subscribe: (listener: () => void) => () => void;
}): RequestObserver<T> => {
  const cacheOnly = mode === 'cache-only';
  const listeners = new Set<() => void>();
  let snapshot: RequestState<T> | undefined;
  let requestError: unknown;
  let fetchSource: RequestState<T>['fetchSource'];
  let fetching = false;
  let started = false;
  let inFlight: Promise<T> | undefined;
  let completed = false;
  let unsubscribe: (() => void) | undefined;
  let retained: { dispose: () => void } | undefined;

  const getSnapshot = (): RequestState<T> => {
    let data: T | undefined;
    let error = requestError;
    if (enabled && (mode !== 'network-only' || completed)) {
      try {
        // A superseded first read may have settled without refreshing the cached fields.
        data = read(mode === 'network-only' && snapshot?.data === undefined);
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
      fetchSource: fetching ? undefined : fetchSource,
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
      snapshot.fetchSource === next.fetchSource &&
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
    started = true;
    fetching = true;
    fetchSource = undefined;
    const outcome: FetchOutcome = {};
    requestError = undefined;
    inFlight = Promise.resolve()
      .then(() => start(refresh, outcome))
      .then(
        (data) => {
          fetchSource = outcome.source;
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
        // The last release may have allowed GC to collect a completed read.
        const needsRead = !started || (!fetching && getSnapshot().status === 'missing');
        if (needsRead && cacheOnly && restore) {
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
        if (needsRead && !cacheOnly) {
          // Automatic work reports failures through the snapshot; explicit refetches reject.
          void execute(false).catch(() => {});
        }
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          unsubscribe?.();
          unsubscribe = undefined;
          retained?.dispose();
          retained = undefined;
        }
      };
    },
  };
};
