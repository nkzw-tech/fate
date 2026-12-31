import { EventEmitter, on } from 'node:events';
import type { FieldError } from '../error-boundary.ts';
import {
  liveConnectionTopic,
  liveConnectionTopics,
  liveEntityTopic,
  liveGlobalConnectionTopic,
  liveOwnerTopic,
} from '../liveTopics.ts';

/** Whether a live entity was updated or deleted. */
export type LiveEventType = 'delete' | 'update';

/** The kinds of changes a publisher can send to a live connection. */
export type LiveConnectionEventType =
  | 'appendEdge'
  | 'appendNode'
  | 'deleteEdge'
  | 'insertEdgeAfter'
  | 'insertEdgeBefore'
  | 'invalidate'
  | 'prependEdge'
  | 'prependNode'
  | 'updateNode';

/** A change to a source record before the server resolves the fields requested by subscribers. */
export type LiveSourceEvent = Readonly<{
  changed?: ReadonlyArray<string>;
  data?: unknown;
  eventId?: string;
  fieldErrors?: ReadonlyArray<FieldError>;
  id: string | number;
  revision?: number;
  type: LiveEventType;
}>;

/** A connection change that the server resolves for each subscribed selection. */
export type LiveConnectionSourceEvent = Readonly<{
  changed?: ReadonlyArray<string>;
  cursor?: string;
  eventId?: string;
  fieldErrors?: ReadonlyArray<FieldError>;
  id?: string | number;
  node?: unknown;
  nodeType?: string;
  targetCursor?: string;
  type: LiveConnectionEventType;
}>;

type LiveConnectionTarget = Readonly<{
  args?: Record<string, unknown>;
  /** Listen for invalidations across filters only when authorized for this owner. */
  ownerId?: string;
  procedure: string;
}>;

type LiveConnectionEmitOptions = Readonly<{
  changed?: ReadonlyArray<string>;
  cursor?: string;
  eventId?: string;
  fieldErrors?: ReadonlyArray<FieldError>;
  node?: unknown;
  nodeType?: string;
  targetCursor?: string;
}>;

type LiveConnectionHandle = Readonly<{
  appendEdge: (nodeType: string, id: string | number, options?: LiveConnectionEmitOptions) => void;
  appendNode: (nodeType: string, id: string | number, options?: LiveConnectionEmitOptions) => void;
  deleteEdge: (nodeType: string, id: string | number, options?: { eventId?: string }) => void;
  emit: (
    type: LiveConnectionEventType,
    options?: LiveConnectionEmitOptions & { id?: string | number },
  ) => void;
  insertEdgeAfter: (
    nodeType: string,
    id: string | number,
    targetCursor: string,
    options?: LiveConnectionEmitOptions,
  ) => void;
  insertEdgeBefore: (
    nodeType: string,
    id: string | number,
    targetCursor: string,
    options?: LiveConnectionEmitOptions,
  ) => void;
  invalidate: (options?: { eventId?: string }) => void;
  prependEdge: (nodeType: string, id: string | number, options?: LiveConnectionEmitOptions) => void;
  prependNode: (nodeType: string, id: string | number, options?: LiveConnectionEmitOptions) => void;
  updateNode?: (
    nodeType: string,
    id: string | number,
    options?: { changed?: ReadonlyArray<string>; eventId?: string },
  ) => void;
}>;

/** Publishes entity and connection changes to live subscribers. */
export type LiveEventBus = Readonly<{
  connection: (procedure: string, args?: Record<string, unknown>) => LiveConnectionHandle;
  delete: (
    type: string,
    id: string | number,
    options?: { eventId?: string; revision?: number },
  ) => void;
  emit: (
    type: string,
    id: string | number,
    options?: {
      changed?: ReadonlyArray<string>;
      data?: unknown;
      eventId?: string;
      fieldErrors?: ReadonlyArray<FieldError>;
      revision?: number;
      type?: LiveEventType;
    },
  ) => void;
  /** Return true when this topic published at or after the read, or when history is incomplete. */
  hasPublishedSince?: (topic: string, since: number) => boolean;
  /** Publish an invalidation for all live variants of a nested list. */
  invalidateOwner?: (
    procedure: string,
    id: string | number,
    options?: { eventId?: string },
  ) => void;
  listen?: (
    type: string,
    id: string | number,
    handler: (event: LiveSourceEvent) => void,
    options?: { lastEventId?: string; signal?: AbortSignal },
  ) => () => void;
  listenConnection?: (
    target: LiveConnectionTarget,
    handler: (event: LiveConnectionSourceEvent) => void,
    options?: { lastEventId?: string; signal?: AbortSignal },
  ) => () => void;
  /** Listen to the exact list and any authorized ownerId, without global broadcasts. */
  listenScopedConnection?: LiveEventBus['listenConnection'];
  /** Request a fresh snapshot after a native SSE reconnect when the bus cannot replay. */
  recoverOnReconnect?: boolean;
  subscribe: (
    type: string,
    id: string | number,
    options?: { lastEventId?: string; signal?: AbortSignal },
  ) => AsyncIterable<readonly [LiveSourceEvent]>;
  subscribeConnection: (
    target: LiveConnectionTarget,
    options?: { lastEventId?: string; signal?: AbortSignal },
  ) => AsyncIterable<readonly [LiveConnectionSourceEvent]>;
  update: (
    type: string,
    id: string | number,
    options?: {
      changed?: ReadonlyArray<string>;
      data?: unknown;
      eventId?: string;
      fieldErrors?: ReadonlyArray<FieldError>;
    },
  ) => void;
}>;

const maxHistoryTopicLength = 512;
const maxHistoryTopics = 4096;

const mergeEvents = <T>(
  listen: (handler: (event: T) => void) => () => void,
  signal?: AbortSignal,
): AsyncIterable<readonly [T]> => ({
  [Symbol.asyncIterator]() {
    const queue: Array<T> = [];
    const pending: Array<(value: IteratorResult<readonly [T]>) => void> = [];
    let done = false;

    const cleanup = () => {
      done = true;
      unsubscribe();
      signal?.removeEventListener('abort', cleanup);
      for (const resolve of pending) {
        resolve({ done: true, value: undefined });
      }
      pending.length = 0;
    };

    const unsubscribe = listen((value) => {
      const resolve = pending.shift();
      if (resolve) {
        resolve({ done: false, value: [value] as const });
        return;
      }
      queue.push(value);
    });

    if (signal?.aborted) {
      cleanup();
    } else {
      signal?.addEventListener('abort', cleanup, { once: true });
    }

    return {
      async next() {
        if (queue.length > 0) {
          return { done: false, value: [queue.shift()!] as const };
        }
        if (done || signal?.aborted) {
          cleanup();
          return { done: true, value: undefined };
        }
        return await new Promise<IteratorResult<readonly [T]>>((resolve) => {
          pending.push(resolve);
        });
      },
      async return() {
        cleanup();
        queue.length = 0;
        return { done: true, value: undefined };
      },
    };
  },
});

/**
 * Creates a small in-memory event bus for fate live view subscriptions.
 *
 * The bus signals that an entity changed and can optionally include changed
 * field paths. The native live handler refetches the selected record, or only
 * the changed selected fields when paths are provided, before sending it to
 * clients. It does not persist events or replay events after reconnects; provide
 * a durable custom bus for lossless `lastEventId` resume behavior.
 */
export function createLiveEventBus(): Omit<LiveEventBus, 'connection'> &
  Required<Pick<LiveEventBus, 'invalidateOwner'>> & {
    readonly connection: (
      ...args: Parameters<LiveEventBus['connection']>
    ) => Required<LiveConnectionHandle>;
  } {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);

  const latest = new Map<string, number>();
  // Map updates keep their insertion order. Its live iterator sees new keys
  // and never reaches the end because we advance it only on overflow.
  const oldest = latest.entries();
  let unknownThrough = Date.now();
  const publish = (topic: string, event: LiveSourceEvent | LiveConnectionSourceEvent) => {
    // IDs and filters can be arbitrarily large. Always recover these topics.
    if (topic.length <= maxHistoryTopicLength) {
      latest.set(topic, Date.now());
      if (latest.size > maxHistoryTopics) {
        const [key, time] = oldest.next().value!;
        latest.delete(key);
        unknownThrough = Math.max(unknownThrough, time);
      }
    }
    emitter.emit(topic, event);
  };

  const emit: LiveEventBus['emit'] = (type, id, options = {}) => {
    publish(liveEntityTopic(type, id), {
      changed: options.changed,
      data: options.data,
      eventId: options.eventId,
      ...(options.fieldErrors && { fieldErrors: options.fieldErrors }),
      id,
      ...(options.revision !== undefined && { revision: options.revision }),
      type: options.type ?? 'update',
    } satisfies LiveSourceEvent);
  };
  const listen = <T>(topic: string, handler: (event: T) => void, signal?: AbortSignal) => {
    if (signal?.aborted) {
      return () => {};
    }
    const listener = (event: T) => handler(event);
    const cleanup = () => {
      emitter.off(topic, listener);
      signal?.removeEventListener('abort', cleanup);
    };

    emitter.on(topic, listener);
    signal?.addEventListener('abort', cleanup, { once: true });

    return cleanup;
  };
  const listenConnection = (
    { exact, filtered, global, owner }: ReturnType<typeof liveConnectionTopics>,
    handler: (event: LiveConnectionSourceEvent) => void,
    signal?: AbortSignal,
    scopedOnly = false,
  ) => {
    if (signal?.aborted) {
      return () => {};
    }
    // A callback may be shared across registrations. Each needs its own listener.
    const local = (event: LiveConnectionSourceEvent) => handler(event);
    const broadcast =
      filtered && !scopedOnly
        ? (event: LiveConnectionSourceEvent) => {
            // Only the list query can tell whether a broadcast insert matches its filters.
            if (event.type !== 'deleteEdge' && event.type !== 'invalidate') {
              handler({ eventId: event.eventId, type: 'invalidate' });
            } else {
              handler(event);
            }
          }
        : local;
    emitter.on(exact, local);
    if (owner) {
      emitter.on(owner, local);
    }
    if (!scopedOnly) {
      emitter.on(global, broadcast);
    }
    const cleanup = () => {
      emitter.off(exact, local);
      if (owner) {
        emitter.off(owner, local);
      }
      if (!scopedOnly) {
        emitter.off(global, broadcast);
      }
      signal?.removeEventListener('abort', cleanup);
    };
    signal?.addEventListener('abort', cleanup, { once: true });
    return cleanup;
  };

  return {
    connection(procedure, args) {
      const emitConnection = (
        type: LiveConnectionEventType,
        options: LiveConnectionEmitOptions & { id?: string | number } = {},
      ) => {
        const event = {
          ...(options.changed && { changed: options.changed }),
          cursor: options.cursor,
          eventId: options.eventId,
          ...(options.fieldErrors && { fieldErrors: options.fieldErrors }),
          id: options.id,
          node: options.node,
          nodeType: options.nodeType,
          targetCursor: options.targetCursor,
          type,
        } satisfies LiveConnectionSourceEvent;

        if (args) {
          publish(liveConnectionTopic(procedure, args), event);
        } else {
          publish(liveGlobalConnectionTopic(procedure), event);
        }
      };

      return {
        appendEdge(nodeType, id, options) {
          emitConnection('appendEdge', { ...options, id, nodeType });
        },
        appendNode(nodeType, id, options) {
          emitConnection('appendNode', { ...options, id, nodeType });
        },
        deleteEdge(nodeType, id, options) {
          emitConnection('deleteEdge', { ...options, id, nodeType });
        },
        emit: emitConnection,
        insertEdgeAfter(nodeType, id, targetCursor, options) {
          emitConnection('insertEdgeAfter', { ...options, id, nodeType, targetCursor });
        },
        insertEdgeBefore(nodeType, id, targetCursor, options) {
          emitConnection('insertEdgeBefore', { ...options, id, nodeType, targetCursor });
        },
        invalidate(options) {
          emitConnection('invalidate', options);
        },
        prependEdge(nodeType, id, options) {
          emitConnection('prependEdge', { ...options, id, nodeType });
        },
        prependNode(nodeType, id, options) {
          emitConnection('prependNode', { ...options, id, nodeType });
        },
        updateNode(nodeType, id, options) {
          emitConnection('updateNode', { ...options, id, nodeType });
        },
      };
    },
    delete(type, id, options) {
      emit(type, id, { ...options, type: 'delete' });
    },
    emit,
    hasPublishedSince(topic, since) {
      const time = latest.get(topic);
      return (
        topic.length > maxHistoryTopicLength ||
        since <= unknownThrough ||
        since > Date.now() ||
        (time !== undefined && time >= since)
      );
    },
    invalidateOwner(procedure, id, options) {
      publish(liveOwnerTopic(procedure, id), {
        eventId: options?.eventId,
        type: 'invalidate',
      });
    },
    listen(type, id, handler, options) {
      return listen(liveEntityTopic(type, id), handler, options?.signal);
    },
    listenConnection({ args, ownerId, procedure }, handler, options) {
      return listenConnection(
        liveConnectionTopics(procedure, args, ownerId),
        handler,
        options?.signal,
      );
    },
    listenScopedConnection({ args, ownerId, procedure }, handler, options) {
      if (ownerId === undefined) {
        return listen(liveConnectionTopic(procedure, args), handler, options?.signal);
      }
      return listenConnection(
        liveConnectionTopics(procedure, args, ownerId),
        handler,
        options?.signal,
        true,
      );
    },
    recoverOnReconnect: true,
    subscribe(type, id, options) {
      return on(emitter, liveEntityTopic(type, id), {
        signal: options?.signal,
      }) as AsyncIterable<readonly [LiveSourceEvent]>;
    },
    subscribeConnection({ args, ownerId, procedure }, options) {
      const topics = liveConnectionTopics(procedure, args, ownerId);
      return mergeEvents<LiveConnectionSourceEvent>(
        (handler) => listenConnection(topics, handler),
        options?.signal,
      );
    },
    update(type, id, options) {
      emit(type, id, { ...options, type: 'update' });
    },
  };
}
