import type {
  FieldResult,
  Deferred,
  EntityId,
  View,
  ViewData,
  ViewEntity,
  ViewEntityName,
  ViewRef,
  ViewSelection,
} from '@nkzw/fate';
import {
  computed,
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
import { readViewSnapshot, type Snapshot } from './readViewSnapshot.ts';
import { isFulfilledThenable } from './thenable.ts';

type ViewEntityWithTypename<V extends View<any, any>> = ViewEntity<V> & {
  __typename: ViewEntityName<V>;
};

/** A reactive view result that tracks changes to the selected fields until disposed. */
export type ViewResource<T> = ShallowRef<T> & {
  dispose: () => void;
  error: ShallowRef<unknown>;
  pending: ShallowRef<boolean>;
  ready: () => Promise<T>;
  refresh: () => Promise<T>;
};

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
  // Cache writes refresh the snapshot. Only reactive input changes should rebuild refs.
  const source = typeof ref === 'function' ? computed(ref) : ref;
  let activeRef = toValue(source);
  const data = shallowRef<ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | null | undefined>(
    activeRef === undefined ? undefined : null,
  );
  const errorState = shallowRef<unknown>(null);
  const pending = shallowRef(false);
  let disposed = false;
  let activeClient = clientSource.value;
  let snapshot: Snapshot | undefined;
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

  function refresh(): Promise<typeof data.value> {
    const currentToken = ++token;
    const nextClient = clientSource.value;
    if (nextClient !== activeClient) {
      cleanupSubscriptions();
      snapshot = undefined;
      activeClient = nextClient;
      data.value = null;
    }
    pending.value = true;
    errorState.value = null;

    let nextSnapshot: PromiseLike<Snapshot>;
    try {
      const currentRef = toValue(source);
      if (currentRef !== activeRef) {
        activeRef = currentRef;
        snapshot = undefined;
      }
      nextSnapshot = readViewSnapshot(activeClient, view, currentRef, snapshot);
    } catch (error) {
      nextSnapshot = Promise.reject(error);
    }
    const publish = (value: Awaited<typeof nextSnapshot>) => {
      if (!disposed && currentToken === token) {
        if (snapshot !== value) {
          snapshot = value;
          updateSubscriptions();
        }
        data.value = (value.data ? markRaw(value.data) : value.data) as typeof data.value;
        if (currentToken === token) {
          pending.value = false;
        }
      }
      return value.data as typeof data.value;
    };
    if (isFulfilledThenable(nextSnapshot)) {
      const ready = Promise.resolve(nextSnapshot.value.data as typeof data.value);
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
          snapshot = undefined;
          updateSubscriptions();
        }
        throw error;
      },
    );
    void currentPromise.catch(() => {});

    return currentPromise;
  }

  const stop = watch(
    () => [clientSource.value, toValue(source)] as const,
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
    ready: () => nextTick(() => currentPromise ?? refresh()),
    refresh,
  }) as ViewResource<ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | null | undefined>;
}
