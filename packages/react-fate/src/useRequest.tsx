import type { ClientDefinitionOf, RegisteredClient } from '@nkzw/fate';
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

export type UseRequestOptions = Omit<RequestOptions, 'mode'> & {
  mode?: RequestOptions['mode'] | 'cache-only';
};
const cacheOnlyGate = fulfilledThenable(undefined);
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
  options?: RequestOptions,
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
  const mode = options?.mode ?? 'cache-first';
  const cacheOnly = mode === 'cache-only';
  const key = client.getRequestKey(request);
  const timeout = options?.timeout;
  const signal = options?.signal;
  const maxAge = options?.persist?.maxAge;
  const observer = useMemo(
    () => client.observeRequestForRender(request, hydrationReader, cacheOnly),
    // Equivalent inline selections share the same request identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cacheOnly, client, hydrationReader, key, mode],
  );
  const preparation = useMemo(() => {
    const prepare = () => client.prepareRequestForRender(request, options as RequestOptions);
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
            const { promise, requestKey } = prepare();
            return mode === 'cache-first'
              ? promise
              : promise.finally(() => client.releaseRequestKey(requestKey, mode, promise));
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
  }, [cacheOnly, client, hydrationReader, mode, observer, timeout, signal, maxAge]);
  const hydrating = useSyncExternalStore(
    preparation.subscribe,
    preparation.getSnapshot,
    preparation.getServerSnapshot,
  );
  const { promise, requestKey } = useMemo(
    () =>
      cacheOnly || hydrating ? { promise: cacheOnlyGate, requestKey: key } : preparation.prepare(),
    [cacheOnly, hydrating, key, preparation],
  );

  const observed = useMemo(
    () => {
      return {
        ...observer,
        client,
        mode,
        requestPromise: promise,
        retain: () => client.retain(request),
        // A later imperative refresh must not reset the initial Suspense gate.
        promise: isFulfilledThenable(promise)
          ? fulfilledThenable(promise.value)
          : Promise.resolve(promise),
        requestKey,
      };
    },
    // Equivalent inline selections share the same request identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, mode, observer, promise, requestKey],
  );
  const deferred = useDeferredValue(observed);
  const active = cacheOnly ? observed : deferred;
  const result = useSyncExternalStore(
    active.subscribe,
    active.getSnapshot,
    active.getServerSnapshot,
  );

  useEffect(() => {
    if (active.mode === 'cache-only') {
      return;
    }
    const retained = active.retain();

    // Render retries share the preparation until commit. After that this
    // reader keeps its own gate, and a new mount can start a fresh request.
    if (
      active.requestPromise !== cacheOnlyGate &&
      (active.mode === 'network-only' || active.mode === 'stale-while-revalidate')
    ) {
      active.client.releaseRequestKey(active.requestKey, active.mode, active.requestPromise);
    }
    return retained.dispose;
  }, [active]);

  use(active.promise);
  return result as RequestResult<O, R> | undefined;
}
