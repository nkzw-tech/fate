import { type Deferred, type DeferredSnapshot, isDeferred } from '@nkzw/fate';
import {
  type ListInput,
  type ConnectionItems,
  type ConnectionInput,
  connectionValue,
  connectionItems,
  type ConnectionValue,
  createConnectionReader,
  getListEntries,
  getConnectionReaderKey,
  hasRowBoundary,
  pendingConnectionItems,
} from '@nkzw/fate/list';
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
import {
  getConnectionMetadata,
  getNodeView,
  type ConnectionSelection,
  type LoadMoreFn,
} from './listView.ts';
import { isFulfilledThenable } from './thenable.ts';

const initialItems = <C extends ListInput>(value: C): ConnectionItems<C> =>
  (isDeferred(value)
    ? pendingConnectionItems(value)
    : connectionItems(value, connectionValue(value)?.items)) as ConnectionItems<C>;

export type ListViewState<C> = [
  ShallowRef<ConnectionItems<C>>,
  ShallowRef<LoadMoreFn | null>,
  ShallowRef<LoadMoreFn | null>,
] & {
  dispose: () => void;
  error: ShallowRef<unknown>;
  pending: ShallowRef<boolean>;
  ready: () => Promise<ConnectionItems<C>>;
  refresh: () => Promise<ConnectionItems<C>>;
};

/**
 * Subscribes to a connection field, returning the current items and pagination helpers.
 */
export function useListView<C extends ListInput>(
  selection: ConnectionSelection,
  connection: MaybeRefOrGetter<C>,
): ListViewState<C> {
  return useListViewResource(selection, connection).resource;
}

/** @internal Shares the resolved connection with the live list wrapper. */
export function useListViewResource<C extends ListInput>(
  selection: ConnectionSelection,
  connection: MaybeRefOrGetter<C>,
) {
  const clientSource = getFateClientSource(useFateClient());
  let input: ConnectionInput;
  const items = shallowRef<ConnectionItems<C>>(initialItems(toValue(connection)));
  const loadNext = shallowRef<LoadMoreFn | null>(null);
  const loadPrevious = shallowRef<LoadMoreFn | null>(null);
  const errorState = shallowRef<unknown>(null);
  const pending = shallowRef(false);
  const nodeView = getNodeView(selection);
  let activeClient = clientSource.value;
  const resolvedConnection = shallowRef<ConnectionValue | null | undefined>();
  let disposed = false;
  let listUnsubscribe: (() => void) | null = null;
  let deferredSubscriptions: Array<() => void> = [];
  let reader: ReturnType<typeof createConnectionReader> | null = null;
  let readerIdentity = '';
  let token = 0;
  let currentPromise: Promise<ConnectionItems<C>> | null = null;

  const cleanupListSubscription = () => {
    if (listUnsubscribe) {
      listUnsubscribe();
      listUnsubscribe = null;
    }
  };

  const setLoadMore = () => {
    const pagination = reader?.getSnapshot()?.pagination ?? resolvedConnection.value?.pagination;
    const currentReader = reader;
    loadNext.value =
      currentReader && pagination?.hasNext && pagination.nextCursor
        ? () => currentReader.load(nodeView, 'forward')
        : null;
    loadPrevious.value =
      currentReader && pagination?.hasPrevious && pagination.previousCursor
        ? () => currentReader.load(nodeView, 'backward')
        : null;
  };

  const updateItemsFromStore = () => {
    const metadata = getConnectionMetadata(resolvedConnection.value);
    const listState = reader?.getSnapshot();

    const current =
      metadata && listState
        ? (listState.rows ??
          getListEntries(listState).map(({ cursor, id }) => ({
            cursor,
            node: activeClient.rootListRef(id, nodeView),
          })))
        : resolvedConnection.value?.items;
    items.value = connectionItems(
      input,
      current ? markRaw(current) : undefined,
    ) as ConnectionItems<C>;

    setLoadMore();
  };

  const updateListSubscription = () => {
    cleanupListSubscription();
    const metadata = getConnectionMetadata(resolvedConnection.value);
    const identity = getConnectionReaderKey(metadata);
    if (identity !== readerIdentity || !reader) {
      reader = metadata
        ? createConnectionReader(
            activeClient,
            metadata,
            hasRowBoundary(selection) ? nodeView : undefined,
          )
        : null;
      readerIdentity = identity;
    }
    listUnsubscribe = reader?.subscribe(updateItemsFromStore) ?? null;
  };

  const cleanupDeferredSubscriptions = () => {
    deferredSubscriptions.forEach((unsubscribe) => unsubscribe());
    deferredSubscriptions = [];
  };

  const refresh = () => {
    const currentToken = ++token;
    const nextClient = clientSource.value;
    const clientChanged = nextClient !== activeClient;
    if (clientChanged) {
      cleanupListSubscription();
      cleanupDeferredSubscriptions();
      activeClient = nextClient;
      resolvedConnection.value = undefined;
      reader = null;
      readerIdentity = '';
    }
    pending.value = true;
    errorState.value = null;

    const publish = (
      value: ConnectionInput,
      coverage: DeferredSnapshot<unknown>['coverage'] = [],
    ) => {
      if (!disposed && currentToken === token) {
        cleanupDeferredSubscriptions();
        deferredSubscriptions = coverage.map(([id, paths]) =>
          nextClient.store.subscribe(id, paths, () => {
            queueMicrotask(() => {
              if (!disposed && token === currentToken) {
                void refresh();
              }
            });
          }),
        );
        input = value;
        resolvedConnection.value = connectionValue(value);
        pending.value = false;
        updateListSubscription();
        updateItemsFromStore();
      }
      return items.value;
    };
    const fail = (error: unknown) => {
      if (!disposed && currentToken === token) {
        resolvedConnection.value = null;
        errorState.value = error;
        pending.value = false;
        cleanupListSubscription();
      }
      throw error;
    };

    const resolve = async () => {
      const value = toValue(connection);
      if (!isDeferred(value)) {
        return publish(value as ConnectionInput);
      }
      if (clientChanged) {
        input = undefined;
        items.value = initialItems<C>(value);
        setLoadMore();
      }
      const read = nextClient.readDeferred(value as Deferred<ConnectionInput>);
      const snapshot = isFulfilledThenable(read) ? read.value : await read;
      return publish(snapshot.data, snapshot.coverage);
    };
    currentPromise = resolve().catch(fail);
    void currentPromise.catch(() => {});

    return currentPromise;
  };

  const ready = () => currentPromise ?? refresh();

  const stop = watch(
    () => [clientSource.value, toValue(connection)] as const,
    () => {
      cleanupDeferredSubscriptions();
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
    cleanupDeferredSubscriptions();
    cleanupListSubscription();
  };

  onScopeDispose(dispose);

  const resource = Object.assign([items, loadNext, loadPrevious], {
    dispose,
    error: errorState,
    pending,
    ready: () => (activeClient === clientSource.value ? ready() : nextTick(ready)),
    refresh,
  }) as ListViewState<C>;
  return { resolvedConnection, resource };
}
