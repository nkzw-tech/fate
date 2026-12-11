import type { Deferred } from '@nkzw/fate';
import { createConnectionReader, getListEntries, getListWindowKey } from '@nkzw/fate/list';
import { useCallback, useDeferredValue, useMemo, useSyncExternalStore } from 'react';
import { useFateClient, useHydrationReader } from './context.tsx';
import {
  useListViewInfo,
  type ConnectionItems,
  type ConnectionSelection,
  type ConnectionValue,
  type ResolvedConnection,
  type LoadMoreFn,
} from './listView.ts';
import { reuseHydratedSnapshot, sameData, useDeferredValueSnapshot } from './useViewSnapshots.ts';

/**
 * Subscribes to a connection field, returning the current items and pagination
 * helpers to load the next or previous page. Nullish connections return undefined items.
 */
export function useListView<
  C extends ConnectionValue | Deferred<ConnectionValue | null | undefined> | null | undefined,
>(
  selection: ConnectionSelection,
  connection: C,
): [ConnectionItems<ResolvedConnection<C>>, LoadMoreFn | null, LoadMoreFn | null] {
  const client = useFateClient();
  const hydrationReader = useHydrationReader(client);
  const resolvedConnection = useDeferredValueSnapshot<ConnectionValue | null | undefined>(
    connection,
  );
  const { metadata, nodeView } = useListViewInfo(selection, resolvedConnection);

  const identity = metadata
    ? `${metadata.key}|${metadata.windowKey ?? getListWindowKey(metadata.args)}`
    : '';
  const reader = useMemo(
    () => (metadata ? createConnectionReader(client, metadata) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, identity],
  );
  const subscribe = useCallback(
    (listener: () => void) => reader?.subscribe(listener) ?? (() => {}),
    [reader],
  );
  const readSnapshot = useCallback(() => reader?.getSnapshot(), [reader]);
  const { getServerSnapshot, getSnapshot } = useMemo(
    () =>
      reuseHydratedSnapshot(
        readSnapshot,
        hydrationReader && metadata
          ? createConnectionReader(hydrationReader, metadata).getSnapshot
          : readSnapshot,
        sameData,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readSnapshot, hydrationReader, identity],
  );

  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const snapshot = useMemo(() => ({ reader, state: current }), [reader, current]);
  const deferred = useDeferredValue(snapshot);
  // A deferred list can retain refs after their records have been removed.
  // Use the current items and cursors together in that case.
  const stale = deferred.state !== current && deferred.state;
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
    if (metadata && listState) {
      return getListEntries(listState).map(({ cursor, id }) => ({
        cursor,
        node: client.rootListRef(id, nodeView),
      }));
    }

    return resolvedConnection?.items;
  }, [client, resolvedConnection?.items, listState, metadata, nodeView]);

  const loadNext = useMemo(
    () => (reader && hasNext && nextCursor ? () => reader.load(nodeView, 'forward') : null),
    [reader, hasNext, nextCursor, nodeView],
  );
  const loadPrevious = useMemo(
    () =>
      reader && hasPrevious && previousCursor ? () => reader.load(nodeView, 'backward') : null,
    [reader, hasPrevious, previousCursor, nodeView],
  );

  return [items as ConnectionItems<ResolvedConnection<C>>, loadNext, loadPrevious];
}
