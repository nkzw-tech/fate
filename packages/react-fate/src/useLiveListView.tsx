import {
  type ListInput,
  type ConnectionItems,
  type ConnectionInput,
  connectionValue,
} from '@nkzw/fate/list';
import { useEffect, useEffectEvent } from 'react';
import { useFateClient } from './context.tsx';
import { useListViewInfo, type ConnectionSelection, type LoadMoreFn } from './listView.ts';
import { useListView } from './useListView.tsx';
import { useDeferredValueSnapshot } from './useViewSnapshots.ts';

/**
 * Subscribes to a connection field, returning live-updating items and pagination
 * helpers to load the next or previous page. Nullish connections return undefined items.
 */
export function useLiveListView<C extends ListInput>(
  selection: ConnectionSelection,
  connection: C,
): [ConnectionItems<C>, LoadMoreFn | null, LoadMoreFn | null] {
  const client = useFateClient();
  const input = useDeferredValueSnapshot<ConnectionInput>(connection);
  const resolvedConnection = connectionValue(input);
  const { metadata, nodeView } = useListViewInfo(selection, resolvedConnection);

  const subscribeLiveListView = useEffectEvent(() => {
    if (!metadata) {
      return;
    }

    return client.subscribeLiveListView(nodeView, metadata);
  });

  useEffect(() => subscribeLiveListView(), [client, metadata?.key, metadata?.windowKey, nodeView]);

  return useListView(selection, input) as [
    ConnectionItems<C>,
    LoadMoreFn | null,
    LoadMoreFn | null,
  ];
}
