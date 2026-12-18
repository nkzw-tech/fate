import type { ClientDefinitionOf, RegisteredClient, RequestStateOptions } from '@nkzw/fate';
import {
  type CheckedRequest,
  FateRoots,
  RequestResult,
  type Request,
  type RequestOptions,
} from '@nkzw/fate';
import { use, useDeferredValue, useEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import { useFateClient, useHydrationReader } from './context.tsx';
import { fulfilledThenable, isFulfilledThenable } from './thenable.ts';

type GeneratedFateClient = RegisteredClient<
  ReturnType<typeof import('react-fate/client').createFateClient>
>;
export type Roots = [GeneratedFateClient] extends [never]
  ? FateRoots
  : ClientDefinitionOf<GeneratedFateClient> extends { roots: infer R extends FateRoots }
    ? R
    : FateRoots;

type RenderOptions = RequestOptions & {
  retention?: RequestStateOptions['retention'];
  /** @internal Requests already revalidated by this navigation, scoped to a client and persistence policy. */
  revalidated?:
    | (Pick<ReadonlyMap<string, Promise<unknown> | undefined>, 'get' | 'has'> & {
        readonly signal: AbortSignal;
        track(
          key: string,
          request: Request,
          pending: Promise<unknown>,
          options?: Pick<RequestOptions, 'deferred'>,
        ): void;
      })
    | undefined;
};

export type UseRequestOptions = Omit<RenderOptions, 'mode'> & {
  mode?: RequestOptions['mode'] | 'cache-only';
};
const readyGate = fulfilledThenable(undefined);
const noopSubscribe = () => () => {};
const getClientRender = () => false;
// Committed readers whose retain was disconnected, for example by a hidden
// <Activity>, mapped to the read that restores data collected in the meantime.
const released = new WeakMap<object, PromiseLike<unknown> | null>();
// Readers whose retain effect is currently connected.
const connected = new WeakSet<object>();
// Restarts that left the request complete. GC may collect their data again
// while the reader stays disconnected.
const restored = new WeakSet<PromiseLike<unknown>>();
const isPending = (thenable: PromiseLike<unknown>) =>
  (thenable as { status?: unknown }).status === 'pending';

/**
 * Declares the data a screen needs and kicks off fetching, suspending while the
 * request resolves.
 *
 * @example
 * const { posts } = useRequest({ posts: { list: PostView } });
 */
export function useRequest<const R extends Request, O extends FateRoots = Roots>(
  request: CheckedRequest<O, R>,
  options?: RenderOptions,
): RequestResult<O, R>;
export function useRequest<const R extends Request, O extends FateRoots = Roots>(
  request: CheckedRequest<O, R>,
  options: UseRequestOptions,
): RequestResult<O, R> | undefined;
export function useRequest<const R extends Request, O extends FateRoots = Roots>(
  request: CheckedRequest<O, R>,
  options?: UseRequestOptions,
): RequestResult<O, R> | undefined {
  const client = useFateClient();
  const hydrationReader = useHydrationReader(client);
  const requestMode = options?.mode ?? client.requestMode;
  const mode = typeof requestMode === 'object' ? requestMode.staleAfter : requestMode;
  const cacheOnly = mode === 'cache-only';
  const cacheRetention = cacheOnly ? options?.retention : undefined;
  const key = client.getRequestKey(request, options);
  const timeout = options?.timeout;
  const signal = options?.signal;
  const maxAge = options?.persist?.maxAge;
  const revalidated = cacheOnly || mode === 'network-only' ? undefined : options?.revalidated;
  const observer = useMemo(
    () => client.observeRequestForRender(request, hydrationReader, cacheOnly, options),
    // Equivalent inline selections share the same request identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cacheOnly, cacheRetention, client, hydrationReader, key, mode],
  );
  const preparation = useMemo(() => {
    const prepare = () => {
      // Expiry leaves the mounted read alone. Check the visit's lifetime
      // here so a new request cannot reuse or extend an expired prefetch.
      const visit = revalidated?.signal.aborted ? undefined : revalidated;
      const pending = visit?.get(key);
      if (pending && !observer.isComplete('refresh')) {
        return { mode: 'cache-first' as const, promise: pending, requestKey: key };
      }
      const shared = visit?.has(key);
      const prepared = client.prepareRequestForRender(request, options as RequestOptions, shared);
      if (shared || mode === 'cache-first') {
        return prepared;
      }
      // Persistence may start the refresh asynchronously. Wait for the render
      // gate before checking whether it served stale data.
      visit?.track(
        key,
        request,
        prepared.promise.then(() => prepared.promise.revalidation),
        options,
      );
      return prepared;
    };
    if (!hydrationReader || cacheOnly) {
      return {
        getServerSnapshot: getClientRender,
        getSnapshot: getClientRender,
        prepare,
        subscribe: noopSubscribe,
      };
    }

    // Only a consumer that read server HTML starts with an open Suspense gate.
    // A later mount under this provider must prepare its own request.
    let hydrated = false;
    let failure: { error: unknown } | undefined;
    return {
      getServerSnapshot: () => {
        hydrated = true;
        return true;
      },
      getSnapshot: () => {
        if (failure) {
          throw failure.error;
        }
        return hydrated;
      },
      prepare,
      subscribe(notify: () => void) {
        if (!hydrated) {
          return () => {};
        }
        if (!observer.isComplete()) {
          hydrated = false;
          notify();
          return () => {};
        }
        // Start after commit without rendering through a still-hydrating boundary.
        // The live observer publishes data changes. Only errors need a separate render.
        let active = true;
        void Promise.resolve()
          .then(() => {
            if (!active) {
              return;
            }
            const { mode: preparedMode, promise, requestKey } = prepare();
            return preparedMode === 'cache-first'
              ? promise
              : promise.finally(() => client.releaseRequestKey(requestKey, preparedMode, promise));
          })
          .catch((error: unknown) => {
            if (active) {
              failure = { error };
              notify();
            }
          });
        return () => {
          active = false;
        };
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheOnly, client, hydrationReader, mode, observer, timeout, signal, maxAge, revalidated]);
  const hydrating = useSyncExternalStore(
    preparation.subscribe,
    preparation.getSnapshot,
    preparation.getServerSnapshot,
  );
  const {
    mode: preparedMode,
    promise,
    requestKey,
  } = useMemo(
    () =>
      cacheOnly || hydrating
        ? {
            mode: cacheOnly ? ('cache-only' as const) : ('cache-first' as const),
            promise: readyGate,
            requestKey: key,
          }
        : preparation.prepare(),
    [cacheOnly, hydrating, key, preparation],
  );

  const observed = useMemo(
    () => {
      // A synchronous revalidation means the request already has usable data.
      // Keep the real promise for visit tracking and release it after commit.
      const refreshing = 'revalidation' in promise && promise.revalidation;
      return {
        ...observer,
        client,
        mode: preparedMode,
        requestPromise: promise,
        retain: () => client.retain(request, options),
        // A later imperative refresh must not reset the initial Suspense gate.
        promise: isFulfilledThenable(promise)
          ? fulfilledThenable(promise.value)
          : refreshing
            ? readyGate
            : Promise.resolve(promise),
        requestKey,
      };
    },
    // Equivalent inline selections share the same request identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, preparedMode, observer, promise, requestKey, options?.retention],
  );
  const deferred = useDeferredValue(observed);
  const active = cacheOnly ? observed : deferred;
  const result = useSyncExternalStore(
    active.subscribe,
    active.getSnapshot,
    active.getServerSnapshot,
  );
  const [, restartRead] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    if (active.mode === 'cache-only') {
      return;
    }
    const retained = active.retain();

    // Render retries share the preparation until commit. After that this
    // reader keeps its own gate, and a new mount can start a fresh request.
    if (active.requestPromise !== readyGate && active.mode !== 'cache-first') {
      active.client.releaseRequestKey(active.requestKey, active.mode, active.requestPromise);
    }
    connected.add(active);
    if (released.has(active)) {
      const restart = released.get(active);
      if (active.isComplete('cache-first')) {
        released.delete(active);
      } else if (!restart || !isPending(restart)) {
        // GC collected the data while effects were disconnected, possibly
        // after a hidden render restored it. Render a fresh read.
        released.set(active, null);
        restartRead();
      }
    }
    return () => {
      connected.delete(active);
      released.set(active, null);
      retained.dispose();
    };
  }, [active]);

  // GC can collect a released reader's data after its gate opened. Suspend on
  // a new read instead of rendering an incomplete result. A restart stays the
  // gate so retries reuse it, unless its data was collected again before the
  // reader reconnected.
  let restart = released.get(active);
  if (
    released.has(active) &&
    (!restart || (restored.has(restart) && !connected.has(active))) &&
    active === observed &&
    active.mode !== 'cache-only' &&
    !hydrating &&
    !observer.isComplete('cache-first')
  ) {
    const prepared = client.prepareRequestForRender(request, options as RequestOptions);
    const { promise } = prepared;
    restart = promise;
    released.set(active, promise);
    promise.then(
      () => {
        if (observer.isComplete('cache-first')) {
          restored.add(promise);
        }
        if (prepared.mode !== 'cache-first') {
          client.releaseRequestKey(prepared.requestKey, prepared.mode, promise);
        }
      },
      () => {},
    );
  }

  use(restart ?? active.promise);
  return result as RequestResult<O, R> | undefined;
}
