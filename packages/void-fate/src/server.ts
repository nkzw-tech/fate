import { AsyncLocalStorage } from 'node:async_hooks';
import {
  createFateFetchHandler,
  type createLiveEventBus,
  FateRequestError,
  type FateServer,
  type LiveConnectionEventType,
  type LiveEventBus,
  type LiveEventType,
  liveConnectionTopic,
  liveEntityTopic,
  liveGlobalConnectionTopic,
  liveOwnerTopic,
} from '@nkzw/fate/server';
import { defineHandler, type CloudContext } from 'void';
import type { LiveSubscribeHookContext } from 'void/live';

type VoidEnv = Record<string, unknown>;
type MaybePromiseLike = PromiseLike<unknown>;

type VoidPublisher = {
  publish(
    topic: string,
    data: unknown,
    options?: { eventId?: string; type?: string },
  ): Promise<void>;
};

/** The stream interface a Void route uses to connect clients and manage subscriptions. */
export type VoidFateLiveStream = {
  connect(context: unknown, options?: unknown): Promise<Response>;
  control(context: unknown, options?: unknown): Promise<Response>;
  withEnv(env: unknown): VoidPublisher;
};

type FateLiveContext = {
  env: VoidEnv;
  pending: Array<Promise<void>>;
  stream: VoidFateLiveStream;
};

type EdgeOptions = { cursor?: string; eventId?: string };
type UpdateOptions = { changed?: ReadonlyArray<string>; eventId?: string };

type EntityPayload = Readonly<{
  changed?: ReadonlyArray<string>;
  id: string | number;
  revision?: number;
}>;

type ConnectionPayload = Readonly<{
  changed?: ReadonlyArray<string>;
  cursor?: string;
  id?: string | number;
  nodeType?: string;
  targetCursor?: string;
}>;

/** Reserved options for the Void live publisher. No configuration is required. */
export type VoidFateLiveOptions = Record<string, never>;

/** Selects the Void stream used by a fate route. */
export type VoidFateRouteOptions = {
  stream: VoidFateLiveStream;
};

/** Publishes live events and lets you supply a context outside a Void route. */
export type VoidFateLive = Readonly<{
  live: LiveEventBus;
  withContext: <T>(context: Omit<FateLiveContext, 'pending'>, callback: () => T) => T;
}>;

/** The default URL path for fate operations in Void. */
export const defaultVoidFateRpcPath = '/fate';
/** The default URL path for Void live connections. */
export const defaultVoidFateLivePath = '/fate-live';

const isPromiseLike = (value: unknown): value is MaybePromiseLike =>
  (typeof value === 'object' || typeof value === 'function') &&
  value !== null &&
  typeof (value as { then?: unknown }).then === 'function';

// Topics broadcast to multiple subscribers. Send metadata so each client
// fetches records with its own authorization.
function createPublisher<T>(
  publish: (
    topic: string,
    data: EntityPayload | ConnectionPayload,
    options: { eventId?: string; type: LiveConnectionEventType | LiveEventType },
  ) => T,
) {
  const publishEntity = (
    type: string,
    id: string | number,
    options: UpdateOptions & { revision?: number; type?: LiveEventType } = {},
  ) =>
    publish(
      liveEntityTopic(type, id),
      {
        changed: options.changed,
        id,
        revision: options.revision,
      },
      {
        eventId: options.eventId,
        type: options.type ?? 'update',
      },
    );

  const publishConnection = (
    procedure: string,
    args: Record<string, unknown> | undefined,
    type: LiveConnectionEventType,
    options: ConnectionPayload & { eventId?: string } = {},
  ) => {
    const topic = args
      ? liveConnectionTopic(procedure, args)
      : liveGlobalConnectionTopic(procedure);

    // A broadcast cannot establish membership. Don't disclose a row ID on it.
    if (type === 'updateNode' && typeof args?.id !== 'string' && typeof args?.id !== 'number') {
      return publish(topic, {}, { eventId: options.eventId, type: 'invalidate' });
    }
    return publish(
      topic,
      {
        ...(options.changed && { changed: options.changed }),
        cursor: options.cursor,
        id: options.id,
        nodeType: options.nodeType,
        targetCursor: options.targetCursor,
      },
      { eventId: options.eventId, type },
    );
  };

  return {
    connection(procedure, args?) {
      return {
        appendEdge(nodeType, id, options?: EdgeOptions) {
          return publishConnection(procedure, args, 'appendEdge', { ...options, id, nodeType });
        },
        appendNode(nodeType, id, options?: EdgeOptions) {
          return publishConnection(procedure, args, 'appendNode', { ...options, id, nodeType });
        },
        deleteEdge(nodeType, id, options?) {
          return publishConnection(procedure, args, 'deleteEdge', { ...options, id, nodeType });
        },
        emit(type, options?: ConnectionPayload & { eventId?: string }) {
          if (
            options &&
            options.id === undefined &&
            'node' in options &&
            options.node !== undefined
          ) {
            return publishConnection(procedure, args, 'invalidate', { eventId: options.eventId });
          }
          return publishConnection(procedure, args, type, options);
        },
        insertEdgeAfter(nodeType, id, targetCursor, options?: EdgeOptions) {
          return publishConnection(procedure, args, 'insertEdgeAfter', {
            ...options,
            id,
            nodeType,
            targetCursor,
          });
        },
        insertEdgeBefore(nodeType, id, targetCursor, options?: EdgeOptions) {
          return publishConnection(procedure, args, 'insertEdgeBefore', {
            ...options,
            id,
            nodeType,
            targetCursor,
          });
        },
        invalidate(options?) {
          return publishConnection(procedure, args, 'invalidate', options);
        },
        prependEdge(nodeType, id, options?: EdgeOptions) {
          return publishConnection(procedure, args, 'prependEdge', { ...options, id, nodeType });
        },
        prependNode(nodeType, id, options?: EdgeOptions) {
          return publishConnection(procedure, args, 'prependNode', { ...options, id, nodeType });
        },
        updateNode(nodeType, id, options?: UpdateOptions) {
          return publishConnection(procedure, args, 'updateNode', { ...options, id, nodeType });
        },
      };
    },
    delete(type, id, options?: Parameters<LiveEventBus['delete']>[2]) {
      return publishEntity(type, id, { ...options, type: 'delete' });
    },
    emit: publishEntity,
    invalidateOwner(procedure, id, options?: { eventId?: string }) {
      return publish(
        liveOwnerTopic(procedure, id),
        {},
        { eventId: options?.eventId, type: 'invalidate' },
      );
    },
    update(type, id, options?: UpdateOptions) {
      return publishEntity(type, id, { ...options, type: 'update' });
    },
  } satisfies Pick<LiveEventBus, 'connection' | 'delete' | 'emit' | 'invalidateOwner' | 'update'>;
}

/** Await live updates from webhooks, jobs and other code outside the fate route. */
export function createVoidFatePublisher(stream: VoidPublisher) {
  return createPublisher(async (topic, data, options) => stream.publish(topic, data, options));
}

/** Creates a live event publisher that uses the current Void request context. */
export function createVoidFateLive(
  _options: VoidFateLiveOptions = {},
): Omit<VoidFateLive, 'live'> & { readonly live: ReturnType<typeof createLiveEventBus> } {
  const contextStore = new AsyncLocalStorage<FateLiveContext>();
  let reportedMissingContext = false;
  const publisher = createPublisher((topic, data, options) => {
    const context = contextStore.getStore();
    if (!context) {
      if (!reportedMissingContext) {
        reportedMissingContext = true;
        // eslint-disable-next-line no-console -- A missing context must be visible without failing a completed write.
        console.error(
          'void-fate: Dropped a live update outside a fate route. Use createVoidFatePublisher(stream) or withContext().',
        );
      }
      return;
    }

    // Delivery is best-effort after a write, including streams that throw
    // before returning a promise.
    try {
      const promise = context.stream
        .withEnv(context.env)
        .publish(topic, data, options)
        .catch(() => undefined);
      context.pending.push(promise);
    } catch {
      return;
    }
  });

  const withContext: VoidFateLive['withContext'] = (context, callback) =>
    contextStore.run({ ...context, pending: [] }, () => {
      const liveContext = contextStore.getStore()!;
      const result = callback();

      if (isPromiseLike(result) || liveContext.pending.length > 0) {
        return Promise.resolve(result).then(async (value) => {
          if (liveContext.pending.length > 0) {
            await Promise.allSettled(liveContext.pending);
          }
          return value;
        }) as ReturnType<typeof callback>;
      }

      return result;
    });

  return {
    live: {
      ...publisher,
      subscribe() {
        throw new Error('void-fate: direct live subscriptions are handled by void/live.');
      },
      subscribeConnection() {
        throw new Error('void-fate: direct live subscriptions are handled by void/live.');
      },
    },
    withContext,
  };
}

/**
 * Creates Void route handlers for a native fate server.
 *
 * @example
 * export const { GET, POST } = defineVoidFateRoute(server, live, { stream });
 */
export function defineVoidFateRoute<AdapterContext>(
  server: FateServer<unknown, AdapterContext>,
  live: VoidFateLive,
  options: VoidFateRouteOptions,
) {
  const handleFate = createFateFetchHandler(server);
  const handle = (context: { env: VoidEnv; req: { raw: Request } }) =>
    live.withContext({ env: context.env, stream: options.stream }, () =>
      handleFate(context.req.raw, context as AdapterContext),
    );

  return {
    GET: defineHandler(handle),
    POST: defineHandler(handle),
  };
}

// Void passes the same Request to each onSubscribe hook in a control batch.
const liveContexts = new WeakMap<Request, CloudContext>();

/** Use as the Void stream's onSubscribe hook to enforce the server's live policy. */
export function createVoidFateSubscriptionHandler(server: FateServer<unknown, CloudContext>) {
  return async ({ request, topic }: LiveSubscribeHookContext) => {
    try {
      if (
        await server.authorizeTopic({ adapterContext: liveContexts.get(request), request, topic })
      ) {
        return;
      }
    } catch (error) {
      // Context creation may explicitly deny the request before the policy runs.
      if (!(error instanceof FateRequestError) || error.code === 'INTERNAL_ERROR') {
        return new Response(null, { status: 503 });
      }
    }
    // Void forwards the body to the connector without the HTTP status.
    return new Response('FATE_LIVE_FORBIDDEN', { status: 403 });
  };
}

/** Exposes a Void stream through a route that accepts live connections. */
export function defineVoidFateLiveRoute(stream: VoidFateLiveStream) {
  return {
    GET: defineHandler((context) => stream.connect(context)),
    POST: defineHandler((context) => {
      liveContexts.set(context.req.raw, context);
      return stream.control(context);
    }),
  };
}

export {
  createVoidIdempotencyStore,
  createVoidMutationIdempotency,
  deleteExpiredFateMutationReceipts,
} from './idempotency.ts';
export type {
  VoidFateDatabase,
  VoidFateReceiptTable,
  VoidIdempotencyStoreOptions,
  VoidMutationIdempotencyOptions,
} from './idempotency.ts';
export { getVoidFatePersistenceKey } from './persistence.ts';
export { orMissing } from './page.ts';
export type { FatePageMode, FatePageStatus, VoidFateSnapshot } from './page.ts';
export { prefetch, prefetchPage } from './prefetch.ts';
export type { VoidFatePrefetchOptions, VoidFatePrefetchResult } from './prefetch.ts';
