import type { FieldError } from './error-boundary.ts';
import { readErrorResponse } from './error-response.ts';
import { getPartial, isFieldError, partialError } from './field-errors.ts';
import { readResults } from './http-stream.ts';
import { createLiveEventQueue } from './live-event-queue.ts';
import { liveRetry, liveRetryGroup, isTransientStatus } from './live-retry.ts';
import { readLiveRow } from './live-row.ts';
import { createLiveSelection } from './liveSelection.ts';
import { liveConnectionTopics, liveEntityTopic } from './liveTopics.ts';
import type {
  FateOperation,
  FateOperationResult,
  FateLiveConnectionSubscribeOperation,
  FateLiveControlOperation,
  FateLiveControlRequest,
  FateLiveMessage,
  FateLiveSubscribeOperation,
  FateProtocolError,
  FateProtocolRequest,
  FateProtocolResponse,
} from './protocol.ts';
import {
  errorCodeFromStatus,
  FateEntityError,
  FateHTTPError,
  FateLiveListError,
  FateMutationError,
  FateRequestError,
  fromProtocolError,
} from './protocol.ts';
import { abortable, batchReadControl, getAbortReason, throwIfAborted } from './read-control.ts';
import { isRecord } from './record.ts';
import {
  IsolatedRead,
  LiveSince,
  ReadTime,
  TracksReadTime,
  type ReadContext,
  type Transport,
} from './transport.ts';
import type { SelectionArgs, MutationShape, Pagination } from './types.ts';

type TransportMutations = Record<string, MutationShape>;
type EmptyTransportMutations = Record<never, MutationShape>;

type FateAPIShape = {
  mutations?: Record<string, MutationShape>;
};

type MutationMapFromAPI<API> = API extends { mutations: infer Mutations }
  ? Mutations extends TransportMutations
    ? Mutations
    : EmptyTransportMutations
  : EmptyTransportMutations;

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type HeadersFactory = HeadersInit | (() => HeadersInit | Promise<HeadersInit>);

export type EventSourceConstructor = new (
  url: string,
  options?: { withCredentials?: boolean },
) => {
  addEventListener(type: string, listener: (event: Event) => void): void;
  close(): void;
  readonly readyState?: number;
};

type LiveConnectorOptions = {
  eventSource?: EventSourceConstructor;
  fetch?: typeof fetch;
  headers?: HeadersFactory;
  onError?: (error: Error | Event) => void;
  releaseHiddenAfter?: number | false;
  retryDelay?: number;
  withCredentials?: boolean;
};

type LiveSubscriptionStatus =
  | { state: 'connecting' | 'paused' | 'retrying' }
  | { missed: boolean; state: 'live' }
  | { error: Error; state: 'refused' };

type LiveConnectorClient = {
  close?(): void;
  subscribe<Data = unknown>(options: {
    id: string;
    lastEventId?: string;
    onEvent?: (event: VoidLiveClientEvent<Data>) => void;
    onStatus?: (status: LiveSubscriptionStatus) => void;
    signal?: AbortSignal;
    since?: number;
    topic: string;
  }): Promise<() => Promise<void> | void>;
};

type LiveConnector = (url: string | URL, options?: LiveConnectorOptions) => LiveConnectorClient;

type PendingOperation = {
  operation: FateOperation;
  readTime?: ReadContext[typeof ReadTime];
  reject: (error: unknown) => void;
  resolve: (value: unknown) => void;
  signal?: AbortSignal;
};

// A relay acknowledges a downstream registration only after the owner admits it.
export const liveScope = Symbol('fate.liveScope');
export const liveRegistered = Symbol('fate.liveRegistered');
type LiveSubscription = {
  handlers: {
    [liveRegistered]?: () => void;
    [liveScope]?: { ownerScope: string | false; scopedOnly: boolean };
  } & (
    | Parameters<NonNullable<Transport['subscribeById']>>[4]
    | Parameters<NonNullable<Transport['subscribeConnection']>>[5]
  );
  nativeQueue?: ReturnType<typeof createLiveEventQueue<FateLiveMessage>>;
  procedure?: string;
  recover: (signal: AbortSignal) => Promise<void> | void;
  reset?: () => void;
  select: Array<string>;
  selectionArgs?: SelectionArgs | undefined;
  targetId?: string | number;
  type: string;
};

type LiveEntityPayload = {
  changed?: ReadonlyArray<string>;
  data?: unknown;
  fieldErrors?: ReadonlyArray<FieldError>;
  id?: string | number;
  revision?: number;
  select?: ReadonlyArray<string>;
};

type VoidLiveClientEvent<Data = unknown> = {
  data: Data;
  eventId?: string;
  subscriptionId: string;
  topic: string;
  type?: string;
};

const deliverNativeMessage = (subscription: LiveSubscription, message: FateLiveMessage) => {
  if (message.kind === 'error') {
    const ErrorType = 'onData' in subscription.handlers ? FateEntityError : FateRequestError;
    reportSubscriptionError(subscription, fromProtocolError(message.error, ErrorType));
    return;
  }

  if (message.kind === 'connection') {
    if ('onEvent' in subscription.handlers) {
      subscription.handlers.onEvent(message.event);
    }
    return;
  }

  if ('delete' in message.event && message.event.delete) {
    if ('onDelete' in subscription.handlers) {
      const id = message.event.id ?? subscription.targetId!;
      if (message.event.revision === undefined) {
        subscription.handlers.onDelete?.(id);
      } else {
        subscription.handlers.onDelete?.(id, message.event.revision);
      }
    }
    return;
  }

  if ('onData' in subscription.handlers) {
    notifyLiveData(
      subscription.handlers,
      message.event.data,
      message.event.select,
      message.event.fieldErrors,
    );
  }
};

const liveRegistrationCleanupTimeout = 10_000;

const reportSubscriptionError = (subscription: LiveSubscription, error: unknown) => {
  subscription.handlers.onError?.(error);
};

// Void 1.15 forwards only the response body as Error.message. The subscription
// hook uses a fixed wire code so unrelated connector errors keep their semantics.
const isLiveRefusal = (error: unknown) =>
  error instanceof Error &&
  (error.message === 'FATE_LIVE_FORBIDDEN' ||
    ('code' in error && (error.code === 'FORBIDDEN' || error.code === 'REVOKED')));

const liveRefusal = { code: 'FORBIDDEN', message: 'Live subscription refused.' } as const;

const registrationError = (
  subscription: LiveSubscription,
  error: FateProtocolError = liveRefusal,
) => {
  const ErrorType = 'onData' in subscription.handlers ? FateEntityError : FateLiveListError;
  return fromProtocolError(error, ErrorType);
};

const notifyLiveData = (
  handlers: Parameters<NonNullable<Transport['subscribeById']>>[4],
  record: unknown,
  select?: ReadonlyArray<string>,
  errors?: ReadonlyArray<FieldError>,
) => {
  if (errors?.length) {
    return handlers.onData(record, select, errors);
  }
  if (select) {
    handlers.onData(record, select);
    return;
  }

  handlers.onData(record);
};

const hasSelectedDataPath = (value: unknown, segments: Array<string>): boolean => {
  if (segments.length === 0) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every((entry) => hasSelectedDataPath(entry, segments));
  }

  if (!isRecord(value)) {
    return false;
  }

  const [field, ...rest] = segments;
  return field in value && hasSelectedDataPath(value[field], rest);
};

const canUseLivePayloadData = (data: unknown, select: ReadonlyArray<string>): boolean => {
  if (!isRecord(data)) {
    return false;
  }

  for (const path of select) {
    if (!hasSelectedDataPath(data, path.split('.'))) {
      return false;
    }
  }

  return true;
};

const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

const resolveHeaders = async (headers: HeadersFactory | undefined): Promise<HeadersInit> =>
  typeof headers === 'function' ? await headers() : (headers ?? {});

const requestHeaders = async (
  defaults: HeadersInit,
  headers: HeadersFactory | undefined,
): Promise<Headers> => {
  const result = new Headers(defaults);
  const custom = new Headers(await resolveHeaders(headers));

  custom.forEach((value, key) => {
    result.set(key, value);
  });

  return result;
};

const normalizeEndpoint = (url: string | URL): string => String(url).replace(/\/$/, '');

const liveEndpoint = (url: string): string => `${normalizeEndpoint(url)}/live`;

const responseError = async (response: Response): Promise<Error> => {
  const { message, payload } = await readErrorResponse(response);
  const result = Array.isArray(payload?.results) ? payload.results[0] : undefined;
  const error = isRecord(result) ? result.error : undefined;
  return new FateHTTPError(
    errorCodeFromStatus(response.status),
    isRecord(error) && typeof error.message === 'string' ? error.message : message,
    { status: response.status },
  );
};

export const assertProtocolResponse = (value: unknown): FateProtocolResponse => {
  if (
    !isRecord(value) ||
    value.version !== 4 ||
    !Array.isArray(value.results) ||
    value.results.some((entry) => !isRecord(entry) || typeof entry.id !== 'string')
  ) {
    throw new Error('fate(http): Invalid protocol response.');
  }

  return value as FateProtocolResponse;
};

const resultValue = (result: FateOperationResult, operation?: FateOperation): unknown => {
  if (result.ok) {
    return result.data;
  }

  const ErrorType = operation?.mutation
    ? FateMutationError
    : operation?.kind === 'byId'
      ? FateEntityError
      : FateRequestError;
  const error = fromProtocolError(result.error, ErrorType);
  if (
    result.error.code === 'INTERNAL_ERROR' &&
    (operation?.kind === 'mutation' ? result.committed : result.fieldErrors?.length)
  ) {
    throw partialError(error, {
      committed: operation?.kind === 'mutation',
      data: result.data,
      errors: result.fieldErrors ?? [],
    });
  }
  throw error;
};

function settle(entry: PendingOperation, result: FateOperationResult | undefined) {
  if (entry.signal?.aborted) {
    entry.reject(getAbortReason(entry.signal));
  } else if (!result) {
    entry.reject(new Error(`fate(http): Missing result for operation '${entry.operation.id}'.`));
  } else {
    try {
      const time = entry.readTime;
      if (time) {
        const { readAt } = result;
        const at =
          readAt !== undefined && Number.isSafeInteger(readAt) && readAt >= 0 ? readAt : undefined;
        // Mixing timestamped and legacy alias results cannot prove freshness.
        if (!Object.hasOwn(time, 'at')) {
          time.at = at;
        } else if (at !== undefined || time.at !== undefined) {
          time.at = Math.min(time.at ?? 0, at ?? 0);
        }
      }
      entry.resolve(resultValue(result, entry.operation));
    } catch (error) {
      entry.reject(error);
    }
  }
}

function scheduleReadBatch(reads: ReadonlyArray<PendingOperation>, send: () => void) {
  const deadline = performance.now() + 5;
  const { port1, port2 } = new MessageChannel();
  let size = reads.length;
  let quiet = 0;
  const close = () => {
    port1.onmessage = null;
    port1.close();
    port2.close();
  };
  port1.onmessage = () => {
    // React can queue the next Suspense boundary just behind our first check.
    quiet = reads.length === size ? quiet + 1 : 0;
    size = reads.length;
    if (quiet === 2 || performance.now() >= deadline) {
      close();
      send();
    } else {
      port2.postMessage(null);
    }
  };
  port2.postMessage(null);
  return close;
}

/**
 * Sends batched operations to a native fate server over HTTP.
 *
 * @example
 * const transport = createHTTPTransport({ url: '/fate' });
 */
export function createHTTPTransport<
  API extends FateAPIShape,
  Mutations extends TransportMutations = MutationMapFromAPI<API>,
>({
  batchAcrossTasks = false,
  durableMutations,
  eventSource,
  fetch: fetchImpl = defaultFetch,
  headers,
  live = true,
  liveRetryMs = 1000,
  liveUrl,
  mixedLists,
  ownerInvalidations,
  releaseHiddenAfter,
  streaming = false,
  url,
}: {
  /** Batch browser reads across nearby tasks. Defaults to microtask batching. */
  batchAcrossTasks?: boolean | undefined;
  /** Server mutations eligible for persistence. Omit for all, or pass [] for none. */
  durableMutations?:
    | ReadonlyArray<keyof Mutations extends never ? string : keyof Mutations & string>
    | undefined;
  eventSource?: EventSourceConstructor | undefined;
  fetch?: FetchLike | undefined;
  headers?: HeadersFactory | undefined;
  live?: boolean | LiveConnector | undefined;
  liveRetryMs?: number | undefined;
  liveUrl?: string | URL | undefined;
  mixedLists?: ReadonlyArray<string> | undefined;
  /** Nested lists using owner topics on a Void connector. Native SSE is configured on the server. */
  ownerInvalidations?: ReadonlyArray<string> | undefined;
  /** Forwarded to a custom live connector that manages hidden tabs. */
  releaseHiddenAfter?: number | false | undefined;
  /** Request complete results as each read in a batch finishes. */
  streaming?: boolean | undefined;
  url: string | URL;
}): Transport<Mutations> {
  const endpoint = normalizeEndpoint(url);
  const liveEndpointUrl = liveUrl ? String(liveUrl) : liveEndpoint(endpoint);
  const liveConnector = typeof live === 'function' ? live : undefined;
  const liveEnabled = live !== false;
  let nextId = 0;
  // Read limits and cancellation must never prevent an unrelated write.
  const reads: Array<PendingOperation> = [];
  const writes: Array<PendingOperation> = [];
  const acrossTasks =
    batchAcrossTasks && typeof window !== 'undefined' && typeof MessageChannel !== 'undefined';
  let cancelBatch: (() => void) | undefined;

  const enqueue = (
    operation: Omit<FateOperation, 'id'>,
    {
      [IsolatedRead]: isolated,
      [ReadTime]: readTime,
      signal,
    }: ReadContext & { [IsolatedRead]?: boolean } = {},
  ) =>
    abortable(
      new Promise<unknown>((resolve, reject) => {
        const pending = operation.kind === 'mutation' ? writes : isolated ? [] : reads;
        pending.push({
          operation: {
            ...operation,
            id: String(++nextId),
          },
          readTime,
          reject,
          resolve,
          signal,
        });

        if (pending.length === 1) {
          if (acrossTasks && pending === reads) {
            cancelBatch = scheduleReadBatch(reads, () => {
              cancelBatch = undefined;
              void flush(reads);
            });
            return;
          }
          // A write must not jump ahead of reads waiting for another task.
          if (pending === writes && cancelBatch) {
            cancelBatch();
            cancelBatch = undefined;
            queueMicrotask(() => flush(reads));
          }
          queueMicrotask(() => flush(pending));
        }
      }),
      signal,
    );

  const flush = async (
    pending: Array<PendingOperation>,
    retry?: { active: number; headers: Headers; queue: Array<Array<PendingOperation>> },
  ): Promise<void> => {
    const batch = pending.filter((entry) => {
      if (entry.signal?.aborted) {
        entry.reject(getAbortReason(entry.signal));
        return false;
      }
      return true;
    });
    pending.length = 0;

    if (!batch.length) {
      return;
    }

    const control = pending === writes ? undefined : batchReadControl(batch);
    try {
      const readBatch = pending !== writes && batch.length > 1;
      const requestHeadersValue =
        retry?.headers ??
        (await requestHeaders(
          {
            ...(streaming && readBatch && { accept: 'application/x-ndjson, application/json' }),
            'content-type': 'application/json',
          },
          headers,
        ));
      throwIfAborted(control?.signal);
      const body = JSON.stringify({
        operations: batch.map((entry) => entry.operation),
        version: 4,
      } satisfies FateProtocolRequest);
      const response = await fetchImpl(endpoint, {
        body,
        headers: requestHeadersValue,
        method: 'POST',
        signal: control?.signal,
      });
      if (readBatch && response.status === 413) {
        void response.body?.cancel().catch(() => {});
        // Only snapshot on the first rejection. The caller may have reused
        // its arguments while the original request was in flight.
        if (!retry) {
          const { operations } = JSON.parse(body) as FateProtocolRequest;
          for (const [i, entry] of batch.entries()) {
            entry.operation = operations[i];
          }
        }
        // Limit each original batch to two concurrent retries.
        const split = retry ?? { active: 0, headers: requestHeadersValue, queue: [] };
        const right = batch.splice(Math.floor(batch.length / 2));
        split.queue.push(right, batch);
        const drain = async () => {
          split.active++;
          while (split.queue.length) {
            await flush(split.queue.pop()!, split);
          }
          split.active--;
        };
        while (split.active < 2 && split.queue.length) {
          void drain();
        }
        return;
      }
      if (!response.ok) {
        throw await responseError(response);
      }
      if (
        readBatch &&
        /^application\/x-ndjson\s*(?:;|$)/i.test(response.headers.get('content-type') ?? '')
      ) {
        const waiting = new Map(batch.map((entry) => [entry.operation.id, entry]));
        await readResults(response, control?.signal, (result) => {
          const entry = waiting.get(result.id);
          if (!entry) {
            throw new Error('fate(http): Unexpected or duplicate operation result.');
          }
          waiting.delete(result.id);
          settle(entry, result);
          if (!waiting.size) {
            return true;
          }
          control?.complete(entry);
          return false;
        });
        return;
      }
      const payload = assertProtocolResponse(await response.json());
      const results = new Map(payload.results.map((result) => [result.id, result]));
      for (const entry of batch) {
        settle(entry, results.get(entry.operation.id));
      }
    } catch (error) {
      for (const entry of batch) {
        entry.reject(error);
      }
    } finally {
      control?.dispose();
    }
  };

  const transport: Transport<Mutations> = {
    durableMutations,
    fetchById(type, ids, select, args, context) {
      return enqueue(
        {
          ids,
          kind: 'byId',
          select: [...select],
          selectionArgs: args,
          type,
        },
        context,
      ) as Promise<Array<unknown>>;
    },
    fetchList(name, select, args, context) {
      return enqueue(
        {
          args,
          kind: 'list',
          name,
          select: [...select],
          selectionArgs: context?.selectionArgs,
        },
        context,
      ) as Promise<{
        items: Array<{ cursor: string | undefined; node: unknown }>;
        pagination: Pagination;
      }>;
    },
    fetchQuery(name, select, args, context) {
      return enqueue(
        {
          args,
          kind: 'query',
          name,
          select: [...select],
          selectionArgs: context?.selectionArgs,
        },
        context,
      );
    },
    mixedLists,
    mutate(name, input, select, selectionArgs, context) {
      return enqueue({
        input,
        kind: 'mutation',
        selectionArgs,
        ...(context && { mutationId: context.mutationId }),
        name,
        select: [...select],
      }) as Promise<Mutations[Extract<keyof Mutations, string>]['output']>;
    },
    mutateDurably(name, input, select, identity, selectionArgs) {
      return enqueue({
        input,
        kind: 'mutation',
        mutation: identity,
        name,
        select: [...select],
        selectionArgs,
      }) as Promise<Mutations[Extract<keyof Mutations, string>]['output']>;
    },
    supportsFieldErrors: true,
    // Server reads may hydrate a live browser client even without a local stream.
    [TracksReadTime]: liveEnabled || typeof window === 'undefined' ? true : undefined,
  };

  if (liveEnabled) {
    const recoveryRetries = liveRetryGroup(liveRetryMs);
    const liveSubscriptions = new Map<string, LiveSubscription>();
    const reportError = (error: unknown) => {
      for (const subscription of new Set(liveSubscriptions.values())) {
        reportSubscriptionError(subscription, error);
      }
    };
    let liveClient: { client: LiveConnectorClient; controller: AbortController } | undefined;
    let nativeLiveClient:
      | {
          add(operation: FateLiveConnectionSubscribeOperation | FateLiveSubscribeOperation): void;
          remove(id: string): void;
        }
      | undefined;
    let liveNextId = 0;
    if (liveConnector) {
      transport.closeLiveSubscriptions = () => {
        const previous = liveClient;
        if (!previous?.client.close) {
          return;
        }
        liveClient = undefined;
        previous.controller.abort();
        const subscriptions = new Set(liveSubscriptions.values());
        liveSubscriptions.clear();
        for (const subscription of subscriptions) {
          subscription.reset?.();
        }
        previous.client.close();
      };
    }
    const getLiveClient = () => {
      if (!liveConnector) {
        throw new Error('fate(http): A live connector is required for topic subscriptions.');
      }
      if (liveClient) {
        return liveClient;
      }

      const controller = new AbortController();
      const { signal } = controller;
      const client = liveConnector(liveEndpointUrl, {
        eventSource,
        async fetch(input, init) {
          throwIfAborted(signal);
          const requestSignal =
            init?.signal ?? (typeof input === 'object' && 'signal' in input ? input.signal : null);
          return fetchImpl(input, {
            ...init,
            signal: requestSignal ? AbortSignal.any([signal, requestSignal]) : signal,
          });
        },
        headers,
        onError(error) {
          if (!signal.aborted) {
            // Reconnect errors have no subscription ID. Keep surviving readers active.
            reportError(
              isLiveRefusal(error)
                ? new FateRequestError(liveRefusal.code, liveRefusal.message)
                : error,
            );
          }
        },
        releaseHiddenAfter,
        retryDelay: liveRetryMs,
        withCredentials: true,
      });
      return (liveClient = { client, controller });
    };

    const unsubscribeTopic = async (
      subscription: LiveSubscription,
      signal: AbortSignal,
      unsubscribe: (() => Promise<void> | void) | null,
    ) => {
      if (signal.aborted) {
        return;
      }
      try {
        await unsubscribe?.();
      } catch (error) {
        if (!signal.aborted) {
          reportSubscriptionError(subscription, error);
        }
      }
    };

    const subscribeTopics = <Data>(
      liveId: string,
      subscription: LiveSubscription,
      queue: { recover(missed: boolean): void; reset(): void },
      onEvent: (event: VoidLiveClientEvent<Data>) => void,
      topic: string,
      globalTopic?: string,
      ownerTopic?: string,
    ) => {
      const { client, controller } = getLiveClient();
      const pending = new AbortController();
      const unsubscribers: Array<() => Promise<void> | void> = [];
      const active = () => liveSubscriptions.has(liveId);
      const reset = () => {
        pending.abort();
        queue.reset();
      };
      subscription.reset = reset;
      const dispose = () => {
        if (liveSubscriptions.delete(liveId)) {
          reset();
          for (const unsubscribe of unsubscribers) {
            void unsubscribeTopic(subscription, controller.signal, unsubscribe);
          }
        }
      };
      const subscribe = async (id: string, topic: string) => {
        const fail = (error: unknown) => {
          if (!active()) {
            return;
          }
          // A scoped list can keep receiving updates without its broadcast topic.
          if (id === liveId) {
            dispose();
            subscription.handlers.onClose?.();
          }
          if (!isLiveRefusal(error)) {
            reportSubscriptionError(subscription, error);
          } else if (id === liveId) {
            reportSubscriptionError(subscription, registrationError(subscription));
          }
        };
        let refused = false;
        try {
          const unsubscribe = await client.subscribe<Data>({
            id,
            onEvent,
            onStatus(status) {
              if (status.state === 'live' && active()) {
                queue.recover(status.missed);
              } else if (status.state === 'refused') {
                refused = true;
                fail(status.error);
              }
            },
            signal: pending.signal,
            ...(subscription.handlers[LiveSince] !== undefined && {
              since: subscription.handlers[LiveSince],
            }),
            topic,
          });
          if (active()) {
            unsubscribers.push(unsubscribe);
          } else {
            await unsubscribeTopic(subscription, controller.signal, unsubscribe);
          }
        } catch (error) {
          // The first refusal also rejects subscribe(). Later ones only emit a status.
          if (!refused) {
            fail(error);
          }
        }
      };
      void subscribe(liveId, topic);
      if (globalTopic && active()) {
        void subscribe(`${liveId}:global`, globalTopic);
      }
      if (ownerTopic && active()) {
        void subscribe(`${liveId}:owner`, ownerTopic);
      }
      return dispose;
    };

    const getNativeLiveClient = () => {
      if (nativeLiveClient) {
        return nativeLiveClient;
      }

      let connectionId: string | undefined;
      type Registration = FateLiveConnectionSubscribeOperation | FateLiveSubscribeOperation;
      const operations = new Map<string, Registration>();
      const lastEventIds = new Map<string, string>();
      const registering = new Map<string, number>();
      const cleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
      let controlController = new AbortController();
      // Closing the stream ends all of its subscriptions on the server, which
      // then rejects requests for this connection.
      let closed = false;
      let resuming = false;
      const sourceUrl = new URL(
        liveEndpointUrl,
        typeof globalThis.location === 'object' ? globalThis.location.href : 'http://local',
      );
      // Custom fetch implementations may resolve relative URLs themselves.
      let streamUrl = liveEndpointUrl;
      if (sourceUrl.searchParams.has('connectionId')) {
        sourceUrl.searchParams.delete('connectionId');
        streamUrl = liveEndpointUrl.split('?')[0] + sourceUrl.search;
      }
      const clearCleanupTimer = (id: string) => {
        clearTimeout(cleanupTimers.get(id));
        cleanupTimers.delete(id);
      };
      const additions = new Map<string, Registration>();
      let removals: Array<FateLiveControlOperation> = [];
      let scheduled = false;
      const failed = new Set<string>();
      const resume = (operation: Registration) => ({
        ...operation,
        lastEventId: lastEventIds.get(operation.id),
        resume: true as const,
        since: undefined,
      });
      const retries = liveRetry(() => {
        if (!source) {
          source = openSource();
        } else {
          for (const id of failed) {
            const operation = operations.get(id);
            if (operation) {
              stage(resume(operation));
            }
          }
          failed.clear();
        }
      }, liveRetryMs);
      const resetControl = () => {
        retries.cancel();
        failed.clear();
        additions.clear();
        removals.length = 0;
        controlController.abort();
        controlController = new AbortController();
        registering.clear();
        for (const id of cleanupTimers.keys()) {
          clearCleanupTimer(id);
        }
      };

      const refuse = (
        id: string,
        subscription: LiveSubscription,
        error: unknown,
        release = false,
      ) => {
        registering.delete(id);
        if (detach(id) && release) {
          // The previous POST may have reached the server before its response was lost.
          stage({ id, kind: 'unsubscribe' });
        }
        try {
          reportSubscriptionError(subscription, error);
        } finally {
          subscription.handlers.onClose?.();
        }
      };
      const retryRegistration = (id: string) => {
        if (operations.has(id)) {
          failed.add(id);
          retries.schedule();
        }
      };
      const reconnect = () => {
        connectionId = undefined;
        resetControl();
        const previous = source;
        source = undefined;
        previous?.close();
        // A failed initial open can also leave a gap since the original read.
        resuming = true;
        retries.schedule();
      };
      const control = async (controlOperations: Array<FateLiveControlOperation>) => {
        if (closed || !connectionId) {
          return;
        }
        const { signal } = controlController;
        const isCurrentConnection = () => !closed && !signal.aborted && !!connectionId;
        let registrations: Set<string> | undefined;

        try {
          const controlHeaders = await abortable(
            requestHeaders({ 'content-type': 'application/json' }, headers),
            signal,
          );
          if (!isCurrentConnection()) {
            return;
          }
          const activeOperations = controlOperations.filter(
            ({ id, kind }) => kind === 'unsubscribe' || operations.has(id),
          );
          if (activeOperations.length === 0) {
            return;
          }

          registrations = new Set();
          for (const { id, kind } of activeOperations) {
            if (kind !== 'unsubscribe') {
              registrations.add(id);
              registering.set(id, (registering.get(id) ?? 0) + 1);
            }
          }
          const response = await abortable(
            fetchImpl(liveEndpointUrl, {
              body: JSON.stringify({
                connectionId,
                operations: activeOperations,
                version: 4,
              } satisfies FateLiveControlRequest),
              headers: controlHeaders,
              method: 'POST',
              signal,
            }),
            signal,
          );
          // Validation and size errors reject the entire batch before registration.
          // Split to isolate the invalid operation or fit the request budget.
          if (
            (response.status === 400 || response.status === 413) &&
            activeOperations.length > 1 &&
            isCurrentConnection()
          ) {
            void response.body?.cancel().catch(() => {});
            // Splitting a replacement must still release its slots first.
            const firstAdd = activeOperations.findIndex(({ kind }) => kind !== 'unsubscribe');
            if (firstAdd > 0) {
              await control(activeOperations.slice(0, firstAdd));
              if (isCurrentConnection()) {
                await control(activeOperations.slice(firstAdd));
              }
              return;
            }
            const middle = Math.floor(activeOperations.length / 2);
            await Promise.all([
              control(activeOperations.slice(0, middle)),
              control(activeOperations.slice(middle)),
            ]);
            return;
          }
          if (!response.ok) {
            throw await abortable(responseError(response), signal);
          }
          const { results } = assertProtocolResponse(await abortable(response.json(), signal));
          for (const result of results) {
            if (!isCurrentConnection() || !registrations.has(result.id)) {
              continue;
            }
            const subscription = liveSubscriptions.get(result.id);
            if (!subscription) {
              continue;
            }
            if (!result.ok) {
              if (result.error.code !== 'INTERNAL_ERROR' && result.error.code !== 'UNAUTHORIZED') {
                refuse(result.id, subscription, registrationError(subscription, result.error));
              } else {
                retryRegistration(result.id);
                reportSubscriptionError(
                  subscription,
                  registrationError(subscription, result.error),
                );
              }
              continue;
            }
            subscription.handlers[liveRegistered]?.();
            if (isRecord(result.data) && result.data.missed === true) {
              // Native events already contain data. Only allocate a queue on a gap.
              const queue = (subscription.nativeQueue ??= createLiveEventQueue<FateLiveMessage>(
                (message) => deliverNativeMessage(subscription, message),
                subscription.recover,
                (error) => reportSubscriptionError(subscription, error),
                recoveryRetries,
              ));
              queue.recover();
            }
          }
        } catch (error) {
          // Requests already in flight can fail after shutdown; their errors
          // must not reach subscriptions on a replacement connection.
          if (isCurrentConnection()) {
            const missing = error instanceof FateHTTPError && error.status === 404;
            const terminal =
              error instanceof FateHTTPError && !missing && !isTransientStatus(error.status);
            const released = controlOperations.some(({ kind }) => kind === 'unsubscribe');
            // Report only to the failed batch. Rethrowing through a split
            // registration would retry its successful siblings too.
            if (!missing) {
              for (const operation of controlOperations) {
                if (operation.kind === 'unsubscribe') {
                  continue;
                }
                const { id } = operation;
                const subscription = liveSubscriptions.get(id);
                if (!subscription) {
                  continue;
                }
                if (terminal) {
                  refuse(id, subscription, error, operation.resume);
                } else if (!released) {
                  retryRegistration(id);
                  reportSubscriptionError(subscription, error);
                }
              }
            }
            if (isCurrentConnection() && (missing || released)) {
              // An uncertain release can leave a server slot occupied.
              reconnect();
              reportError(error);
            }
          }
        } finally {
          for (const id of signal.aborted ? [] : (registrations ?? [])) {
            const count = registering.get(id);
            if (!count) {
              continue;
            }
            const remaining = count - 1;
            if (remaining) {
              registering.set(id, remaining);
              continue;
            }
            registering.delete(id);
            clearCleanupTimer(id);
            if (!operations.has(id)) {
              stage({ id, kind: 'unsubscribe' });
            }
          }
        }
      };

      // The client's same-turn remount grace period ends in a microtask.
      // Wait for those releases before sending the corresponding additions.
      const flush = () => {
        scheduled = false;
        // A slow registration only delays additions that need its slot.
        // Already active subscriptions can be replaced immediately.
        const batch = removals;
        removals = [];
        let slots = cleanupTimers.size ? batch.length : additions.size;
        for (const operation of additions.values()) {
          if (!slots) {
            break;
          }
          slots--;
          additions.delete(operation.id);
          batch.push(operation);
        }
        if (batch.length) {
          void control(batch).catch(reportError);
        }
      };
      const stage = (operation: FateLiveControlOperation) => {
        if (!connectionId) {
          return;
        }
        if (operation.kind === 'unsubscribe') {
          // An unsent first registration never occupied a server slot.
          const pending = additions.get(operation.id);
          if (pending) {
            additions.delete(operation.id);
            if (!pending.resume) {
              return;
            }
          }
          removals.push(operation);
        } else {
          additions.set(operation.id, operation);
        }
        if (!scheduled) {
          scheduled = true;
          queueMicrotask(() => queueMicrotask(flush));
        }
      };
      const handleReady = (id: string) => {
        if (resuming) {
          resetControl();
        }
        connectionId = id;
        const batch = resuming ? Array.from(operations.values(), resume) : [...operations.values()];
        resuming = true;
        void control(batch).catch(reportError);
      };
      const receive = (data: string, lastEventId?: string) => {
        const message = JSON.parse(data) as FateLiveMessage;
        const subscription = liveSubscriptions.get(message.id);
        if (!subscription) {
          return;
        }

        if (lastEventId) {
          lastEventIds.set(message.id, lastEventId);
        }

        const queue = subscription.nativeQueue;
        if (
          message.kind !== 'error' &&
          queue?.defer(
            message,
            message.kind === 'next' && !!message.event.delete,
            subscription.handlers,
          )
        ) {
          return;
        }
        try {
          deliverNativeMessage(subscription, message);
        } catch (error) {
          // One reader must not interrupt other events in the same chunk.
          reportSubscriptionError(subscription, error);
        }
      };
      const stop = (error: unknown) => {
        closed = true;
        resetControl();
        source?.close();
        nativeLiveClient = undefined;
        const subscriptions = [...liveSubscriptions.values()];
        liveSubscriptions.clear();
        for (const subscription of subscriptions) {
          subscription.nativeQueue?.reset();
          reportSubscriptionError(subscription, error);
          subscription.handlers.onClose?.();
        }
      };
      const read = async (signal: AbortSignal) => {
        const [{ readLiveStream }, custom] = await abortable(
          Promise.all([import('./live-stream.ts'), requestHeaders({}, headers)]),
          signal,
        );
        throwIfAborted(signal);
        custom.set('accept', 'text/event-stream');
        const response = await fetchImpl(streamUrl, {
          cache: 'no-store',
          credentials: 'include',
          headers: custom,
          method: 'GET',
          signal,
        });
        await readLiveStream(response, signal, handleReady, receive);
      };
      const openSource = () => {
        if (!eventSource) {
          const controller = new AbortController();
          const restart = (error?: unknown) => {
            if (controller.signal.aborted) {
              return;
            }
            if (error instanceof FateHTTPError && !isTransientStatus(error.status)) {
              stop(error);
              return;
            }
            reconnect();
            if (error) {
              reportError(error);
            }
          };
          void read(controller.signal).then(() => restart(), restart);
          return { close: () => controller.abort() };
        }
        const stream = new eventSource(sourceUrl.href, { withCredentials: true });
        const handle = (event: Event) => {
          if (closed || stream !== source) {
            return;
          }
          const { data, lastEventId } = event as MessageEvent<string>;
          if (event.type === 'ready') {
            handleReady(data);
          } else if ('data' in event) {
            receive(data, lastEventId);
          } else {
            if (stream.readyState === 2) {
              reconnect();
            } else {
              // An EventSource in CONNECTING owns its own reconnect.
              connectionId = undefined;
              resetControl();
              resuming = true;
            }
            reportError(event);
          }
        };
        for (const type of ['ready', 'error', 'message', 'next', 'connection']) {
          stream.addEventListener(type, handle);
        }
        return stream;
      };
      let source: ReturnType<typeof openSource> | undefined = openSource();

      const detach = (id: string) => {
        const subscription = liveSubscriptions.get(id);
        if (!subscription) {
          return false;
        }
        liveSubscriptions.delete(id);
        subscription.nativeQueue?.reset();
        operations.delete(id);
        failed.delete(id);
        lastEventIds.delete(id);
        if (operations.size === 0) {
          closed = true;
          resetControl();
          source?.close();
          nativeLiveClient = undefined;
          return false;
        }

        return true;
      };

      nativeLiveClient = {
        add(operation) {
          operations.set(operation.id, operation);
          stage(operation);
        },
        remove(id) {
          if (!detach(id)) {
            return;
          }

          // Wait for any posted registrations, including reconnect batches,
          // so the server cannot apply a subscribe after this unsubscribe.
          if (!registering.has(id)) {
            stage({ id, kind: 'unsubscribe' });
          } else {
            cleanupTimers.set(
              id,
              setTimeout(() => {
                // A fresh ID isolates the new stream from late control requests
                // against the old one. Keep replay cursors for active readers.
                connectionId = undefined;
                resetControl();
                source?.close();
                source = openSource();
              }, liveRegistrationCleanupTimeout),
            );
          }
        },
      };

      return nativeLiveClient;
    };

    const fetchLiveRecord = async (
      subscription: LiveSubscription,
      type: string,
      id: string | number,
      select: ReadonlyArray<string>,
      args: SelectionArgs | undefined,
      signal: AbortSignal,
    ): Promise<{ errors?: ReadonlyArray<FieldError>; record: unknown }> => {
      try {
        const [record] = await transport.fetchById(type, [id], select, args, { signal });
        return { record };
      } catch (error) {
        const partial = subscription.handlers.fieldErrors && getPartial(error);
        // By-ID responses are arrays. A live event is scoped to one record.
        if (
          !partial ||
          !Array.isArray(partial.data) ||
          !isRecord(partial.data[0]) ||
          !partial.errors.every(
            (entry) => isFieldError(entry) && entry.path[0] === 0 && entry.path.length > 1,
          )
        ) {
          throw error;
        }
        return {
          errors: partial.errors.map((entry) => ({ ...entry, path: entry.path.slice(1) })),
          record: partial.data[0],
        };
      }
    };

    transport.subscribeById = (type, id, select, args, handlers) => {
      const liveId = String(++liveNextId);
      const fetchAndDeliver = async (select: ReadonlyArray<string> | null, signal: AbortSignal) => {
        const { errors, record } = await fetchLiveRecord(
          subscription,
          type,
          id,
          select ?? subscription.select,
          subscription.selectionArgs,
          signal,
        );
        if (!signal.aborted) {
          if (record == null) {
            handlers.onDelete?.(id);
          } else {
            notifyLiveData(handlers, record, select ?? undefined, errors);
          }
        }
      };
      const subscription: LiveSubscription = {
        handlers,
        recover: handlers.onRecover ?? ((signal) => fetchAndDeliver(subscription.select, signal)),
        select: [...select],
        selectionArgs: args,
        targetId: id,
        type,
      };
      liveSubscriptions.set(liveId, subscription);
      if (!liveConnector) {
        getNativeLiveClient().add({
          entityId: id,
          id: liveId,
          selectionArgs: args,
          ...(handlers.fieldErrors && { fieldErrors: true }),
          kind: 'subscribe',
          select: subscription.select,
          since: handlers[LiveSince],
          type,
        });

        return () => nativeLiveClient?.remove(liveId);
      }

      const updates = createLiveEventQueue(
        (
          { data, select }: { data: LiveEntityPayload; select: ReadonlyArray<string> | null },
          signal,
        ) => {
          if (data.data !== undefined && (!select || canUseLivePayloadData(data.data, select))) {
            notifyLiveData(handlers, data.data, select ?? undefined, data.fieldErrors);
            return;
          }
          return fetchAndDeliver(select, signal);
        },
        subscription.recover,
        (error) => reportSubscriptionError(subscription, error),
        recoveryRetries,
      );
      const filter = createLiveSelection(subscription.select);
      return subscribeTopics<LiveEntityPayload>(
        liveId,
        subscription,
        updates,
        (event) => {
          if (!liveSubscriptions.has(liveId)) {
            return;
          }
          if (event.type === 'delete') {
            updates.reset();
            if (event.data.revision === undefined) {
              handlers.onDelete?.(event.data.id ?? id);
            } else {
              handlers.onDelete?.(event.data.id ?? id, event.data.revision);
            }
            return;
          }

          const explicitSelect = Array.isArray(event.data.select) ? event.data.select : null;
          const liveSelect = explicitSelect ?? filter(event.data.changed);
          if (liveSelect?.length === 0) {
            return;
          }

          updates.push({ data: event.data, select: liveSelect });
        },
        liveEntityTopic(type, id),
      );
    };

    transport.subscribeConnection = (procedure, type, args, select, selectionArgs, handlers) => {
      const liveId = String(++liveNextId);
      const subscription: LiveSubscription = {
        handlers,
        procedure,
        recover: (signal) =>
          handlers.onRecover
            ? handlers.onRecover(signal)
            : handlers.onEvent({ type: 'invalidate' }),
        select: [...select],
        selectionArgs,
        type,
      };
      const isActive = () => liveSubscriptions.has(liveId);
      liveSubscriptions.set(liveId, subscription);
      if (!liveConnector) {
        const scope = subscription.handlers[liveScope];
        getNativeLiveClient().add({
          args,
          ...(scope && { ownerScope: scope.ownerScope }),
          id: liveId,
          ...(handlers.fieldErrors && { fieldErrors: true }),
          ...(mixedLists?.includes(procedure) && { rowUpdates: true as const }),
          kind: scope?.scopedOnly ? 'subscribeScopedConnection' : 'subscribeConnection',
          procedure,
          select: subscription.select,
          selectionArgs,
          since: handlers[LiveSince],
          type,
        });

        return () => nativeLiveClient?.remove(liveId);
      }

      const ownerId =
        ownerInvalidations?.includes(procedure) &&
        (typeof args?.id === 'string' || typeof args?.id === 'number')
          ? args.id
          : undefined;
      const topics = liveConnectionTopics(procedure, args, ownerId);
      const deliverEvent = (event: VoidLiveClientEvent, signal: AbortSignal) => {
        if (!isActive()) {
          return;
        }
        const data = isRecord(event.data) ? event.data : {};
        if (
          event.type === 'updateNode' &&
          event.topic === topics.exact &&
          mixedLists?.includes(procedure)
        ) {
          return readLiveRow(
            { args, procedure, select: subscription.select, selectionArgs },
            data,
            (read) => enqueue(read, { [IsolatedRead]: true, signal }),
          ).then((event) => {
            if (!signal.aborted) {
              handlers.onEvent(event);
            }
          });
        }
        if (
          event.type === 'updateNode' ||
          event.type === 'invalidate' ||
          mixedLists?.includes(procedure) ||
          (topics.owner && event.topic === topics.owner)
        ) {
          handlers.onEvent({ type: 'invalidate' });
          return;
        }

        const nodeType = typeof data.nodeType === 'string' ? data.nodeType : type;
        const id = data.id;
        if (event.type === 'deleteEdge') {
          if (typeof id === 'string' || typeof id === 'number') {
            handlers.onEvent({ id, nodeType, type: 'deleteEdge' });
          } else {
            reportSubscriptionError(
              subscription,
              new Error(
                `fate(http): Live connection delete event for '${procedure}' missed an id.`,
              ),
            );
          }
          return;
        }

        if (
          event.type !== 'appendEdge' &&
          event.type !== 'appendNode' &&
          event.type !== 'insertEdgeAfter' &&
          event.type !== 'insertEdgeBefore' &&
          event.type !== 'prependEdge' &&
          event.type !== 'prependNode'
        ) {
          return;
        }

        if (topics.filtered && event.topic === topics.global) {
          handlers.onEvent({ type: 'invalidate' });
          return;
        }
        const eventType = event.type;
        const sendNode = (node: unknown, fieldErrors?: ReadonlyArray<FieldError>) => {
          handlers.onEvent({
            edge: {
              cursor: typeof data.cursor === 'string' ? data.cursor : undefined,
              node,
            },
            nodeType,
            targetCursor: typeof data.targetCursor === 'string' ? data.targetCursor : undefined,
            type: eventType,
            ...(fieldErrors && { fieldErrors }),
          });
        };

        if ('node' in data && data.node !== undefined) {
          sendNode(data.node, Array.isArray(data.fieldErrors) ? data.fieldErrors : undefined);
          return;
        }

        if (typeof id !== 'string' && typeof id !== 'number') {
          reportSubscriptionError(
            subscription,
            new Error(`fate(http): Live connection event for '${procedure}' missed a node id.`),
          );
          return;
        }

        return fetchLiveRecord(
          subscription,
          nodeType,
          id,
          subscription.select,
          subscription.selectionArgs,
          signal,
        ).then(({ errors, record }) => {
          if (!signal.aborted) {
            sendNode(record, errors);
          }
        });
      };
      const events = createLiveEventQueue(
        deliverEvent,
        subscription.recover,
        (error) => reportSubscriptionError(subscription, error),
        recoveryRetries,
      );
      const handleEvent = (event: VoidLiveClientEvent) => {
        if (isActive()) {
          events.push(event);
        }
      };

      return subscribeTopics(
        liveId,
        subscription,
        events,
        handleEvent,
        topics.exact,
        topics.global,
        topics.owner,
      );
    };
  }

  return transport;
}
