import {
  type ListInput,
  type ConnectionItems,
  type ConnectionInput,
  connectionValue,
  connectionItems,
  createConnectionReader,
  getListEntries,
  getConnectionReaderKey,
  hasRowBoundary,
} from '@nkzw/fate/list';
import { useCallback, useDeferredValue, useMemo, useSyncExternalStore } from 'react';
import { useFateClient, useHydrationReader } from './context.tsx';
import { useListViewInfo, type ConnectionSelection, type LoadMoreFn } from './listView.ts';
import { useDeferredValueSnapshot } from './useViewSnapshots.ts';

/**
 * Subscribes to a connection field, returning the current items and pagination
 * helpers to load the next or previous page. Nullish connections return undefined items.
 */
export function useListView<C extends ListInput>(
  selection: ConnectionSelection,
  connection: C,
): [ConnectionItems<C>, LoadMoreFn | null, LoadMoreFn | null] {
  const client = useFateClient();
  const hydrationReader = useHydrationReader(client);
  const input = useDeferredValueSnapshot<ConnectionInput>(connection);
  const resolvedConnection = connectionValue(input);
  const { metadata, nodeView } = useListViewInfo(selection, resolvedConnection);

  const identity = getConnectionReaderKey(metadata);
  const rowView = hasRowBoundary(selection) ? nodeView : undefined;
  const reader = useMemo(
    () => (metadata ? createConnectionReader(client, metadata, rowView) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, identity, rowView],
  );
  const subscribe = useCallback(
    (listener: () => void) => reader?.subscribe(listener) ?? (() => {}),
    [reader],
  );
  const getSnapshot = useCallback(() => reader?.getSnapshot(), [reader]);
  const getServerSnapshot = useMemo(
    () =>
      hydrationReader && metadata
        ? createConnectionReader(hydrationReader, metadata, rowView).getSnapshot
        : getSnapshot,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [getSnapshot, hydrationReader, identity, rowView],
  );
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const snapshot = useMemo(() => ({ reader, state: current }), [reader, current]);
  const deferred = useDeferredValue(snapshot);
  // A deferred list can retain refs after their records have been removed.
  // Use the current items and cursors together in that case.
  const stale = deferred.state !== snapshot.state && deferred.state;
  const listState =
    deferred.reader !== reader ||
    (stale &&
      [stale.ids, stale.pendingBeforeIds, stale.pendingAfterIds].some((ids) =>
        ids?.some((id) => !client.store.read(id)),
      ))
      ? current
      : deferred.state;
  const pagination = listState?.pagination ?? resolvedConnection?.pagination;
  const hasNext = Boolean(pagination?.hasNext);
  const hasPrevious = Boolean(pagination?.hasPrevious);
  const nextCursor = pagination?.nextCursor;
  const previousCursor = pagination?.previousCursor;

  const items = useMemo(() => {
    const current =
      metadata && listState
        ? (listState.rows ??
          getListEntries(listState).map(({ cursor, id }) => ({
            cursor,
            node: client.rootListRef(id, nodeView),
          })))
        : resolvedConnection?.items;
    return connectionItems(input, current);
  }, [client, input, resolvedConnection?.items, listState, metadata, nodeView]);

  const loadNext = useMemo(
    () => (reader && hasNext && nextCursor ? () => reader.load(nodeView, 'forward') : null),
    [reader, hasNext, nextCursor, nodeView],
  );
  const loadPrevious = useMemo(
    () =>
      reader && hasPrevious && previousCursor ? () => reader.load(nodeView, 'backward') : null,
    [reader, hasPrevious, previousCursor, nodeView],
  );

  return [items as ConnectionItems<C>, loadNext, loadPrevious];
}
