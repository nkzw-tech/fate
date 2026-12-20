import {
  type FieldResult,
  type Deferred,
  type EntityId,
  type View,
  type ViewData,
  type ViewEntity,
  type ViewEntityName,
  type ViewRef,
  type ViewSelection,
  type ViewSnapshot,
  type ViewTag,
  isDeferred,
  resolveView,
} from '@nkzw/fate';
import {
  markRaw,
  nextTick,
  onScopeDispose,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type ShallowRef,
} from 'vue';
import { getFateClientSource, useFateClient } from './context.ts';
import { fulfilledThenable, isFulfilledThenable } from './thenable.ts';

type ViewEntityWithTypename<V extends View<any, any>> = ViewEntity<V> & {
  __typename: ViewEntityName<V>;
};

export type ViewResource<T> = ShallowRef<T> & {
  dispose: () => void;
  error: ShallowRef<unknown>;
  pending: ShallowRef<boolean>;
  ready: () => Promise<T>;
  refresh: () => Promise<T>;
};

const nullSnapshot = fulfilledThenable(null);
const undefinedSnapshot = fulfilledThenable(undefined);

/**
 * Resolves a reference against a view and subscribes to updates for that selection.
 */
export function useView<
  V extends View<any, any>,
  R extends ViewRef<ViewEntityName<V>> | null | undefined,
>(
  view: V,
  ref: MaybeRefOrGetter<Deferred<FieldResult<R>>>,
): ViewResource<
  FieldResult<ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | Extract<R, null | undefined>>
>;
export function useView<
  V extends View<any, any>,
  R extends ViewRef<ViewEntityName<V>> | null | undefined,
>(
  view: V,
  ref: MaybeRefOrGetter<R>,
): ViewResource<
  R extends null | undefined ? R : ViewData<ViewEntityWithTypename<V>, ViewSelection<V>>
>;
export function useView<
  V extends View<any, any>,
  R extends Deferred<ViewRef<ViewEntityName<V>> | null | undefined> | null | undefined,
>(
  view: V,
  ref: MaybeRefOrGetter<R>,
): ViewResource<
  R extends Deferred<infer Ref>
    ? ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | Extract<Ref, null | undefined>
    : R
>;
export function useView<V extends View<any, any>>(
  view: V,
  ref: MaybeRefOrGetter<
    | Deferred<ViewRef<ViewEntityName<V>> | null | undefined>
    | ViewRef<ViewEntityName<V>>
    | null
    | undefined
  >,
): ViewResource<ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | null | undefined>;
export function useView<V extends View<any, any>>(
  view: V,
  ref: MaybeRefOrGetter<
    | Deferred<FieldResult<ViewRef<ViewEntityName<V>> | null | undefined>>
    | Deferred<ViewRef<ViewEntityName<V>> | null | undefined>
    | ViewRef<ViewEntityName<V>>
    | null
    | undefined
  >,
): ViewResource<unknown> {
  const clientSource = getFateClientSource(useFateClient());
  const data = shallowRef<ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | null | undefined>(
    toValue(ref) === undefined ? undefined : null,
  );
  const errorState = shallowRef<unknown>(null);
  const pending = shallowRef(false);
  let disposed = false;
  let activeClient = clientSource.value;
  type NullableSnapshot = {
    coverage: ViewSnapshot<ViewEntity<V>, V[ViewTag]['select']>['coverage'];
    data: unknown;
  };
  let snapshot: NullableSnapshot | null = null;
  let token = 0;
  let currentPromise: Promise<
    ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | null | undefined
  > | null = null;
  const subscriptions = new Map<
    EntityId,
    { paths: ReadonlySet<string>; unsubscribe: () => void }
  >();

  const cleanupSubscriptions = (nextIds: ReadonlySet<EntityId> = new Set()) => {
    for (const [entityId, { unsubscribe }] of subscriptions) {
      if (!nextIds.has(entityId)) {
        unsubscribe();
        subscriptions.delete(entityId);
      }
    }
  };

  const updateSubscriptions = () => {
    if (!snapshot) {
      cleanupSubscriptions();
      return;
    }

    const coverage = new Map<EntityId, Set<string>>();
    for (const [entityId, paths] of snapshot.coverage) {
      const selected = coverage.get(entityId);
      if (selected) {
        for (const path of paths) {
          selected.add(path);
        }
      } else {
        coverage.set(entityId, new Set(paths));
      }
    }

    for (const [entityId, paths] of coverage) {
      const previous = subscriptions.get(entityId);
      if (
        !previous ||
        paths.size !== previous.paths.size ||
        [...paths].some((path) => !previous.paths.has(path))
      ) {
        previous?.unsubscribe();
        subscriptions.set(entityId, {
          paths,
          unsubscribe: activeClient.store.subscribe(entityId, paths, refresh),
        });
      }
    }

    cleanupSubscriptions(new Set(coverage.keys()));
  };

  const readViewSnapshot = (
    client: typeof activeClient,
    viewRef: ViewRef<ViewEntityName<V>>,
    coverage: ViewSnapshot<ViewEntity<V>, V[ViewTag]['select']>['coverage'] = [],
  ) => {
    const viewSnapshot = client.readView<ViewEntity<V>, V[ViewTag]['select'], V>(view, viewRef);
    const mergeCoverage = (
      value: ViewSnapshot<ViewEntity<V>, V[ViewTag]['select']>,
    ): ViewSnapshot<ViewEntity<V>, V[ViewTag]['select']> => ({
      ...value,
      coverage: coverage.length ? [...coverage, ...value.coverage] : value.coverage,
    });

    if (isFulfilledThenable(viewSnapshot)) {
      return coverage.length ? fulfilledThenable(mergeCoverage(viewSnapshot.value)) : viewSnapshot;
    }

    return Promise.resolve(viewSnapshot).then(mergeCoverage);
  };

  const getSnapshot = (): PromiseLike<NullableSnapshot | null | undefined> => {
    const client = activeClient;
    const currentRef = toValue(ref);
    if (currentRef == null) {
      return currentRef === undefined ? undefinedSnapshot : nullSnapshot;
    }

    if (!isDeferred(currentRef)) {
      return readViewSnapshot(client, currentRef as ViewRef<ViewEntityName<V>>);
    }

    type Ref = ViewRef<ViewEntityName<V>> | null | undefined;
    const deferredSnapshot = client.readDeferred(currentRef as Deferred<Ref | FieldResult<Ref>>);
    const resolve = ({
      coverage,
      data,
    }: Awaited<typeof deferredSnapshot>): PromiseLike<NullableSnapshot> => {
      const result = data && 'ok' in data ? data : undefined;
      if (result && !result.ok) {
        return fulfilledThenable({ coverage, data: result });
      }
      const resolved = data && 'ok' in data ? (data.ok ? data.value : null) : data;
      if (resolved == null) {
        return fulfilledThenable({ coverage, data });
      }
      const snapshot = readViewSnapshot(
        client,
        client.ref<ViewEntity<V>>(resolved.__typename, resolved.id, resolveView(view, resolved)),
        coverage,
      );
      if (!result) {
        return snapshot;
      }
      const wrap = (value: NullableSnapshot) => ({
        ...value,
        data: { ok: true, value: value.data },
      });
      return isFulfilledThenable(snapshot)
        ? fulfilledThenable(wrap(snapshot.value))
        : Promise.resolve(snapshot).then(wrap);
    };
    return isFulfilledThenable(deferredSnapshot)
      ? resolve(deferredSnapshot.value)
      : Promise.resolve(deferredSnapshot).then(resolve);
  };

  function refresh(): Promise<typeof data.value> {
    const currentToken = ++token;
    const nextClient = clientSource.value;
    if (nextClient !== activeClient) {
      cleanupSubscriptions();
      snapshot = null;
      activeClient = nextClient;
      data.value = null;
    }
    pending.value = true;
    errorState.value = null;

    let nextSnapshot: ReturnType<typeof getSnapshot>;
    try {
      nextSnapshot = getSnapshot();
    } catch (error) {
      nextSnapshot = Promise.reject(error);
    }
    const publish = (value: Awaited<typeof nextSnapshot>) => {
      if (!disposed && currentToken === token) {
        snapshot = value ?? null;
        updateSubscriptions();
        data.value = value?.data
          ? (markRaw(value.data) as typeof data.value)
          : value == null
            ? value
            : null;
        if (currentToken === token) {
          pending.value = false;
        }
      }
      return (value ? value.data : value) as typeof data.value;
    };
    if (isFulfilledThenable(nextSnapshot)) {
      const ready = Promise.resolve(
        (nextSnapshot.value ? nextSnapshot.value.data : nextSnapshot.value) as typeof data.value,
      );
      currentPromise = ready;
      publish(nextSnapshot.value);
      return ready;
    }
    currentPromise = Promise.resolve(nextSnapshot).then(
      // The selection may have changed before we could subscribe to its snapshot.
      (value) => (!disposed && currentToken === token ? refresh() : publish(value)),
      (error: unknown) => {
        if (!disposed && currentToken === token) {
          errorState.value = error;
          pending.value = false;
          snapshot = null;
          updateSubscriptions();
        }
        throw error;
      },
    );
    void currentPromise.catch(() => {});

    return currentPromise;
  }

  const ready = () => currentPromise ?? refresh();

  const stop = watch(
    () => [clientSource.value, toValue(ref)] as const,
    () => {
      void refresh();
    },
    {
      immediate: true,
    },
  );

  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    stop();
    cleanupSubscriptions();
  };

  onScopeDispose(dispose);

  return Object.assign(data, {
    dispose,
    error: errorState,
    pending,
    ready: () => (activeClient === clientSource.value ? ready() : nextTick(ready)),
    refresh,
  }) as ViewResource<ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | null | undefined>;
}
