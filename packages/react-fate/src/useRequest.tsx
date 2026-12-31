import type { ClientDefinitionOf, RegisteredClient, RequestStateOptions } from '@nkzw/fate';
import {
  type CheckedRequest,
  FateRoots,
  RequestResult,
  type Request,
  type RequestOptions,
} from '@nkzw/fate';
import { use, useDeferredValue, useEffect, useMemo, useSyncExternalStore } from 'react';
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

/** Controls how useRequest reads data, including whether it can fetch missing records. */
export type UseRequestOptions = Omit<RenderOptions, 'mode'> & {
  mode?: RequestOptions['mode'] | 'cache-only';
};
const readyGate = fulfilledThenable(undefined);
const noopSubscribe = () => () => {};
const getClientRender = () => false;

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
    [cacheOnly, cacheRetention, client, hydrationReader, key, mode, signal, timeout],
  );
  const preparation = useMemo(() => {
    const prepare = (
      source: 'render' | 'resume' = 'render',
      retention?: RenderOptions['retention'],
    ) => {
      // Expiry leaves the mounted read alone. Check the visit's lifetime
      // here so a new request cannot reuse or extend an expired prefetch.
      const visit = revalidated?.signal.aborted ? undefined : revalidated;
      const pending = visit?.get(key);
      if (pending && !observer.isComplete('refresh')) {
        return { mode: 'cache-first' as const, promise: pending, requestKey: key };
      }
      const shared = visit?.has(key);
      const prepared = observer.prepare(
        source === 'resume'
          ? { ...(options as RequestOptions), retention }
          : (options as RenderOptions),
        shared,
        source,
      );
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
    let completed = false;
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
        // Reconnecting an Activity is not a second hydration.
        if (!hydrated || completed) {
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
          .then(async () => {
            if (!active) {
              return;
            }
            const { mode: preparedMode, promise, requestKey } = prepare();
            try {
              await promise;
              completed = true;
            } finally {
              if (preparedMode !== 'cache-first') {
                client.releaseRequestKey(requestKey, preparedMode, promise);
              }
            }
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
  const observed = useMemo(
    () => {
      const current =
        cacheOnly || hydrating
          ? {
              mode: cacheOnly ? ('cache-only' as const) : ('cache-first' as const),
              promise: readyGate,
              requestKey: key,
            }
          : preparation.prepare();
      const { promise } = current;
      // A synchronous revalidation means the request already has usable data.
      const refreshing = 'revalidation' in promise && promise.revalidation;
      // Activity may pre-render before its first retain, or disconnect a
      // previously retained reader. Only recheck coverage after a GC sweep.
      let releasedAt = promise === readyGate ? undefined : client.store.collectionCount;
      // A later imperative refresh must not reset this reader's Suspense gate.
      let gate = isFulfilledThenable(promise)
        ? fulfilledThenable(promise.value)
        : refreshing
          ? readyGate
          : Promise.resolve(promise);
      let recovering = false;
      const missing = () =>
        releasedAt !== undefined &&
        releasedAt !== client.store.collectionCount &&
        !observer.isComplete('resume');
      return {
        ...observer,
        // A collected query can look identical to a cached null result. Give
        // React a distinct snapshot so even a stable child rerenders on reveal.
        getSnapshot: () => (recovering || missing() ? null : observer.getSnapshot()),
        read(collected: boolean, retention: RenderOptions['retention']) {
          if (collected && !recovering) {
            // Retry at most once per sweep, even if the response is incomplete.
            const next = preparation.prepare('resume', retention);
            releasedAt = client.store.collectionCount;
            recovering = true;
            gate = next.promise.then(() => {
              recovering = false;
            });
          }
          return gate;
        },
        retain(retention: RenderOptions['retention']) {
          const { mode: preparedMode, promise, requestKey } = current;
          if (preparedMode === 'cache-only') {
            return;
          }
          const handle = client.retain(request, { deferred: options?.deferred, retention });
          // React may reconnect effects before rendering the reader again.
          if (!missing()) {
            releasedAt = undefined;
          }

          // Render retries share the preparation until commit.
          if (preparedMode !== 'cache-first') {
            client.releaseRequestKey(requestKey, preparedMode, promise);
          }
          return () => {
            releasedAt = client.store.collectionCount;
            handle.dispose();
          };
        },
      };
    },
    // Equivalent inline selections share the same request identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cacheOnly, client, hydrating, key, observer, preparation],
  );
  const deferred = useDeferredValue(observed);
  const active = cacheOnly ? observed : deferred;
  const result = useSyncExternalStore(
    active.subscribe,
    active.getSnapshot,
    active.getServerSnapshot,
  );

  const retention = options?.retention;
  const gate = active.read(result === null, retention);
  useEffect(() => active.retain(retention), [active, gate, retention]);

  use(gate);
  return result as RequestResult<O, R> | undefined;
}
