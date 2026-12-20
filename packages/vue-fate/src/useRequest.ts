import type { ClientDefinitionOf, RegisteredClient, RequestStateOptions } from '@nkzw/fate';
import type { CheckedRequest, FateRoots, Request, RequestOptions, RequestResult } from '@nkzw/fate';
import {
  markRaw,
  nextTick,
  onScopeDispose,
  onServerPrefetch,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type ShallowRef,
} from 'vue';
import { getFateClientSource, useFateClient } from './context.ts';

type GeneratedFateClient = RegisteredClient<
  ReturnType<typeof import('vue-fate/client').createFateClient>
>;
export type Roots = [GeneratedFateClient] extends [never]
  ? FateRoots
  : ClientDefinitionOf<GeneratedFateClient> extends { roots: infer R extends FateRoots }
    ? R
    : FateRoots;

export type RequestResource<T> = {
  data: ShallowRef<T | null>;
  dispose: () => void;
  error: ShallowRef<unknown>;
  pending: ShallowRef<boolean>;
  ready: () => Promise<T>;
  refresh: () => Promise<T>;
};

const releaseDisposable = (dispose: (() => void) | null) => {
  if (dispose) {
    dispose();
  }
};

/**
 * Declares the data a component or screen needs and exposes it as a Vue resource.
 */
export function useRequest<const R extends Request, O extends FateRoots = Roots>(
  request: MaybeRefOrGetter<CheckedRequest<O, R>>,
  options?: RequestOptions & Pick<RequestStateOptions, 'retention'>,
): RequestResource<RequestResult<O, R>> {
  const clientSource = getFateClientSource(useFateClient());
  const data = shallowRef<RequestResult<O, R> | null>(null);
  const errorState = shallowRef<unknown>(null);
  const pending = shallowRef(false);
  let activeClient = clientSource.value;
  let disposed = false;
  let disposePreparation: (() => void) | undefined;
  let retainDispose: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  let token = 0;
  let currentPromise: Promise<RequestResult<O, R>> | null = null;

  const cleanupRequest = () => {
    releaseDisposable(unsubscribe);
    unsubscribe = null;
    releaseDisposable(retainDispose);
    retainDispose = null;
    disposePreparation?.();
  };

  const execute = (refresh = false) => {
    const currentToken = ++token;
    cleanupRequest();

    const client = clientSource.value;
    if (client !== activeClient) {
      activeClient = client;
      data.value = null;
    }
    const currentRequest = toValue(request);
    const observer = client.observeRequestForRender(currentRequest, null, false, options);
    const prepared = refresh
      ? {
          mode: 'network-only' as const,
          promise: client.request(currentRequest, { ...options, mode: 'network-only' }),
          requestKey: null,
        }
      : observer.prepare(options);
    const { mode, promise, requestKey } = prepared;
    const releasePreparation =
      requestKey !== null && mode !== 'cache-first'
        ? () => {
            if (disposePreparation === releasePreparation) {
              disposePreparation = undefined;
              client.releaseRequestKey(requestKey, mode, promise);
            }
          }
        : undefined;
    disposePreparation = releasePreparation;
    retainDispose = (
      requestKey === null
        ? client.retain(currentRequest, options)
        : client.retainRequestKey(requestKey, mode, options?.retention)
    ).dispose;
    pending.value = true;
    errorState.value = null;
    // Hydration renders synchronously, even when preparing a cached request returns a promise.
    let resolved = mode !== 'network-only' && observer.isComplete('resume');
    const updateResult = () => {
      if (!disposed && currentToken === token && resolved) {
        data.value = markRaw(observer.getSnapshot() as RequestResult<O, R>);
      }
    };
    unsubscribe = observer.subscribe(updateResult);
    updateResult();

    currentPromise = Promise.resolve(promise).then(
      (value) => {
        releasePreparation?.();
        if (!disposed && currentToken === token) {
          resolved = true;
          updateResult();
          pending.value = false;
        }
        return value as RequestResult<O, R>;
      },
      (error) => {
        releasePreparation?.();
        if (!disposed && currentToken === token) {
          errorState.value = error;
          pending.value = false;
        }
        throw error;
      },
    );
    void currentPromise.catch(() => {});

    return currentPromise;
  };

  const ready = () => currentPromise ?? execute();

  const stop = watch(
    () => {
      // Track provider changes, but only traverse the request for nested argument edits.
      void clientSource.value;
      return toValue(request);
    },
    () => {
      void execute();
    },
    {
      deep: true,
      immediate: true,
    },
  );

  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    stop();
    cleanupRequest();
  };

  onServerPrefetch(ready);
  onScopeDispose(dispose);

  return {
    data,
    dispose,
    error: errorState,
    pending,
    ready: () => nextTick(ready),
    refresh: () => execute(true),
  };
}
