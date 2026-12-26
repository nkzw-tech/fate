import type { ListInput } from '@nkzw/fate/list';
import { computed, onScopeDispose, watch, type MaybeRefOrGetter } from 'vue';
import { getFateClientSource, onLiveMount, useFateClient } from './context.ts';
import { getConnectionMetadata, getNodeView, type ConnectionSelection } from './listView.ts';
import { useListViewResource, type ListViewState } from './useListView.ts';

/**
 * Subscribes to a connection field, returning live-updating items and pagination helpers.
 */
export function useLiveListView<C extends ListInput>(
  selection: ConnectionSelection,
  connection: MaybeRefOrGetter<C>,
): ListViewState<C> {
  const clientSource = getFateClientSource(useFateClient());
  const { resolvedConnection, resource: listResource } = useListViewResource(selection, connection);
  const metadata = computed(() => getConnectionMetadata(resolvedConnection.value));
  const disposeResource = listResource.dispose;
  const nodeView = computed(() => getNodeView(selection, metadata.value));
  let liveUnsubscribe: (() => void) | undefined;
  let disposed = false;

  let stop: (() => void) | undefined;
  onLiveMount(() => {
    if (disposed) {
      return;
    }
    stop = watch(
      [
        clientSource,
        nodeView,
        () => metadata.value?.key,
        () => metadata.value?.windowKey,
        () => metadata.value?.live?.append,
        () => metadata.value?.live?.prepend,
      ],
      ([client]) => {
        liveUnsubscribe?.();
        liveUnsubscribe = undefined;
        if (metadata.value) {
          try {
            liveUnsubscribe = client.subscribeLiveListView(nodeView.value, metadata.value);
          } catch (error) {
            listResource.error.value = error;
            listResource.pending.value = false;
          }
        }
      },
      { immediate: true },
    );
  });

  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    stop?.();
    liveUnsubscribe?.();
    disposeResource();
  };

  onScopeDispose(dispose);

  return Object.assign(listResource, { dispose });
}
