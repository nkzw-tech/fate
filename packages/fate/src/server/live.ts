import { EventEmitter, on } from 'node:events';
import { filterConnectionArgs, hashArgs } from '../args.ts';
import type { FieldError } from '../error-boundary.ts';

export type LiveEventType = 'delete' | 'update';

export type LiveConnectionEventType =
  | 'appendEdge'
  | 'appendNode'
  | 'deleteEdge'
  | 'insertEdgeAfter'
  | 'insertEdgeBefore'
  | 'invalidate'
  | 'prependEdge'
  | 'prependNode';

export type LiveSourceEvent = Readonly<{
  changed?: ReadonlyArray<string>;
  data?: unknown;
  eventId?: string;
  fieldErrors?: ReadonlyArray<FieldError>;
  id: string | number;
  revision?: number;
  type: LiveEventType;
}>;

export type LiveConnectionSourceEvent = Readonly<{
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
  procedure: string;
}>;

type LiveConnectionEmitOptions = Readonly<{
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
}>;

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

const eventName = (type: string, id: string | number) => `${type}:${String(id)}`;
const globalConnectionEventName = (procedure: string) => `connection:${procedure}:*`;
const normalizeConnectionArgs = (args?: Record<string, unknown>) => {
  const filtered = filterConnectionArgs(args);
  if (!filtered) {
    return undefined;
  }

  const id = filtered.id;
  return typeof id === 'string' || typeof id === 'number'
    ? { ...filtered, id: String(id) }
    : filtered;
};
const connectionEventName = (procedure: string, args?: Record<string, unknown>) =>
  `connection:${procedure}:${hashArgs(normalizeConnectionArgs(args) ?? {})}`;

const mergeEvents = <T>(
  emitter: EventEmitter,
  names: ReadonlyArray<string>,
  signal?: AbortSignal,
): AsyncIterable<readonly [T]> => ({
  [Symbol.asyncIterator]() {
    const queue: Array<T> = [];
    const pending: Array<(value: IteratorResult<readonly [T]>) => void> = [];
    let done = false;

    const cleanup = () => {
      done = true;
      for (const name of names) {
        emitter.off(name, listener);
      }
      signal?.removeEventListener('abort', onAbort);
      for (const resolve of pending) {
        resolve({ done: true, value: undefined });
      }
      pending.length = 0;
    };

    const listener = (value: T) => {
      const resolve = pending.shift();
      if (resolve) {
        resolve({ done: false, value: [value] as const });
        return;
      }
      queue.push(value);
    };

    const onAbort = () => cleanup();

    for (const name of names) {
      emitter.on(name, listener);
    }
    signal?.addEventListener('abort', onAbort, { once: true });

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
export function createLiveEventBus(): LiveEventBus {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);

  const emit: LiveEventBus['emit'] = (type, id, options = {}) => {
    emitter.emit(eventName(type, id), {
      changed: options.changed,
      data: options.data,
      eventId: options.eventId,
      ...(options.fieldErrors && { fieldErrors: options.fieldErrors }),
      id,
      ...(options.revision !== undefined && { revision: options.revision }),
      type: options.type ?? 'update',
    } satisfies LiveSourceEvent);
  };
  const listen = <T>(
    names: ReadonlyArray<string>,
    handler: (event: T) => void,
    signal?: AbortSignal,
  ) => {
    const listener = (event: T) => handler(event);
    const cleanup = () => {
      for (const name of names) {
        emitter.off(name, listener);
      }
      signal?.removeEventListener('abort', cleanup);
    };

    for (const name of names) {
      emitter.on(name, listener);
    }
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
          emitter.emit(connectionEventName(procedure, args), event);
        } else {
          emitter.emit(globalConnectionEventName(procedure), event);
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
      };
    },
    delete(type, id, options) {
      emit(type, id, { ...options, type: 'delete' });
    },
    emit,
    listen(type, id, handler, options) {
      return listen<LiveSourceEvent>([eventName(type, id)], handler, options?.signal);
    },
    listenConnection(target, handler, options) {
      return listen<LiveConnectionSourceEvent>(
        [
          connectionEventName(target.procedure, target.args),
          globalConnectionEventName(target.procedure),
        ],
        handler,
        options?.signal,
      );
    },
    subscribe(type, id, options) {
      return on(emitter, eventName(type, id), {
        signal: options?.signal,
      }) as AsyncIterable<readonly [LiveSourceEvent]>;
    },
    subscribeConnection(target, options) {
      return mergeEvents<LiveConnectionSourceEvent>(
        emitter,
        [
          connectionEventName(target.procedure, target.args),
          globalConnectionEventName(target.procedure),
        ],
        options?.signal,
      );
    },
    update(type, id, options) {
      emit(type, id, { ...options, type: 'update' });
    },
  };
}
