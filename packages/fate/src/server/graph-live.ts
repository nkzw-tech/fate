import { liveRegistered, liveScoped } from '../httpTransport.ts';
import { createLiveSelection } from '../liveSelection.ts';
import { liveConnectionTopic } from '../liveTopics.ts';
import {
  FateRequestError,
  type FateLiveSubscribeOperation,
  type FateLiveConnectionSubscribeOperation,
} from '../protocol.ts';
import { abortable } from '../read-control.ts';
import { graphSelection, graphTransport, projectGraphRow } from './graph-read.ts';
import { getBinding, type Binding, type BoundSource } from './graph.ts';
import type { LiveQueueItem, LiveServerSubscription } from './live-scheduler.ts';

export type GraphStreams = Map<Binding, ReturnType<typeof graphTransport>>;

// One upstream stream per downstream session and graph. Feed owner-resolved
// payloads back through the host's ordering and backpressure queues.
export async function subscribeGraph(
  connection: { ctx: unknown; hops?: number; streams?: GraphStreams },
  operation: FateLiveSubscribeOperation | FateLiveConnectionSubscribeOperation,
  source: BoundSource,
  subscription: LiveServerSubscription,
  enqueue: (item: LiveQueueItem) => void,
  maxPageSize: number | undefined,
  fieldErrors: boolean,
  scopedOnly: boolean,
  reconnect: () => void,
) {
  const { id, select, type } = operation;
  const { selectionArgs, tree } = graphSelection(
    source.view,
    select,
    operation.selectionArgs,
    maxPageSize,
  );
  const binding = getBinding(source)!;
  const streams: GraphStreams = (connection.streams ??= new Map());
  let client = streams.get(binding);
  if (!client) {
    client = graphTransport(binding, connection.ctx, connection.hops ?? 0, true);
    streams.set(binding, client);
  }
  const { promise, reject, resolve } = Promise.withResolvers<void>();
  let admitted = false;
  const handlers = {
    fieldErrors: fieldErrors && operation.fieldErrors,
    [liveRegistered]() {
      admitted = true;
      resolve();
    },
    [liveScoped]: scopedOnly,
    onClose() {
      if (admitted) {
        reconnect();
      }
    },
    onError(cause: unknown) {
      const error = new FateRequestError(
        cause instanceof FateRequestError ? cause.code : 'INTERNAL_ERROR',
        'Graph subscription failed.',
      );
      if (!admitted) {
        reject(error);
      } else {
        enqueue({ error, kind: 'error', operation, subscription });
      }
    },
    // Only the downstream client can reconcile a gap with newer writes or
    // overlapping list events. Re-admit it and signal a missed snapshot.
    async onRecover() {
      reconnect();
    },
  };
  if (operation.kind === 'subscribe') {
    const entityId = operation.entityId;
    const filter = createLiveSelection(select);
    subscription.unsubscribe = client.subscribeById!(type, entityId, select, selectionArgs, {
      ...handlers,
      onData(row, changed, errors) {
        const paths = filter(changed);
        if (paths?.length === 0) {
          return;
        }
        const data = projectGraphRow(
          row,
          paths ? graphSelection(source.view, paths).tree : tree,
          source.view,
        );
        if (String(data.id) !== String(entityId)) {
          throw new Error('fate: Wrong graph entity.');
        }
        enqueue({
          event: { id: entityId, type: 'update' },
          filter,
          kind: 'entity',
          operation,
          relayed: {
            event: { data, fieldErrors: errors, select: paths ?? undefined },
            id,
            kind: 'next',
          },
          source,
          subscription,
        });
      },
      onDelete(deleted, revision) {
        if (String(deleted) !== String(entityId)) {
          throw new Error('fate: Wrong graph entity.');
        }
        enqueue({
          event: { id: entityId, type: 'delete' },
          filter,
          kind: 'entity',
          operation,
          relayed: { event: { delete: true, id: entityId, revision }, id, kind: 'next' },
          source,
          subscription,
        });
      },
    });
  } else {
    const { args, procedure } = operation;
    subscription.topic = liveConnectionTopic(procedure, args);
    subscription.unsubscribe = client.subscribeConnection!(
      procedure,
      type,
      args,
      select,
      selectionArgs,
      {
        ...handlers,
        onEvent(event) {
          if (event.type !== 'invalidate' && event.nodeType !== type) {
            throw new Error('fate: Wrong graph list member.');
          }
          let key: string | number | undefined;
          if ('edge' in event) {
            const node = projectGraphRow(event.edge.node, tree, source.view);
            key = node.id as string | number;
            event = {
              edge: { cursor: event.edge.cursor, node },
              fieldErrors: event.fieldErrors,
              nodeType: type,
              targetCursor: event.targetCursor,
              type: event.type,
            };
          } else if (event.type === 'deleteEdge') {
            key = event.id;
            event = { id: key, nodeType: type, type: 'deleteEdge' };
          } else {
            event = { type: 'invalidate' };
          }
          enqueue({
            event: { id: key, nodeType: type, type: event.type },
            kind: 'connection',
            operation,
            relayed: { event, id, kind: 'connection' },
            subscription,
          });
        },
      },
    );
  }
  await abortable(
    promise,
    AbortSignal.any([subscription.controller.signal, AbortSignal.timeout(30_000)]),
  );
}
