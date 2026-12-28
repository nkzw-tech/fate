import { liveRegistered, liveScope } from '../httpTransport.ts';
import { createLiveSelection } from '../liveSelection.ts';
import { liveConnectionTopic } from '../liveTopics.ts';
import {
  FateRequestError,
  type FateLiveSubscribeOperation,
  type FateLiveConnectionSubscribeOperation,
} from '../protocol.ts';
import { abortable } from '../read-control.ts';
import { graphHeaders, graphSelection, graphTransport, projectGraphRow } from './graph-read.ts';
import { graphLive, getBinding, type Binding, type BoundSource } from './graph.ts';
import type { LiveQueueItem, LiveServerSubscription } from './live-scheduler.ts';
import { parseLiveTopic, type LiveTopic } from './live-topic.ts';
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
  ownerId: string | undefined,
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
    [liveScope]: { ownerScope: ownerId ?? false, scopedOnly },
    onClose() {
      if (admitted) {
        reconnect();
      }
    },
    onError(cause: unknown) {
      const error = new FateRequestError(
        cause instanceof FateRequestError ? cause.code : 'INTERNAL_ERROR',
        'Graph subscription failed.',
        cause instanceof FateRequestError ? { status: cause.status } : undefined,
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

// Void owns the connection and its resume cursors. No session or subscription
// map lives on the host, so a control POST can reach a different worker.
export async function forwardGraphStream(
  request: Request,
  {
    body,
    check,
    ctx,
    hops,
    nested,
    owner,
    owners,
    session,
    sources,
  }: {
    body: unknown;
    check: (topic: LiveTopic) => Promise<boolean>;
    ctx: unknown;
    hops: number;
    nested: Map<string, string>;
    owner: Binding;
    owners: ReadonlySet<string> | undefined;
    session: { expiresAt: number; signal?: AbortSignal | undefined } | undefined;
    sources: Map<string, BoundSource>;
  },
) {
  if (typeof owner.live !== 'function') {
    throw new Error('fate: Missing graph stream forwarder.');
  }
  const headers = graphHeaders(hops);
  const signal =
    session && request.method === 'GET'
      ? AbortSignal.any([
          request.signal,
          AbortSignal.timeout(Math.min(2_147_483_647, Math.max(0, session.expiresAt - Date.now()))),
          ...(session.signal ? [session.signal] : []),
        ])
      : request.signal;
  const response = await owner.live(request, {
    async authorize(topic) {
      const target = parseLiveTopic(topic, owners);
      if (target) {
        const type = target.kind === 'entity' ? target.type : nested.get(target.procedure);
        const source = type && sources.get(type);
        if (source && getBinding(source) === owner && graphLive(source) === 'void') {
          try {
            if (await check(target)) {
              return;
            }
          } catch {
            return new Response(null, { status: 503 });
          }
        }
      }
      return new Response('FATE_LIVE_FORBIDDEN', { status: 403 });
    },
    body,
    fetch(input) {
      signal.throwIfAborted();
      const url = new URL('https://fate.invalid/fate-live');
      url.search = new URL(input.url).search;
      const forwarded = new Request(url, {
        body: input.body,
        headers: input.headers,
        method: input.method,
        signal,
        ...(input.body && { duplex: 'half' }),
      });
      forwarded.headers.set('x-fate-hops', headers['x-fate-hops']);
      return owner.fetch(forwarded, ctx);
    },
    maxOperationsPerControlRequest: owner.maxOperations,
  });
  if (request.method !== 'GET') {
    return response;
  }
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'text/event-stream') {
    await response.body?.cancel();
    return new Response(null, { status: response.ok ? 502 : response.status });
  }
  // In-process bindings may return a stream that ignores the request signal.
  const stream =
    session && response.body
      ? response.body.pipeThrough(new TransformStream(), { signal })
      : response.body;
  return new Response(stream, {
    headers: { 'cache-control': 'no-store', 'content-type': 'text/event-stream' },
  });
}
