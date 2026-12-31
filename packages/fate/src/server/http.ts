import type { ReadSchema, SchemaArgs, SchemaLike } from '../argument-schema.ts';
import type { FieldError } from '../error-boundary.ts';
import { isFieldError, publicFieldError } from '../field-errors.ts';
import { validRow, readLiveRow } from '../live-row.ts';
import { createLiveSelection } from '../liveSelection.ts';
import {
  liveConnectionTopic,
  liveEntityTopic,
  liveGlobalConnectionTopic,
  liveOwnerTopic,
  normalizeConnectionArgs,
} from '../liveTopics.ts';
import type {
  FateLiveControlOperation,
  FateLiveControlRequest,
  FateLiveEvent,
  FateLiveMessage,
  FateLiveConnectionEvent,
  FateLiveSubscribeOperation,
  FateLiveConnectionSubscribeOperation,
  FateOperation,
  FateOperationResult,
  FateProtocolErrorCode,
  FateProtocolRequest,
  FateProtocolResponse,
} from '../protocol.ts';
import { FateRequestError, toProtocolError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { SelectionArgs, AnyRecord } from '../types.ts';
import {
  createComplexityCheck,
  prepareSelectionArgs,
  type Operation,
  type Root,
  type ComplexityLimits,
} from './complexity.ts';
import {
  connectionWindow,
  pageArgs,
  isConnectionResult,
  pageLimit,
  resolveConnection,
  type ConnectionResult,
} from './connection.ts';
import {
  getBaseDataView,
  isDataView,
  isComputedField,
  isResolverField,
  isReference,
  isOwnerList,
  type ContextView,
  type DataView,
  type DataViewResult,
  type FieldFailureHandler,
  type ListViews,
  type PolymorphicList,
} from './dataView.ts';
import type { SourceRegistry } from './executor.ts';
import { resolveSourceById, resolveReadByIds, resolveSourcePage } from './executor.ts';
import { FateFieldError } from './field-error.ts';
import { forwardGraphStream, subscribeGraph, type GraphStreams } from './graph-live.ts';
import { writeGraph } from './graph-mutation.ts';
import {
  bindGraphs,
  getBinding,
  graphLive,
  isGraphTarget,
  serverViews,
  type GraphSpec,
  type GraphMutations,
  type GraphBindings,
  type GraphTypes,
} from './graph.ts';
import type { MutationIdempotency } from './idempotency-types.ts';
import { createLiveAuthorization, type LiveAuthorization } from './live-authorization.ts';
import {
  createLiveScheduler,
  type LiveQueue,
  type LiveQueueItem,
  type LiveServerSubscription,
} from './live-scheduler.ts';
import { parseLiveTopic, type LiveTopic } from './live-topic.ts';
import type { LiveConnectionSourceEvent, LiveEventBus, LiveSourceEvent } from './live.ts';
import { liveRow } from './owner-lists.ts';
import { resolvePolymorphicList, type PolymorphicListResult } from './polymorphicList.ts';
import { referenceScope, type ReferenceScope } from './reference-reads.ts';
import {
  aliasBudget,
  createAliasBudget,
  defaultMaxIds,
  validSelection,
} from './selection-limits.ts';
import {
  getDataViewSourceConfig,
  type SourceDefinition,
  type SourceInput,
  type SourceOrder,
} from './source.ts';
import { isPromise, parseArgs, parseFilters, parseInput, parseListArgs } from './validation.ts';

type MaybePromise<T> = T | Promise<T>;

type SourceResolver<Context> = {
  getSource: (view: DataView<AnyRecord>) => SourceDefinition;
  maxPageSize?: number;
  registry: SourceRegistry<Context>;
};

type ServerRootView = DataView<AnyRecord> | PolymorphicList<any>;
type RootConfig = ServerRootView | { procedure?: string; view: ServerRootView };

type RootMap = Record<string, RootConfig>;

type OperationInput<Args = AnyRecord> = {
  args?: Args;
  select: Array<string>;
  selectionArgs?: SelectionArgs;
};

type ResolverContext<Context, Input = unknown> = {
  ctx: Context;
  input: Input;
  select: Array<string>;
};

type PartialData<T> = Readonly<{
  __fatePartial: true;
  data: T;
  fieldErrors: ReadonlyArray<FieldError>;
}>;
type Resolved<T> = T extends PartialData<infer V> ? V : T;

/** Supply explicitly public errors with nulls at the failed paths. Only use
 * this on a mutation after the write has succeeded. */
export function partial<T>(data: T, errors: ReadonlyArray<FieldError>): PartialData<T> {
  if (!errors.length || !errors.every(isFieldError)) {
    throw new Error('fate: Expected a non-empty list of field errors.');
  }
  return { __fatePartial: true, data, fieldErrors: errors.map(publicFieldError) };
}

// Only the code and message are public, never other properties of the error.
export { FateFieldError } from './field-error.ts';
type ServerOperation = FateOperation | FateLiveControlOperation;
type ReportError = (error: unknown, source?: ServerOperation | LiveTopic, field?: string) => void;

/** Reports a failed server operation and the affected field path when available. */
export type FateServerFailure = Readonly<{
  /** Selected field path when fieldErrors is enabled. */
  field?: string;
  kind: Exclude<ServerOperation['kind'], 'subscribeScopedConnection'> | 'request';
  /** Entity type for by-ID reads and entity subscriptions, otherwise the procedure name. */
  name?: string;
}>;

function describeFailure(source?: ServerOperation | LiveTopic): FateServerFailure {
  if (!source) {
    return { kind: 'request' };
  }
  switch (source.kind) {
    case 'unsubscribe':
      return { kind: 'unsubscribe' };
    case 'entity':
    case 'subscribe':
      return { kind: 'subscribe', name: source.type };
    case 'global':
    case 'connection':
    case 'subscribeScopedConnection':
    case 'subscribeConnection':
      return { kind: 'subscribeConnection', name: source.procedure };
    default:
      return { kind: source.kind, name: source.kind === 'byId' ? source.type! : source.name! };
  }
}

// Only failed selections need their final indices after pagination and filtering.
const unchanged = <T>(value: T) => value;
const failedField = Symbol('failed field');
const sourceFailures = (operation: ServerOperation, report: ReportError) => {
  let failed: Set<string> | undefined;
  let publicErrors: Map<symbol, Pick<FieldError, 'code' | 'message'>> | undefined;
  const fieldFailure: FieldFailureHandler = (error, path) => {
    (failed ??= new Set()).add(path);
    if (error instanceof FateFieldError) {
      const { code, message } = error;
      if (typeof code === 'string' && typeof message === 'string') {
        const marker = Symbol('public field error');
        (publicErrors ??= new Map()).set(marker, { code, message });
        return marker;
      }
    }
    report(error, operation, path);
    return failedField;
  };
  const collect = (result: unknown) => {
    if (!failed) {
      return result;
    }
    const explicit = isPartial(result) ? result : undefined;
    const value = explicit ? explicit.data : result;
    const errors: Array<FieldError> = explicit ? [...explicit.fieldErrors] : [];
    const replacements: Array<[AnyRecord, string]> = [];
    const path: Array<string | number> = [];
    const locate = (parent: unknown, fields: Array<string>, index: number) => {
      if (Array.isArray(parent)) {
        for (let i = 0; i < parent.length; i++) {
          path.push(i);
          locate(parent[i], fields, index);
          path.pop();
        }
      } else if (isConnectionResult(parent)) {
        for (let i = 0; i < parent.items.length; i++) {
          path.push('items', i, 'node');
          locate(parent.items[i].node, fields, index);
          path.length -= 3;
        }
      } else if (isRecord(parent)) {
        const key = fields[index];
        if (!Object.hasOwn(parent, key)) {
          return;
        }
        if (index + 1 < fields.length) {
          path.push(key);
          locate(parent[key], fields, index + 1);
          path.pop();
        } else if (typeof parent[key] === 'symbol') {
          const error = publicErrors?.get(parent[key]);
          if (!error && parent[key] !== failedField) {
            return;
          }
          errors.push({
            code: error?.code ?? 'INTERNAL_ERROR',
            message: error?.message ?? 'Internal server error.',
            path: [...path, key],
          });
          replacements.push([parent, key]);
        }
      }
    };
    for (const field of failed) {
      locate(value, field.split('.'), 0);
    }
    // A custom resolver can reuse a record at several response paths.
    for (const [parent, key] of replacements) {
      parent[key] = null;
    }
    // Native mixed lists use fully qualified keys on the wire. The client
    // resolves these to public names when applying the selection.
    return errors.length ? { __fatePartial: true, data: value, fieldErrors: errors } : value;
  };
  return { collect, fieldFailure };
};

const isPartial = (value: unknown): value is PartialData<unknown> =>
  isRecord(value) &&
  value.__fatePartial === true &&
  Array.isArray(value.fieldErrors) &&
  value.fieldErrors.length > 0 &&
  value.fieldErrors.every(isFieldError);

const operationResult = (
  operation: FateOperation,
  result: FateOperationResult,
): FateOperationResult => {
  if (!result.ok || !isPartial(result.data)) {
    return result;
  }
  const { data, fieldErrors } = result.data;

  return {
    data,
    error: { code: 'INTERNAL_ERROR', message: fieldErrors[0].message },
    fieldErrors,
    id: result.id,
    ok: false,
    ...(operation.kind === 'mutation' && { committed: true }),
  };
};

type QueryResolver<Context, Args = Record<string, unknown> | undefined, Output = unknown> = (
  options: ResolverContext<Context, SourceInput<Args> & { args: Args; select: Array<string> }>,
) => MaybePromise<Output>;

type ListResolver<Context, Args = Record<string, unknown> | undefined, Output = unknown> = (
  options: ResolverContext<Context, SourceInput<Args> & { args: Args; select: Array<string> }>,
) => MaybePromise<ConnectionResult<Output> | PartialData<ConnectionResult<Output>>>;

type MutationResolver<Context, Input = unknown, Output = unknown> = (
  options: ResolverContext<Context, Input> & {
    mutationId?: string;
    /** Pass to a source when reading the result of a local write. */
    selection: SourceInput;
    selectionArgs?: SelectionArgs;
  },
) => MaybePromise<Output>;

type QueryDefinition<Context, Args = Record<string, unknown> | undefined, Output = unknown> = {
  /** Validate and transform this query's root arguments before resolving. */
  args?: ReadSchema | undefined;
  resolve: QueryResolver<Context, Args, Output>;
  type?: string | undefined;
};

type ListDefinition<Context, Args = Record<string, unknown> | undefined, Output = unknown> = {
  /** Validate list filters independently of pagination. */
  args?: ReadSchema | undefined;
  defaultSize?: number | undefined;
  resolve: ListResolver<Context, Args, Output>;
  type?: string | undefined;
};

type MutationDefinition<Context, Input = unknown, Output = unknown> = {
  input?: SchemaLike | undefined;
  resolve: MutationResolver<Context, Input, Output>;
  type: string;
};

type LiveSession = {
  /** Absolute expiration in milliseconds since the Unix epoch. */
  expiresAt: number;
  /** Server-only identity of this session and its authorization scope. */
  key: string;
  /** Abort to revoke every stream opened with this signal. */
  signal?: AbortSignal | undefined;
};

type LiveConfig<Context> =
  | (LiveEventBus & { session?: never })
  | {
      /** Decide once for each subscription and resubscription. */
      authorize?: LiveAuthorization<Context> | undefined;
      bus: LiveEventBus;
      /** Concurrent live event reads across native streams on this server. Defaults to 16. */
      maxConcurrentReads?: number | undefined;
      /** Maximum number of simultaneous native streams on this server. */
      maxConnections?: number | undefined;
      maxQueueSize?: number | undefined;
      /** Active or pending subscriptions per native stream. Defaults to 250. */
      maxSubscriptions?: number | undefined;
      /** Nested list procedures that accept invalidations across one owner's filters. */
      ownerInvalidations?: ReadonlyArray<string> | undefined;
      /** Bind native streams to a session. Checked on connect and once per control POST. Return null to deny access. */
      session?: ((options: { ctx: Context }) => LiveSession | null) | undefined;
    };

type ContextOptions<AdapterContext> = {
  adapterContext?: AdapterContext;
  request: Request;
};

// On a graph relay both servers must approve the same owner, even if the
// upstream filter schema changes the ID. Older relays grant no owner access.
function listOwnerScope(operation: FateLiveConnectionSubscribeOperation, request: Request) {
  const id = operation.args?.id;
  if (typeof id !== 'string' && typeof id !== 'number') {
    return;
  }
  const owner = String(id);
  if (operation.ownerScope !== undefined) {
    return operation.ownerScope === owner ? owner : undefined;
  }
  return operation.kind === 'subscribeConnection' && !request.headers.has('x-fate-hops')
    ? owner
    : undefined;
}

const abortSubscription = <Context>(
  connection: LiveConnection<Context>,
  subscription: LiveServerSubscription,
) => {
  subscription.controller.abort();
  connection.queue?.cancel(subscription);
  subscription.unsubscribe?.();
};

type LiveConnection<Context> = {
  admission?: Promise<void>;
  closed: boolean;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  ctx: Context;
  detach: () => void;
  heartbeat?: ReturnType<typeof setTimeout>;
  hops?: number;
  id: string;
  queue?: LiveQueue;
  session?: LiveSession;
  streams?: GraphStreams;
  subscriptions: Map<string, LiveServerSubscription>;
};

type WaitUntil = (promise: Promise<unknown>) => void;

type ContextRoot<Context> =
  | ContextView<Context>
  | PolymorphicList<Record<string, ContextView<Context>>, Context>;

/** Creates a server with a shared context type for its roots, queries and mutations. */
export type ContextServer<Context> = <
  Roots extends Record<
    string,
    ContextRoot<Context> | { procedure?: string; view: ContextRoot<Context> }
  >,
  Queries extends Record<string, QueryDefinition<Context, any, any>> = Record<never, never>,
  Lists extends Record<string, ListDefinition<Context, any, any>> = Record<never, never>,
  Mutations extends Record<string, MutationDefinition<Context, any, any>> = Record<never, never>,
  AdapterContext = unknown,
  SourceContext = Context,
  QuerySchemas = Record<string, SchemaLike | undefined>,
  ListSchemas = Record<string, SchemaLike | undefined>,
  const Graphs extends ReadonlyArray<GraphSpec> = [],
>(
  options: FateServerOptions<
    Context,
    Roots,
    Queries,
    Lists,
    Mutations,
    AdapterContext,
    SourceContext,
    QuerySchemas,
    ListSchemas,
    Graphs
  > & {
    context: (options: ContextOptions<AdapterContext>) => MaybePromise<Context>;
  },
) => FateServer<NativeFateAPI<Roots, Queries, Lists, Mutations, Graphs>, AdapterContext>;

type PageArgs = {
  after?: string | undefined;
  before?: string | undefined;
  cursor?: string | undefined;
  first?: number | undefined;
  last?: number | undefined;
};

type ClientArgs<D, Fallback, Page = unknown> = D extends { args: infer S extends SchemaLike }
  ? SchemaArgs<S, 'input'> & Page
  : Fallback;

type WithMetadata<D> = D | (D & AnyRecord);

type ParsedArgs<S, Page> = undefined extends S ? any : SchemaArgs<S, 'output'> & Page;

// Infer schemas independently of return types. Keep the context constraint
// separate so annotated resolvers can be mixed with inline and conditional ones.
type ContextualReads<Definitions, Schemas, Context, Page = unknown> = Definitions &
  (
    | {
        [K in keyof Schemas]?: WithMetadata<{
          args?: (Schemas[K] & ReadSchema) | undefined;
          resolve: Page extends PageArgs
            ? ListResolver<Context, ParsedArgs<Schemas[K], Page>>
            : QueryResolver<Context, ParsedArgs<Schemas[K], Page>>;
        }>;
      }
    | Record<string, never>
  ) &
  Record<string, { resolve: (options: ResolverContext<Context, never>) => unknown }>;

// Contextually type inline callbacks while retaining each operation's signature and metadata.
type ContextualDefinitions<Definitions, Definition> = Definitions &
  Record<string, WithMetadata<Definition>>;

type OperationFinish = (outcome: {
  committed?: true;
  error?: { code: FateProtocolErrorCode };
}) => void;

// Run listeners synchronously so a buffered response can include Server-Timing.
function notify<T>(listener: (value: T) => OperationFinish | void, value: T) {
  try {
    const result = listener(value);
    if (typeof result === 'function') {
      return result;
    }
    if (isPromise(result)) {
      void Promise.resolve(result).catch(() => {});
    }
  } catch {
    // Telemetry failures must not affect operation results.
  }
}

type FateServerOptions<
  Context,
  Roots extends RootMap,
  Queries extends Record<string, QueryDefinition<Context, any, any>>,
  Lists extends Record<string, ListDefinition<Context, any, any>>,
  Mutations extends Record<string, MutationDefinition<Context, any, any>>,
  AdapterContext,
  SourceContext,
  QuerySchemas,
  ListSchemas,
  Graphs extends ReadonlyArray<GraphSpec>,
> = {
  /** Optional limits on native request and live subscription batches. */
  complexity?: ComplexityLimits | undefined;
  // The callback supplies ctx. The adapter only constrains what that callback must return.
  context?:
    | ((options: ContextOptions<AdapterContext>) => MaybePromise<Context & NoInfer<SourceContext>>)
    | undefined;
  /** Collect sanitized resolver failures in native reads. Authorization and source failures stay fatal. */
  fieldErrors?: boolean | undefined;
  /** Bind published reference targets to their viewer-aware native handlers. */
  graphs?: GraphBindings<Context, Graphs> | undefined;
  idempotency?: MutationIdempotency<Context> | undefined;
  lists?: ContextualReads<Lists, ListSchemas, Context, PageArgs> | undefined;
  live?: false | LiveConfig<Context> | undefined;
  /** Maximum bytes per native HTTP or live control POST. Defaults to 1 MiB. */
  maxBodyBytes?: number | undefined;
  /** Maximum submitted by-ID lookups across one native POST, including duplicates. Defaults to 1,000. */
  maxIds?: number | undefined;
  /** Maximum operations per native HTTP or live control POST. Defaults to 250. */
  maxOperations?: number | undefined;
  /** Limit the number of items on each page, including nested connections. */
  maxPageSize?: number | undefined;
  mutations?: ContextualDefinitions<Mutations, MutationDefinition<Context, any, any>> | undefined;
  /** Observe unexpected failures without changing the response or waiting for the handler. */
  onError?: ((error: unknown, failure: FateServerFailure) => MaybePromise<void>) | undefined;
  /** Observe each native operation through result encoding, including streamed reads. */
  onOperation?:
    | ((operation: {
        ctx: NoInfer<Context>;
        kind: FateOperation['kind'];
        name: string;
        select: ReadonlyArray<string>;
      }) => OperationFinish | void)
    | undefined;
  queries?: ContextualReads<Queries, QuerySchemas, Context> | undefined;
  roots: Roots;
  sources: SourceResolver<SourceContext>;
  /** Allow batched reads to outlive handleRequest and stream as they finish. */
  streaming?: boolean | undefined;
};

type RootView<Root> = Root extends ServerRootView
  ? Root
  : Root extends { view: infer View extends ServerRootView }
    ? View
    : never;

type RootProcedure<_Root, Name extends string> = Name;

type RootOutput<Root> =
  RootView<Root> extends infer View
    ? View extends { views: infer Views extends ListViews }
      ? PolymorphicListResult<Views>
      : View extends DataView<AnyRecord>
        ? View['kind'] extends 'list'
          ? ConnectionResult<DataViewResult<View>>
          : DataViewResult<View> | null
        : never
    : never;

type RootLists<Roots extends RootMap> = {
  [
    K in keyof Roots as RootView<Roots[K]>['kind'] extends 'list'
      ? RootProcedure<Roots[K], K & string>
      : never
  ]: {
    input: OperationInput;
    output: RootOutput<Roots[K]>;
  };
};

type RootQueries<Roots extends RootMap> = {
  [
    K in keyof Roots as RootView<Roots[K]>['kind'] extends 'list'
      ? never
      : RootProcedure<Roots[K], K & string>
  ]: {
    input: OperationInput;
    output: RootOutput<Roots[K]>;
  };
};

type QueryAPI<Queries extends Record<string, QueryDefinition<any, any, any>>> = {
  [K in keyof Queries]: Queries[K] extends QueryDefinition<any, infer Args, infer Output>
    ? {
        input: OperationInput<ClientArgs<Queries[K], Args>>;
        output: Resolved<Awaited<Output>>;
      }
    : never;
};

type ListAPI<Lists extends Record<string, ListDefinition<any, any, any>>> = {
  [K in keyof Lists]: Lists[K] extends ListDefinition<any, infer Args, infer Output>
    ? {
        input: OperationInput<ClientArgs<Lists[K], Args, PageArgs>>;
        output: ConnectionResult<Awaited<Output>>;
      }
    : never;
};

type ResolverInput<Args> = Args extends [options?: (infer Options) | undefined, ...Array<unknown>]
  ? 'input' extends keyof Options
    ? Options['input']
    : unknown
  : unknown;

type MutationAPI<Mutations extends Record<string, MutationDefinition<any, any, any>>> = {
  [K in keyof Mutations]: {
    entity: Mutations[K]['type'];
    input: SchemaArgs<
      Mutations[K]['input'],
      'input',
      ResolverInput<Parameters<Mutations[K]['resolve']>>
    >;
    output: Resolved<Awaited<ReturnType<Mutations[K]['resolve']>>>;
  };
};

/** Infers the native client contract from the server's roots, queries and mutations. */
export type NativeFateAPI<
  Roots extends RootMap,
  Queries extends Record<string, QueryDefinition<any, any, any>>,
  Lists extends Record<string, ListDefinition<any, any, any>>,
  Mutations extends Record<string, MutationDefinition<any, any, any>>,
  Graphs extends ReadonlyArray<GraphSpec> = [],
> = {
  lists: RootLists<Roots> & ListAPI<Lists>;
  mutations: MutationAPI<Mutations> & GraphMutations<Graphs>;
  queries: RootQueries<Roots> & QueryAPI<Queries>;
} & (Graphs extends readonly []
  ? unknown
  : { graphTypes: GraphTypes<Array<Graphs[number]['graph']>> });

/** A native server with its inferred API and handlers for requests and live subscriptions. */
export type FateServer<API, AdapterContext = unknown> = {
  readonly __api?: API;
  /** Apply this server's live policy to a connector topic. Denies access without a policy. */
  authorizeTopic(options: ContextOptions<AdapterContext> & { topic: string }): Promise<boolean>;
  handleLiveRequest(request: Request, adapterContext?: AdapterContext): Promise<Response>;
  handleRequest(request: Request, adapterContext?: AdapterContext): Promise<Response>;
  readonly manifest: FateServerManifest;
};

/** Extracts the client API type from a server definition without importing the server at runtime. */
export type InferFateAPI<Server> = Server extends { readonly __api?: infer API } ? API : never;

/** Describes the server roots and operations used to generate a client. */
export type FateServerManifest = Readonly<{
  lists: Record<string, { type: string }>;
  live: Record<string, true>;
  liveConnections?: true;
  mutations: Record<string, { selected?: true; type: string }>;
  ownerInvalidations?: ReadonlyArray<string>;
  queries: Record<string, { type: string }>;
  types: Record<string, true>;
}>;

// Only opt in to an explicitly listed, unweighted media type. Fall back to
// JSON for wildcards or quoted parameters that can contain commas.
const acceptsNDJSON = (accept: string | null) =>
  accept &&
  !accept.includes('"') &&
  accept.split(',').some((type) => type.trim().toLowerCase() === 'application/x-ndjson');

const jsonHeaders = { 'content-type': 'application/json; charset=utf-8' } as const;
const sseHeaders = {
  'cache-control': 'no-store',
  connection: 'keep-alive',
  'content-type': 'text/event-stream; charset=utf-8',
} as const;

const normalizeRootConfig = (root: RootConfig): { procedure?: string; view: ServerRootView } =>
  'view' in root ? root : { view: root };

const rootProcedureName = (name: string, _root: RootConfig): string => {
  return name;
};

const getWaitUntil = <AdapterContext>(adapterContext?: AdapterContext): WaitUntil | undefined => {
  const context = adapterContext as
    | { executionCtx?: { waitUntil?: WaitUntil }; waitUntil?: WaitUntil }
    | undefined;
  if (!context) {
    return undefined;
  }

  try {
    const executionCtx = context.executionCtx;
    const waitUntil = executionCtx?.waitUntil;
    if (waitUntil) {
      return waitUntil.bind(executionCtx);
    }
  } catch {
    // Some adapters expose throwing getters when an ExecutionContext is unavailable.
  }

  try {
    return context.waitUntil?.bind(context);
  } catch {
    return undefined;
  }
};

const tooLarge = (message: string) => new FateRequestError('BAD_REQUEST', message, { status: 413 });

const parseJSON = async (request: Request, maxBodyBytes: number, maxOperations: number) => {
  // Require a single JSON media type for both native operations and live controls.
  if (!/^application\/json(?:[ \t]*;[^,]*)?$/i.test(request.headers.get('content-type') ?? '')) {
    throw new FateRequestError('BAD_REQUEST', 'Content-Type must be application/json.', {
      status: 415,
    });
  }
  let value: unknown;
  try {
    const reader = request.body?.getReader();
    if (!reader) {
      throw new Error();
    }
    try {
      const decoder = new TextDecoder();
      let text = '';
      let bytes = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        bytes += chunk.value.byteLength;
        if (bytes > maxBodyBytes) {
          // A slow producer must not delay the rejection.
          void reader.cancel().catch(() => {});
          throw tooLarge(`Request body exceeds ${maxBodyBytes} bytes.`);
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      value = JSON.parse(text + decoder.decode());
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    if (error instanceof FateRequestError) {
      throw error;
    }
    throw new FateRequestError('BAD_REQUEST', 'Request body must be valid JSON.');
  }
  if (
    isRecord(value) &&
    Array.isArray(value.operations) &&
    value.operations.length > maxOperations
  ) {
    throw tooLarge(`Request exceeds ${maxOperations} operations.`);
  }
  return value;
};

const isProtocolId = (value: unknown): value is string | number =>
  typeof value === 'string' || typeof value === 'number';

function validSelectionArgs(value: unknown) {
  return value === undefined || (isRecord(value) && Object.values(value).every(isRecord));
}

const operationKinds = new Set(['byId', 'list', 'mutation', 'query']);

const assertProtocolRequest = (value: unknown, maxIds: number): FateProtocolRequest => {
  let remainingIds = maxIds;
  if (!isRecord(value) || value.version !== 4 || !Array.isArray(value.operations)) {
    throw new FateRequestError('BAD_REQUEST', 'Invalid fate protocol request.');
  }

  for (const operation of value.operations) {
    if (
      !isRecord(operation) ||
      typeof operation.id !== 'string' ||
      typeof operation.kind !== 'string' ||
      !operationKinds.has(operation.kind) ||
      (operation.liveRow !== undefined &&
        (operation.kind !== 'byId' ||
          !validRow(operation.liveRow) ||
          !Array.isArray(operation.ids) ||
          operation.ids.length !== 1)) ||
      !validSelection(operation.select) ||
      !validSelectionArgs(operation.selectionArgs) ||
      (operation.args !== undefined &&
        (operation.kind === 'byId' || operation.kind === 'mutation' || !isRecord(operation.args)))
    ) {
      throw new FateRequestError('BAD_REQUEST', 'Invalid fate protocol operation.');
    }

    if (
      operation.maxPageSize !== undefined &&
      (operation.kind !== 'mutation' ||
        typeof operation.maxPageSize !== 'number' ||
        !Number.isSafeInteger(operation.maxPageSize) ||
        operation.maxPageSize <= 0 ||
        operation.maxPageSize >= Number.MAX_SAFE_INTEGER)
    ) {
      throw new FateRequestError('BAD_REQUEST', 'Invalid mutation page size.');
    }
    if (
      operation.mutationId !== undefined &&
      (operation.kind !== 'mutation' ||
        operation.mutation !== undefined ||
        typeof operation.mutationId !== 'string' ||
        operation.mutationId.length === 0 ||
        operation.mutationId.length > 256)
    ) {
      throw new FateRequestError('BAD_REQUEST', 'Invalid mutation ID.');
    }

    if (
      operation.mutation !== undefined &&
      (operation.kind !== 'mutation' ||
        !isRecord(operation.mutation) ||
        (operation.mutation.replayOnly !== undefined && operation.mutation.replayOnly !== true) ||
        typeof operation.mutation.id !== 'string' ||
        !operation.mutation.id ||
        operation.mutation.id.length > 256 ||
        typeof operation.mutation.scope !== 'string' ||
        operation.mutation.scope.length > 1024)
    ) {
      throw new FateRequestError('BAD_REQUEST', 'Invalid durable mutation metadata.');
    }

    if (operation.kind === 'byId') {
      if (typeof operation.type !== 'string' || !Array.isArray(operation.ids)) {
        throw new FateRequestError('BAD_REQUEST', 'Invalid fate byId operation.');
      }
      remainingIds -= operation.ids.length;
      if (remainingIds < 0) {
        throw tooLarge('Too many IDs in request.');
      }
      if (!operation.ids.every(isProtocolId)) {
        throw new FateRequestError('BAD_REQUEST', 'Invalid fate byId operation.');
      }
    }

    if (
      (operation.kind === 'list' || operation.kind === 'mutation' || operation.kind === 'query') &&
      typeof operation.name !== 'string'
    ) {
      throw new FateRequestError('BAD_REQUEST', 'Invalid fate named operation.');
    }
  }

  return value as FateProtocolRequest;
};

const assertLiveControlRequest = (value: unknown): FateLiveControlRequest => {
  if (
    !isRecord(value) ||
    value.version !== 4 ||
    typeof value.connectionId !== 'string' ||
    !Array.isArray(value.operations)
  ) {
    throw new FateRequestError('BAD_REQUEST', 'Invalid fate live request.');
  }

  for (const operation of value.operations) {
    if (
      !isRecord(operation) ||
      typeof operation.id !== 'string' ||
      typeof operation.kind !== 'string' ||
      (operation.since !== undefined &&
        (typeof operation.since !== 'number' ||
          !Number.isSafeInteger(operation.since) ||
          operation.since < 0))
    ) {
      throw new FateRequestError('BAD_REQUEST', 'Invalid fate live operation.');
    }

    if (operation.kind === 'subscribe') {
      if (
        typeof operation.type !== 'string' ||
        !isProtocolId(operation.entityId) ||
        !validSelectionArgs(operation.selectionArgs) ||
        'args' in operation ||
        (operation.resume !== undefined && operation.resume !== true) ||
        ('lastEventId' in operation &&
          operation.lastEventId !== undefined &&
          typeof operation.lastEventId !== 'string') ||
        !validSelection(operation.select)
      ) {
        throw new FateRequestError('BAD_REQUEST', 'Invalid fate live subscribe operation.');
      }
      continue;
    }

    if (
      operation.kind === 'subscribeConnection' ||
      operation.kind === 'subscribeScopedConnection'
    ) {
      if (
        typeof operation.type !== 'string' ||
        typeof operation.procedure !== 'string' ||
        (operation.ownerScope !== undefined &&
          operation.ownerScope !== false &&
          typeof operation.ownerScope !== 'string') ||
        ('args' in operation && operation.args !== undefined && !isRecord(operation.args)) ||
        !validSelectionArgs(operation.selectionArgs) ||
        (operation.resume !== undefined && operation.resume !== true) ||
        ('lastEventId' in operation &&
          operation.lastEventId !== undefined &&
          typeof operation.lastEventId !== 'string') ||
        !validSelection(operation.select)
      ) {
        throw new FateRequestError(
          'BAD_REQUEST',
          'Invalid fate live connection subscribe operation.',
        );
      }
      continue;
    }

    if (operation.kind !== 'unsubscribe') {
      throw new FateRequestError('BAD_REQUEST', 'Invalid fate live operation.');
    }
  }

  return value as FateLiveControlRequest;
};

const sse = (message: FateLiveMessage, report: ReportError, eventId?: string): string => {
  if (eventId !== undefined && (typeof eventId !== 'string' || /[\0\r\n]/.test(eventId))) {
    report(new Error('fate: Invalid live event ID.'));
    eventId = undefined;
  }
  // EventSource otherwise inherits the last ID, even across unrelated subscriptions.
  const id = eventId ? `id: ${eventId}` : 'id:';
  return `${id}\nevent: ${message.kind}\ndata: ${JSON.stringify(message)}\n\n`;
};

const sseComment = (message: string): string => `: ${message}\n\n`;

const livePayload = (
  event: LiveSourceEvent,
  data: unknown,
  select?: ReadonlyArray<string>,
): FateLiveEvent =>
  event.type === 'delete' || data == null
    ? {
        delete: true,
        id: event.id,
        ...(event.type === 'delete' &&
          event.revision !== undefined && { revision: event.revision }),
      }
    : {
        ...(isPartial(data) ? { data: data.data, fieldErrors: data.fieldErrors } : { data }),
        ...(select ? { select: [...select] } : undefined),
      };

const resolveLiveSourceData = async <Context>({
  ctx,
  id,
  input,
  registry,
  source,
}: {
  ctx: Context;
  id?: string | number;
  input: SourceInput;
  registry: SourceRegistry<Context>;
  source: SourceDefinition<AnyRecord>;
}): Promise<unknown> => {
  // Load in the subscriber context so access checks and field redaction always apply.
  return id == null
    ? null
    : await resolveSourceById({
        ctx,
        id: String(id),
        input,
        registry,
        source,
      });
};

const liveConnectionPayload = (
  event: LiveConnectionSourceEvent,
  node: unknown,
): FateLiveConnectionEvent => {
  switch (event.type) {
    case 'deleteEdge':
      return { id: event.id!, nodeType: event.nodeType!, type: 'deleteEdge' };
    case 'invalidate':
      return { type: 'invalidate' };
    default:
      return {
        edge: {
          cursor: event.cursor,
          node: isPartial(node) ? node.data : node,
        },
        ...(isPartial(node) && { fieldErrors: node.fieldErrors }),
        nodeType: event.nodeType!,
        targetCursor: event.targetCursor,
        type: event.type,
      };
  }
};

const sourceScore = (source: SourceDefinition<AnyRecord>) =>
  Object.keys(source.view.fields).length + Object.keys(source.relations ?? {}).length;

/**
 * Defines a native fate server from the data sources and operations your app exposes.
 *
 * @example
 * export const fate = createFateServer({ context, queries, roots: Root, sources });
 */
export function createFateServer<
  RequestContext = unknown,
  Roots extends RootMap = RootMap,
  Queries extends Record<string, QueryDefinition<RequestContext, any, any>> = Record<never, never>,
  Lists extends Record<string, ListDefinition<RequestContext, any, any>> = Record<never, never>,
  Mutations extends Record<string, MutationDefinition<RequestContext, any, any>> = Record<
    never,
    never
  >,
  AdapterContext = unknown,
  SourceContext = RequestContext,
  QuerySchemas = Record<string, SchemaLike | undefined>,
  ListSchemas = Record<string, SchemaLike | undefined>,
  const Graphs extends ReadonlyArray<GraphSpec> = [],
>({
  complexity,
  context,
  fieldErrors,
  graphs,
  idempotency,
  lists,
  live,
  maxBodyBytes = 1024 * 1024,
  maxIds = defaultMaxIds,
  maxOperations = 250,
  maxPageSize: limitPerPage,
  mutations,
  onError,
  onOperation,
  queries,
  roots,
  sources,
  streaming = false,
}: FateServerOptions<
  RequestContext,
  Roots,
  Queries,
  Lists,
  Mutations,
  AdapterContext,
  SourceContext,
  QuerySchemas,
  ListSchemas,
  Graphs
>): FateServer<NativeFateAPI<Roots, Queries, Lists, Mutations, Graphs>, AdapterContext> {
  type Context = RequestContext & SourceContext;
  const maxPageSize = pageLimit(limitPerPage, sources.maxPageSize);
  if (live && 'subscribe' in live && 'session' in live) {
    throw new Error('fate: Configure live sessions with live: { bus, session }.');
  }
  const liveConfig = live && ('subscribe' in live ? { bus: live } : live);
  const {
    authorize,
    bus: liveBus,
    maxConcurrentReads = 16,
    maxConnections = Number.MAX_SAFE_INTEGER,
    maxQueueSize,
    maxSubscriptions = 250,
    ownerInvalidations,
    session,
  } = liveConfig || {};
  for (const [name, limit] of Object.entries({
    ...complexity,
    maxBodyBytes,
    maxConcurrentReads,
    maxConnections,
    maxIds,
    maxOperations,
    maxSubscriptions,
  })) {
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw new Error(`fate: ${name} must be a positive safe integer.`);
    }
  }

  const rootLists = new Map<
    string,
    | { orderBy?: SourceOrder; source: SourceDefinition<AnyRecord>; typeName: string }
    | PolymorphicList
  >();
  const rootQueries = new Map<
    string,
    { source: SourceDefinition<AnyRecord>; view: DataView<AnyRecord> }
  >();
  const imported = graphs?.length
    ? bindGraphs(graphs, sources, { maxIds, maxOperations })
    : undefined;
  if (imported) {
    if (imported.writes.size) {
      const names = new Set(Object.keys(mutations ?? {}));
      for (const name of imported.writes.keys()) {
        if (names.has(name)) {
          throw new Error(`fate: Duplicate mutation '${name}'.`);
        }
        names.add(name);
      }
      for (const name of names) {
        for (let i = name.indexOf('.'); i !== -1; i = name.indexOf('.', i + 1)) {
          if (names.has(name.slice(0, i))) {
            throw new Error(`fate: Conflicting mutation path '${name}'.`);
          }
        }
      }
    }
    sources = { ...sources, getSource: imported.getSource, registry: imported.registry };
  }
  const sourcesByType = new Map<string, SourceDefinition<AnyRecord>>(imported?.byType);
  const registerSourceByType = (source: SourceDefinition<AnyRecord>) => {
    const existing = sourcesByType.get(source.view.typeName);
    if (existing && existing !== source && getBinding(existing)) {
      throw new Error(`fate: Conflicting owner for '${source.view.typeName}'.`);
    }
    if (!existing || sourceScore(source) > sourceScore(existing)) {
      sourcesByType.set(source.view.typeName, source);
    }
  };

  const liveMaxQueueSize =
    typeof maxQueueSize === 'number' && Number.isFinite(maxQueueSize) && maxQueueSize >= 0
      ? Math.floor(maxQueueSize)
      : 1000;
  let ownerLists: Map<string, boolean> | undefined;
  const liveListTypes = liveBus && new Map<string, string>();
  let validateFields = false;
  const owners = ownerInvalidations?.length ? new Set(ownerInvalidations) : undefined;
  const nested =
    authorize || owners || (imported && liveBus) ? new Map<string, string>() : undefined;
  const graphList = (procedure: string) => {
    const type = nested?.get(procedure);
    return type ? imported?.byType.get(type) : undefined;
  };
  if (imported) {
    for (const [type, source] of imported.byType) {
      if (graphLive(source) === 'void' && !authorize) {
        throw new Error('fate: Void graph streams require live.authorize.');
      }
      if (getBinding(source)?.live && !liveBus) {
        throw new Error('fate: Graph subscriptions require a host live bus.');
      }
      for (const [name, field] of Object.entries(source.view.fields)) {
        if (isDataView(field) && field.kind === 'list') {
          const procedure = type + '.' + name;
          nested?.set(procedure, type);
          liveListTypes?.set(procedure, field.typeName);
        }
      }
    }
  }
  const visitedViews = new Set<DataView<AnyRecord>>();
  const checked = new Set<DataView<AnyRecord>>();
  // References and result-only views can contain schemas without being
  // registered as public by-ID sources. Also check every graph binding.
  const visit = (view: DataView<AnyRecord>, register: boolean) => {
    if (isGraphTarget(view)) {
      if (!imported) {
        throw new Error(`fate: Missing graph lookup for '${view.typeName}'.`);
      }
      imported.getSource(view);
      return;
    }
    const base = getBaseDataView(view);
    if (visitedViews.has(base) || (!register && checked.has(base))) {
      return;
    }
    if (register) {
      visitedViews.add(base);
      registerSourceByType(sources.getSource(view));
    } else {
      checked.add(base);
    }

    for (const [name, field] of Object.entries(view.fields)) {
      if (field === true) {
        continue;
      }
      if (isOwnerList(field)) {
        if (register) {
          const procedure = `${view.typeName}.${name}`;
          nested?.set(procedure, view.typeName);
          (ownerLists ??= new Map()).set(procedure, !!field.lookup);
        }
        for (const member of Object.values(field.views)) {
          if (register) {
            sources.getSource(member);
          }
          visit(member, false);
        }
      } else if (isDataView(field)) {
        if (isGraphTarget(field)) {
          throw new Error(`fate: Use reference() for graph field '${view.typeName}.${name}'.`);
        }
        if (register && field.kind === 'list' && (nested || liveListTypes)) {
          const procedure = `${view.typeName}.${name}`;
          nested?.set(procedure, view.typeName);
          liveListTypes?.set(procedure, field.typeName);
        }
        visit(field, register);
      } else if (isReference(field)) {
        visit(field.view, false);
      } else if (isResolverField(field) || isComputedField(field)) {
        validateFields ||= field.args !== undefined;
      }
    }
  };

  for (const [name, root] of Object.entries(roots)) {
    const config = normalizeRootConfig(root);
    const procedure = rootProcedureName(name, root);
    if ('views' in config.view) {
      rootLists.set(procedure, config.view);
      for (const member of Object.values<DataView<AnyRecord>>(config.view.views)) {
        sources.getSource(member);
        visit(member, false);
      }
      continue;
    }
    if (isGraphTarget(config.view)) {
      throw new Error('fate: Imported types are available by ID, not as named roots.');
    }
    const source = sources.getSource(config.view);
    visit(config.view, true);

    if (config.view.kind === 'list') {
      rootLists.set(procedure, {
        orderBy: getDataViewSourceConfig(config.view).orderBy,
        source,
        typeName: config.view.typeName,
      });
    } else {
      rootQueries.set(procedure, { source, view: config.view });
    }
  }

  // Custom operations can return registered views without exposing them by ID.
  const resultViews = new Map<string, Set<DataView<AnyRecord>>>();
  for (const { type } of [
    ...Object.values(mutations ?? {}),
    ...Object.values(queries ?? {}),
    ...Object.values(lists ?? {}),
  ]) {
    if (type) {
      resultViews.set(type, new Set());
    }
  }
  if (resultViews.size) {
    for (const { view } of sources.registry.keys()) {
      const views = resultViews.get(view.typeName);
      if (views) {
        views.add(getBaseDataView(view));
        visit(view, false);
      }
    }
    for (const view of visitedViews) {
      resultViews.get(view.typeName)?.add(view);
    }
    if (maxPageSize !== undefined) {
      for (const { type } of Object.values(mutations ?? {})) {
        if (!resultViews.get(type)?.size) {
          throw new Error(
            `fate: maxPageSize requires a registered mutation result view for '${type}'.`,
          );
        }
      }
    }
  }

  for (const name of rootQueries.keys()) {
    if (!queries?.[name]) {
      throw new Error(
        `Native fate root query '${name}' requires a matching resolver in createFateServer({ queries }).`,
      );
    }
  }

  const report: ReportError = (error, source, field) => {
    if (!onError || error instanceof FateRequestError || error instanceof FateFieldError) {
      return;
    }
    const failure = describeFailure(source);
    void Promise.resolve()
      .then(() => onError(error, field ? { ...failure, field } : failure))
      .catch(() => {
        // A failed reporter must not affect the request or live stream.
      });
  };

  const operationError = (error: unknown, operation?: ServerOperation) => {
    report(error, operation);
    return toProtocolError(error);
  };

  // A serializer can itself throw an error with non-JSON details.
  const encodingFailure = (error: unknown, operation: ServerOperation) => {
    report(error, operation);
    return { code: 'INTERNAL_ERROR', message: 'Internal server error.' } as const;
  };

  const observe =
    onOperation &&
    (({ kind, name, select, type }: FateOperation, ctx: RequestContext) =>
      notify(onOperation, {
        ctx,
        kind,
        name: kind === 'byId' ? type! : name!,
        select: [...select],
      }));

  const encodeResult = (
    operation: FateOperation,
    result: FateOperationResult,
    finish?: OperationFinish,
    readAt?: number,
    serialize = true,
  ) => {
    let encoded: string;
    try {
      result = operationResult(operation, result);
      if (
        readAt !== undefined &&
        operation.kind !== 'mutation' &&
        (result.ok || result.fieldErrors)
      ) {
        result = { ...result, readAt };
      }
      encoded = serialize ? JSON.stringify(result) : '';
    } catch (error) {
      result = {
        ...(operation.kind === 'mutation' &&
          (result.ok || result.committed) && { committed: true }),
        error: encodingFailure(error, operation),
        id: operation.id,
        ok: false,
      };
      encoded = JSON.stringify(result);
    }
    if (finish) {
      notify(
        finish,
        result.ok
          ? {}
          : {
              error: { code: result.error.code },
              ...(result.committed && { committed: true }),
            },
      );
    }
    return encoded;
  };

  const encoder = new TextEncoder();

  const streamResults = (
    signal: AbortSignal,
    operations: Array<FateOperation>,
    ctx: RequestContext,
    execute: (operation: FateOperation) => Promise<FateOperationResult>,
    readAt?: number,
  ) => {
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    const close = () => {
      output = undefined;
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      output?.error(signal.reason);
      close();
    };
    const stream = new ReadableStream<Uint8Array>({
      cancel: close,
      async start(controller) {
        output = controller;
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener('abort', abort, { once: true });
        try {
          // Start every read in the same turn so sources can still batch lookups.
          await Promise.all(
            operations.map(async (operation) => {
              const finish = observe?.(operation, ctx);
              const result = await execute(operation);
              if (output || finish) {
                const encoded = encodeResult(operation, result, finish, readAt, !!output);
                output?.enqueue(encoder.encode(encoded + '\n'));
              }
            }),
          );
          output?.close();
        } finally {
          close();
        }
      },
    });
    return new Response(stream, {
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/x-ndjson; charset=utf-8',
        vary: 'Accept',
      },
    });
  };

  const getContext = async (request: Request, adapterContext?: AdapterContext): Promise<Context> =>
    context ? await context({ adapterContext, request }) : (undefined as Context);

  const executeOperation = async (
    operation: FateOperation,
    ctx: Context,
    scope?: ReferenceScope & { batchByIds: boolean },
  ): Promise<FateOperationResult> => {
    try {
      const capture =
        fieldErrors && operation.kind !== 'mutation'
          ? sourceFailures(operation, report)
          : undefined;
      const collect = capture?.collect ?? unchanged;
      const input = {
        [aliasBudget]: createAliasBudget(),
        ...(scope && { [referenceScope]: scope }),
        ...(capture && { fieldFailure: capture.fieldFailure }),
        args: operation.args,
        maxPageSize,
        select: operation.select,
        selectionArgs: operation.selectionArgs,
      };

      if (validateFields && operation.kind !== 'mutation') {
        const args = prepareSelectionArgs(operation, rootFor(operation), true);
        input.selectionArgs = isPromise(args) ? await args : args;
      }
      if (operation.kind === 'byId') {
        if (!operation.type || !operation.ids) {
          throw new FateRequestError('BAD_REQUEST', 'byId operations require type and ids.');
        }

        const source = sourcesByType.get(operation.type);
        if (!source) {
          throw new FateRequestError('NOT_FOUND', `No source registered for '${operation.type}'.`);
        }

        if (operation.liveRow && !ownerLists?.get(operation.type + '.' + operation.liveRow.field)) {
          return { data: [], id: operation.id, ok: true };
        }
        const ids = operation.ids.map(String);
        const { registry } = sources;
        const data = await resolveReadByIds(
          {
            ctx,
            ids,
            input: operation.liveRow ? { ...input, [liveRow]: operation.liveRow } : input,
            registry,
            source,
          },
          scope?.batchByIds ? scope : undefined,
        );
        return { data: collect(data), id: operation.id, ok: true };
      }

      if (!operation.name) {
        throw new FateRequestError('BAD_REQUEST', `${operation.kind} operations require a name.`);
      }

      if (operation.kind === 'list' || operation.kind === 'query') {
        const custom = (operation.kind === 'list' ? lists : queries)?.[operation.name];
        if (custom) {
          if (custom.args !== undefined) {
            input.args =
              operation.kind === 'list'
                ? await parseListArgs(
                    custom.args,
                    input.args,
                    lists?.[operation.name]?.defaultSize,
                    maxPageSize,
                  )
                : await parseArgs(custom.args, input.args);
          } else if (operation.kind === 'list' && maxPageSize !== undefined) {
            input.args = pageArgs(
              input.args,
              connectionWindow(input.args, lists?.[operation.name]?.defaultSize, maxPageSize),
            );
          }
          return {
            data: collect(await custom.resolve({ ctx, input, select: operation.select })),
            id: operation.id,
            ok: true,
          };
        }

        if (operation.kind === 'query') {
          throw new FateRequestError('NOT_FOUND', `No query registered for '${operation.name}'.`);
        }

        const root = rootLists.get(operation.name);
        if (!root) {
          throw new FateRequestError('NOT_FOUND', `No list registered for '${operation.name}'.`);
        }
        if ('views' in root) {
          return {
            data: collect(await resolvePolymorphicList({ ctx, input, list: root, sources })),
            id: operation.id,
            ok: true,
          };
        }

        return {
          data: collect(
            await resolveConnection({
              ctx,
              input,
              maxPageSize,
              query: ({ ctx, cursor, direction, input, skip, take }) =>
                resolveSourcePage({
                  ctx,
                  cursor,
                  direction,
                  input,
                  orderBy: root.orderBy,
                  registry: sources.registry,
                  skip,
                  source: root.source,
                  take,
                }),
            }),
          ),
          id: operation.id,
          ok: true,
        };
      }

      const limit =
        operation.maxPageSize === undefined
          ? maxPageSize
          : pageLimit(operation.maxPageSize, maxPageSize);
      const target = imported?.writes.get(operation.name);
      if (target) {
        return await writeGraph(
          target,
          operation,
          ctx,
          scope?.graphRequest?.hops ?? 0,
          limit,
          report,
        );
      }
      const mutation = mutations?.[operation.name];
      if (!mutation) {
        throw new FateRequestError('NOT_FOUND', `No mutation registered for '${operation.name}'.`);
      }

      const mutationId = operation.mutation?.id ?? operation.mutationId;
      // Validate only on execution. A durable retry can replay an existing
      // receipt even if the configured page limit has changed since the write.
      const resolve = async (context: Context) => {
        if (operation.mutation?.replayOnly) {
          throw new FateRequestError('NOT_FOUND', 'Mutation receipt was not found.');
        }
        const selectionArgs =
          limit === undefined && !validateFields
            ? operation.selectionArgs
            : await prepareSelectionArgs(operation, rootFor(operation), validateFields, limit);
        // A durable write may have a transaction context of its own. Read its
        // result in a fresh scope, without sharing pre-write rows.
        const failures = imported ? sourceFailures(operation, report) : undefined;
        input.maxPageSize = limit;
        input.selectionArgs = selectionArgs;
        if (failures) {
          input.fieldFailure = failures.fieldFailure;
        }
        if (scope?.graphRequest) {
          input[referenceScope] = {
            batchByIds: false,
            ctx: context,
            graphRequest: scope.graphRequest,
            registry: sources.registry,
            writeResult: true,
          };
        }
        const result = await mutation.resolve({
          ctx: context,
          input: await parseInput(mutation.input, operation.input),
          ...(mutationId && { mutationId }),
          select: operation.select,
          selection: input,
          selectionArgs,
        });
        return failures ? failures.collect(result) : result;
      };
      if (operation.mutation && !idempotency) {
        throw new FateRequestError(
          'BAD_REQUEST',
          'fate: Configure createFateServer({ idempotency: createMutationIdempotency({ scope, store }) }) to accept persisted mutations. The store must commit mutation effects and receipts in the same database transaction.',
        );
      }
      return {
        data: operation.mutation
          ? await idempotency!.execute({
              ctx,
              identity: operation.mutation,
              input: operation.input,
              name: operation.name,
              resolve,
              select: operation.select,
              selectionArgs: operation.selectionArgs,
            })
          : await resolve(ctx),
        id: operation.id,
        ok: true,
      };
    } catch (error) {
      return {
        error: operationError(error, operation),
        id: operation.id,
        ok: false,
      };
    }
  };

  owners?.forEach((procedure) => {
    if (!nested?.has(procedure) || rootLists.has(procedure)) {
      throw new Error(`fate: ownerInvalidations requires a nested list, got '${procedure}'.`);
    }
    const graph = graphList(procedure);
    if (graph ? !graphLive(graph) : !liveBus?.invalidateOwner) {
      throw new Error(`fate: No live owner invalidation support for '${procedure}'.`);
    }
  });

  const manifest: FateServerManifest = {
    ...(owners && { ownerInvalidations: [...owners] }),
    lists: Object.fromEntries(
      [
        ...[...rootLists.entries()].map(
          ([name, entry]) => [name, { type: entry.typeName }] as const,
        ),
        ...Object.entries(lists ?? {}).map(
          ([name, list]) =>
            [
              name,
              {
                type: list.type ?? rootLists.get(name)?.typeName ?? 'Unknown',
              },
            ] as const,
        ),
      ].sort(([a], [b]) => a.localeCompare(b)),
    ),
    live: liveBus
      ? Object.fromEntries(
          [...sourcesByType.keys()]
            .filter((type) => {
              const source = imported?.byType.get(type);
              return !source || graphLive(source);
            })
            .sort()
            .map((type) => [type, true] as const),
        )
      : {},
    ...(liveBus ? { liveConnections: true as const } : null),
    mutations: Object.fromEntries(
      [
        ...Object.entries(mutations ?? {}).map(
          ([name, mutation]) => [name, { type: mutation.type }] as const,
        ),
        ...Array.from(
          imported?.writes ?? [],
          ([name, source]) => [name, { selected: true, type: source.view.typeName }] as const,
        ),
      ].sort(([a], [b]) => a.localeCompare(b)),
    ),
    queries: Object.fromEntries(
      [
        ...[...rootQueries.entries()].map(
          ([name, entry]) => [name, { type: entry.view.typeName }] as const,
        ),
        ...Object.entries(queries ?? {}).map(
          ([name, query]) =>
            [
              name,
              { type: query.type ?? rootQueries.get(name)?.view.typeName ?? 'Unknown' },
            ] as const,
        ),
      ].sort(([a], [b]) => a.localeCompare(b)),
    ),

    types: Object.fromEntries(
      [...sourcesByType.keys()].sort().map((type) => [type, true] as const),
    ),
  };

  if (imported && liveBus) {
    for (const procedure of Object.keys(manifest.lists)) {
      if (graphList(procedure)) {
        throw new Error(`fate: Conflicting owner for list '${procedure}'.`);
      }
    }
  }

  const rootFor = (operation: Operation): Root => {
    switch (operation.kind) {
      case 'list': {
        const name = operation.name!;
        const root = rootLists.get(name);
        const view = root && 'views' in root ? root : root?.source.view;
        const type = manifest.lists[name]?.type;
        return {
          defaultSize: lists?.[name]?.defaultSize,
          members: resultViews.get(type),
          view: view ?? (validateFields ? undefined : sourcesByType.get(type)?.view),
        };
      }
      case 'query': {
        const name = operation.name!;
        const type = manifest.queries[name]?.type;
        return {
          members: resultViews.get(type),
          view:
            rootQueries.get(name)?.view ??
            (validateFields ? undefined : sourcesByType.get(type)?.view),
        };
      }
      case 'mutation':
        return {
          members: resultViews.get(manifest.mutations[operation.name!]?.type),
          view: imported?.writes.get(operation.name!)?.view,
        };
      case 'subscribeScopedConnection':
      case 'subscribeConnection': {
        // Events can supply the list's node type or fall back to the subscriber's type.
        const { procedure, type } = operation;
        const declared = liveListTypes?.get(procedure) ?? manifest.lists[procedure]?.type;
        return {
          fallback: sourcesByType.get(type)?.view,
          view: sourcesByType.get(declared)?.view,
        };
      }
      default:
        return { view: sourcesByType.get(operation.type!)?.view };
    }
  };
  const checkComplexity = complexity && createComplexityCheck(complexity, maxPageSize, rootFor);

  // A changed cost estimate must not hide a committed result. Only probe
  // receipts on overflow, after the usual request and structural limits.
  const recoverBatch = async (
    operations: Array<FateOperation>,
    ctx: Context,
    overflow: FateRequestError,
    graphRequest: ReferenceScope['graphRequest'],
  ) => {
    const results = await Promise.all(
      operations.map(async (operation) => {
        const { mutation } = operation;
        if (!mutation) {
          return;
        }
        const result = await executeOperation(
          { ...operation, mutation: { ...mutation, replayOnly: true } },
          ctx,
          graphRequest && { batchByIds: false, ctx, graphRequest, registry: sources.registry },
        );
        if (result.ok || mutation.replayOnly || result.error.code !== 'NOT_FOUND') {
          return result;
        }
      }),
    );
    if (!results.some(Boolean)) {
      throw overflow;
    }
    // Never hold one receipt lock while acquiring another. A miss that fits
    // the remaining budget rechecks its receipt in the write transaction.
    try {
      checkComplexity!(operations.filter((_, index) => !results[index]));
    } catch (error) {
      if (!(error instanceof FateRequestError)) {
        throw error;
      }
      return operations.map(
        (operation, index) =>
          results[index] ?? {
            error: operationError(error, operation),
            id: operation.id,
            ok: false as const,
          },
      );
    }
    return results;
  };

  const liveScope = (
    ctx: Context,
    hops: number | undefined,
    signal: AbortSignal,
  ): ReferenceScope | undefined =>
    imported && {
      ctx,
      graphRequest: { hops: hops ?? 0, original: imported.original, signal },
      registry: sources.registry,
    };
  const policy =
    authorize && nested
      ? (ctx: Context, scope?: ReferenceScope) =>
          createLiveAuthorization<SourceContext, Context>(
            authorize,
            sources.registry,
            sourcesByType,
            nested,
            manifest.lists,
            ctx,
            report,
            scope,
          )
      : undefined;
  const controls = policy
    ? new WeakMap<
        Request,
        { adapterContext?: AdapterContext; check: Promise<ReturnType<typeof policy>> }
      >()
    : undefined;

  const createQueue = createLiveScheduler(maxConcurrentReads);
  const liveConnections = new Map<string, LiveConnection<Context>>();
  const cleanupLiveConnection = (connectionId: string) => {
    const connection = liveConnections.get(connectionId);
    if (!connection) {
      return;
    }

    connection.closed = true;
    liveConnections.delete(connectionId);
    for (const subscription of connection.subscriptions.values()) {
      try {
        abortSubscription(connection, subscription);
      } catch {
        // A broken custom bus disposer must not strand the remaining listeners.
      }
    }
    connection.subscriptions.clear();
    if (connection.heartbeat) {
      clearTimeout(connection.heartbeat);
      connection.heartbeat = undefined;
    }
    try {
      connection.controller?.close();
    } catch {
      // The stream may already be closed by the runtime.
    }
    connection.detach();
  };

  const isActive = (connection: LiveConnection<Context>) => {
    if (connection.session && Date.now() >= connection.session.expiresAt) {
      cleanupLiveConnection(connection.id);
    }
    return !connection.closed;
  };

  const getLiveSession = (ctx: Context, connection?: LiveConnection<Context>) => {
    if (session === undefined) {
      return;
    }
    const value = session({ ctx });
    // Only a matching session can change the lifetime of an open stream.
    if (
      !value ||
      typeof value.key !== 'string' ||
      !value.key ||
      (connection && (connection.closed || value.key !== connection.session?.key))
    ) {
      throw new FateRequestError('UNAUTHORIZED', 'Live session unavailable.');
    }
    const { expiresAt, key, signal } = value;
    const now = Date.now();
    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now ||
      (signal !== undefined && signal?.aborted !== false) ||
      (connection?.session &&
        (expiresAt < connection.session.expiresAt || connection.session.expiresAt <= now))
    ) {
      if (connection) {
        cleanupLiveConnection(connection.id);
      }
      throw new FateRequestError('UNAUTHORIZED', 'Live session expired.');
    }
    // A renewal must open a fresh stream. Never extend the original deadline.
    return { expiresAt, key, signal };
  };

  const sendLiveMessage = (connection: LiveConnection<Context>, message: string) => {
    if (connection.closed || !connection.controller) {
      return;
    }

    if ((connection.controller.desiredSize ?? 0) <= 0) {
      cleanupLiveConnection(connection.id);
      return;
    }
    try {
      const payload = encoder.encode(message);
      // A read can outlive its session even before the timer gets a turn.
      if (isActive(connection)) {
        connection.controller.enqueue(payload);
      }
    } catch {
      cleanupLiveConnection(connection.id);
    }
  };

  const sendLiveComment = (connection: LiveConnection<Context>, message: string) => {
    if (
      connection.closed ||
      !connection.controller ||
      (connection.controller.desiredSize ?? 0) <= 0
    ) {
      return;
    }

    try {
      connection.controller.enqueue(encoder.encode(sseComment(message)));
    } catch {
      cleanupLiveConnection(connection.id);
    }
  };

  const enqueueLiveItem = (connection: LiveConnection<Context>, item: LiveQueueItem) => {
    if (connection.closed || item.subscription.controller.signal.aborted) {
      return;
    }

    const queue = (connection.queue ??= createQueue({
      finish: (item) => finishLiveSubscription(connection, item.operation.id, item.subscription),
      resolve: (item) => resolveLiveItem(connection, item),
      send: (message) => sendLiveMessage(connection, message),
      writable: () => !connection.closed && (connection.controller?.desiredSize ?? 0) > 0,
    }));
    if (queue.size >= liveMaxQueueSize) {
      cleanupLiveConnection(connection.id);
      return;
    }

    queue.add(item);
  };

  const finishLiveSubscription = (
    connection: LiveConnection<Context>,
    id: string,
    subscription: LiveServerSubscription,
  ) => {
    if (
      subscription.completed &&
      !subscription.items?.size &&
      connection.subscriptions.get(id) === subscription
    ) {
      connection.subscriptions.delete(id);
    }
  };

  const resolveLiveItem = async (
    connection: LiveConnection<Context>,
    item: LiveQueueItem,
  ): Promise<string | undefined> => {
    try {
      if (item.relayed) {
        return sse(item.relayed, report);
      }
      if (item.kind === 'error') {
        throw item.error;
      }
      const scope =
        imported && liveScope(connection.ctx, connection.hops, item.subscription.controller.signal);
      if (item.kind === 'entity') {
        const { event, operation, source } = item;
        const select = item.filter(event.changed);
        if (select?.length === 0) {
          return;
        }

        const input = {
          ...(scope && { [referenceScope]: scope }),
          [aliasBudget]: createAliasBudget(),
          maxPageSize,
          select: select ?? operation.select,
          selectionArgs: operation.selectionArgs,
        };
        const capture =
          fieldErrors && operation.fieldErrors === true
            ? sourceFailures(operation, report)
            : undefined;
        const data =
          event.type === 'delete'
            ? null
            : await resolveLiveSourceData({
                ctx: connection.ctx,
                id: event.id,
                input: capture ? { ...input, fieldFailure: capture.fieldFailure } : input,
                registry: sources.registry,
                source,
              });

        if (item.subscription.controller.signal.aborted) {
          return;
        }
        return sse(
          {
            event: livePayload(event, capture ? capture.collect(data) : data, select ?? undefined),
            id: operation.id,
            kind: 'next',
          },
          report,
          event.eventId,
        );
      }

      const { event, operation } = item;
      const root = rootLists.get(operation.procedure);
      if (
        event.type === 'updateNode' ||
        (root && 'views' in root) ||
        ownerLists?.has(operation.procedure)
      ) {
        let update: FateLiveConnectionEvent = { type: 'invalidate' };
        if (
          event.type === 'updateNode' &&
          operation.rowUpdates === true &&
          ownerLists?.get(operation.procedure)
        ) {
          update = await readLiveRow(operation, event, async (read) => {
            const request = { ...read, id: operation.id };
            checkComplexity?.([request]);
            const result = await executeOperation(
              request,
              connection.ctx,
              scope && { ...scope, batchByIds: false },
            );
            return result.ok ? result.data : undefined;
          });
          if (item.subscription.controller.signal.aborted) {
            return;
          }
        }
        // Membership is decided by the list query in the subscriber's context.
        return sse({ event: update, id: operation.id, kind: 'connection' }, report, event.eventId);
      }
      const nodeType = event.nodeType ?? operation.type;
      const source = nodeType ? sourcesByType.get(nodeType) : null;
      const capture =
        fieldErrors && operation.fieldErrors === true
          ? sourceFailures(operation, report)
          : undefined;
      const node =
        event.type === 'deleteEdge' || event.type === 'invalidate'
          ? null
          : source
            ? await resolveLiveSourceData({
                ctx: connection.ctx,
                id: event.id,
                input: {
                  ...(scope && { [referenceScope]: scope }),
                  ...(capture && { fieldFailure: capture.fieldFailure }),
                  [aliasBudget]: createAliasBudget(),
                  maxPageSize,
                  select: operation.select,
                  selectionArgs: operation.selectionArgs,
                },
                registry: sources.registry,
                source,
              })
            : null;

      if (item.subscription.controller.signal.aborted) {
        return;
      }
      if (
        event.type !== 'invalidate' &&
        (!nodeType || (event.type !== 'deleteEdge' && node == null))
      ) {
        throw new FateRequestError(
          'NOT_FOUND',
          `No source registered for live connection node type '${nodeType}'.`,
        );
      }

      return sse(
        {
          event: liveConnectionPayload(event, capture ? capture.collect(node) : node),
          id: operation.id,
          kind: 'connection',
        },
        report,
        event.eventId,
      );
    } catch (error) {
      if (!item.subscription.controller.signal.aborted) {
        const { operation } = item;
        const id = operation.id;
        try {
          return sse({ error: operationError(error, operation), id, kind: 'error' }, report);
        } catch (error_) {
          return sse({ error: encodingFailure(error_, operation), id, kind: 'error' }, report);
        }
      }
    }
  };

  const subscribeLiveOperation = (
    connection: LiveConnection<Context>,
    operation: FateLiveSubscribeOperation,
    subscription: LiveServerSubscription,
    waitUntil?: WaitUntil,
  ) => {
    const entityId = policy ? String(operation.entityId) : operation.entityId;
    const source = sourcesByType.get(operation.type)!;
    const unique = new Set(operation.select);
    if (unique.size !== operation.select.length) {
      operation = { ...operation, select: [...unique] };
    }
    const filter = createLiveSelection(operation.select, source.id);
    const enqueue = (event: LiveSourceEvent) =>
      enqueueLiveItem(connection, {
        event,
        filter,
        kind: 'entity',
        operation,
        source,
        subscription,
      });
    if (liveBus!.listen) {
      subscription.unsubscribe = liveBus!.listen(operation.type, entityId, enqueue, {
        lastEventId: operation.lastEventId,
        signal: subscription.controller.signal,
      });
      return;
    }

    const task = (async () => {
      try {
        const iterable = liveBus!.subscribe(operation.type, entityId, {
          lastEventId: operation.lastEventId,
          signal: subscription.controller.signal,
        });

        for await (const [event] of iterable) {
          enqueue(event);
        }
      } catch (error) {
        enqueueLiveItem(connection, { error, kind: 'error', operation, subscription });
      } finally {
        subscription.completed = true;
        finishLiveSubscription(connection, operation.id, subscription);
      }
    })();
    waitUntil?.(task);
  };

  const subscribeLiveConnectionOperation = (
    connection: LiveConnection<Context>,
    operation: FateLiveConnectionSubscribeOperation,
    subscription: LiveServerSubscription,
    scopedOnly: boolean,
    ownerId: string | undefined,
    waitUntil?: WaitUntil,
  ) => {
    subscription.topic = liveConnectionTopic(operation.procedure, operation.args);
    const bus = liveBus!;
    const target = {
      args: operation.args,
      procedure: operation.procedure,
      ...(ownerId && { ownerId }),
    };
    const listen = scopedOnly ? bus.listenScopedConnection : bus.listenConnection;
    if (scopedOnly && !listen) {
      throw new FateRequestError('FORBIDDEN', 'Live subscription refused.');
    }
    if (listen) {
      subscription.unsubscribe = listen.call(
        bus,
        target,
        (event) => {
          enqueueLiveItem(connection, {
            event,
            kind: 'connection',
            operation,
            subscription,
          });
        },
        {
          lastEventId: operation.lastEventId,
          signal: subscription.controller.signal,
        },
      );
      return;
    }

    const task = (async () => {
      try {
        const iterable = liveBus!.subscribeConnection(target, {
          lastEventId: operation.lastEventId,
          signal: subscription.controller.signal,
        });

        for await (const [event] of iterable) {
          enqueueLiveItem(connection, { event, kind: 'connection', operation, subscription });
        }
      } catch (error) {
        enqueueLiveItem(connection, { error, kind: 'error', operation, subscription });
      } finally {
        subscription.completed = true;
        finishLiveSubscription(connection, operation.id, subscription);
      }
    })();
    waitUntil?.(task);
  };

  const controlLiveConnection = async (
    request: Request,
    adapterContext?: AdapterContext,
  ): Promise<FateProtocolResponse> => {
    const body = assertLiveControlRequest(await parseJSON(request, maxBodyBytes, maxOperations));
    const connection = liveConnections.get(body.connectionId);
    if (!connection || connection.closed) {
      throw new FateRequestError('NOT_FOUND', 'Live connection not found.');
    }

    // The native client can split an oversized control batch and retry.
    checkComplexity?.(body.operations, body.operations.length > 1 ? 413 : 400);
    let ctx = connection.ctx;
    if (connection.session) {
      // Order controls on this stream through session validation. The map
      // below reserves all IDs synchronously before the next control resumes.
      const previous = connection.admission;
      const { promise, resolve } = Promise.withResolvers<void>();
      connection.admission = promise;
      try {
        if (previous) {
          await previous;
        }
        ctx = await getContext(request, adapterContext);
        getLiveSession(ctx, connection);
      } finally {
        if (connection.admission === promise) {
          connection.admission = undefined;
        }
        resolve();
      }
    }
    const check = policy?.(ctx, liveScope(ctx, connection.hops, request.signal));
    const waitUntil = getWaitUntil(adapterContext);
    const results = await Promise.all(
      body.operations.map(async (operation): Promise<FateOperationResult> => {
        const { id } = operation;
        let subscription: LiveServerSubscription | undefined;
        try {
          if (connection.closed) {
            throw new FateRequestError('NOT_FOUND', 'Live connection not found.');
          }
          if (operation.kind === 'subscribe' && !sourcesByType.has(operation.type)) {
            throw new FateRequestError(
              'NOT_FOUND',
              `No source registered for '${operation.type}'.`,
            );
          }
          const previous = connection.subscriptions.get(id);
          if (previous) {
            connection.subscriptions.delete(id);
            abortSubscription(connection, previous);
          }
          if (operation.kind === 'unsubscribe') {
            return { data: null, id, ok: true };
          }

          if (connection.subscriptions.size >= maxSubscriptions) {
            throw new FateRequestError('BAD_REQUEST', 'Too many live subscriptions.');
          }

          const graph =
            operation.kind === 'subscribe'
              ? imported?.byType.get(operation.type)
              : graphList(operation.procedure);
          if (
            graph &&
            (graphLive(graph) !== true ||
              (operation.kind !== 'subscribe' &&
                liveListTypes?.get(operation.procedure) !== operation.type))
          ) {
            throw new FateRequestError('FORBIDDEN', 'Live subscription refused.');
          }
          // Reserve the ID before awaiting policy. A replacement, unsubscribe
          // or disconnect while authorization is pending must win.
          subscription = {
            controller: new AbortController(),
            nested: operation.select.some((path) => path.includes('.')),
          };
          connection.subscriptions.set(id, subscription);
          const { signal } = subscription.controller;
          if (validateFields) {
            const selectionArgs = await prepareSelectionArgs(operation, rootFor(operation), true);
            operation = { ...operation, selectionArgs };
          }
          let ownerId: string | undefined;
          let scopedOnly = operation.kind === 'subscribeScopedConnection';
          if (operation.kind === 'subscribe') {
            if (
              check &&
              !(await check({
                id: String(operation.entityId),
                kind: 'entity',
                type: operation.type,
              }))
            ) {
              throw new FateRequestError('FORBIDDEN', 'Live subscription refused.');
            }
          } else {
            const { procedure } = operation;
            const schema = lists?.[procedure]?.args;
            if (check || schema !== undefined) {
              const filters =
                schema === undefined ? operation.args : await parseFilters(schema, operation.args);
              const args = normalizeConnectionArgs(filters) ?? {};
              if (check && !(await check({ args, kind: 'connection', procedure }))) {
                throw new FateRequestError('FORBIDDEN', 'Live subscription refused.');
              }
              operation = { ...operation, args };
              scopedOnly ||=
                !!check && !signal.aborted && !(await check({ kind: 'global', procedure }));
            }
            if (owners?.has(procedure) && !signal.aborted) {
              const id = listOwnerScope(operation, request);
              if (
                id &&
                (!check ||
                  Object.keys(operation.args!).length === 1 ||
                  (await check({ args: { id }, kind: 'connection', procedure })))
              ) {
                ownerId = id;
              }
            }
          }
          // Only check authorized topics once their listeners are attached.
          // The host clock cannot establish a remote graph owner's read position.
          const since = operation.resume || graph ? undefined : operation.since;
          let missed = operation.resume && !!(graph || liveBus?.recoverOnReconnect);
          // Context, filters and topic checks may finish after the stream ends.
          if (!signal.aborted && isActive(connection)) {
            if (graph) {
              await subscribeGraph(
                connection,
                operation,
                imported!.byType.get(operation.type)!,
                subscription,
                (item) => enqueueLiveItem(connection, item),
                maxPageSize,
                !!fieldErrors,
                scopedOnly,
                ownerId,
                () => cleanupLiveConnection(connection.id),
              );
            } else if (operation.kind === 'subscribe') {
              subscribeLiveOperation(connection, operation, subscription, waitUntil);
              if (since !== undefined && liveBus?.hasPublishedSince && !signal.aborted) {
                missed = liveBus.hasPublishedSince(
                  liveEntityTopic(operation.type, operation.entityId),
                  since,
                );
              }
            } else {
              subscribeLiveConnectionOperation(
                connection,
                operation,
                subscription,
                scopedOnly,
                ownerId,
                waitUntil,
              );
              if (since !== undefined && liveBus?.hasPublishedSince && !signal.aborted) {
                const { procedure } = operation;
                missed =
                  liveBus.hasPublishedSince(subscription.topic!, since) ||
                  (!!ownerId &&
                    liveBus.hasPublishedSince(liveOwnerTopic(procedure, ownerId), since)) ||
                  (!scopedOnly &&
                    liveBus.hasPublishedSince(liveGlobalConnectionTopic(procedure), since));
              }
            }
          }
          // A custom bus may synchronously replay events and close the stream.
          if (signal.aborted) {
            subscription.unsubscribe?.();
          }
          return { data: missed ? { missed: true } : null, id, ok: true };
        } catch (error) {
          if (subscription && !subscription.controller.signal.aborted) {
            connection.subscriptions.delete(id);
            abortSubscription(connection, subscription);
          }
          return { error: operationError(error, operation), id, ok: false };
        }
      }),
    );
    // A later registration may have closed the stream. Never ask the client
    // to recover earlier subscriptions from an expired batch.
    if (connection.session && !isActive(connection)) {
      throw new FateRequestError('UNAUTHORIZED', 'Live session expired.');
    }
    return { results, version: 4 };
  };

  const server: FateServer<
    NativeFateAPI<Roots, Queries, Lists, Mutations, Graphs>,
    AdapterContext
  > = {
    async authorizeTopic({ adapterContext, request, topic }) {
      if (!policy || !controls) {
        return false;
      }
      const target = parseLiveTopic(topic, owners);
      if (
        !target ||
        (target.kind === 'entity' ? imported?.byType.has(target.type) : graphList(target.procedure))
      ) {
        return false;
      }
      if (target.kind === 'connection' && !topic.startsWith('owner:')) {
        const schema = lists?.[target.procedure]?.args;
        if (schema !== undefined) {
          try {
            const args = await parseFilters(schema, target.args);
            // The connector already chose its channel. Never approve a different one.
            if (liveConnectionTopic(target.procedure, args) !== topic) {
              return false;
            }
          } catch (error) {
            report(error, target);
            return false;
          }
        }
      }
      let control = controls.get(request);
      if (!control || control.adapterContext !== adapterContext) {
        const check = getContext(request, adapterContext).then(policy, (error: unknown) => {
          report(error);
          throw error;
        });
        control = { adapterContext, check };
        controls.set(request, control);
      }
      return (await control.check)(target);
    },
    async handleLiveRequest(request, adapterContext) {
      try {
        if (!liveBus) {
          throw new FateRequestError('NOT_FOUND', 'Live views are not enabled.');
        }

        const url = imported || request.method === 'GET' ? new URL(request.url) : undefined;
        const name = url?.searchParams.get('graph');
        if (imported && name != null) {
          const owner = imported.owners.get(name);
          if (!owner || typeof owner.live !== 'function' || !policy || !nested) {
            throw new FateRequestError('NOT_FOUND', 'Unknown live graph.');
          }
          const body =
            request.method === 'POST'
              ? await parseJSON(request, maxBodyBytes, maxOperations)
              : undefined;
          const ctx = await getContext(request, adapterContext);
          const session = getLiveSession(ctx);
          const hops = Number(request.headers.get('x-fate-hops') ?? 0);
          const check = policy(ctx, liveScope(ctx, hops, request.signal));
          return await forwardGraphStream(request, {
            body,
            check,
            ctx,
            hops,
            nested,
            owner,
            owners,
            session,
            sources: imported.byType,
          });
        }
        if (request.method === 'POST') {
          return Response.json(await controlLiveConnection(request, adapterContext), {
            headers: jsonHeaders,
          });
        }

        if (request.method !== 'GET' || url?.searchParams.has('connectionId')) {
          throw new FateRequestError('BAD_REQUEST', 'Invalid fate live request.');
        }

        const ctx = await getContext(request, adapterContext);
        const binding = getLiveSession(ctx);
        if (request.signal.aborted) {
          throw new FateRequestError('BAD_REQUEST', 'Live request was aborted.', { status: 499 });
        }
        if (liveConnections.size >= maxConnections) {
          throw new FateRequestError('INTERNAL_ERROR', 'Live service unavailable.', {
            status: 503,
          });
        }

        const connectionId = crypto.randomUUID();
        const abortLive = () => cleanupLiveConnection(connectionId);
        const signal = binding?.signal
          ? AbortSignal.any([request.signal, binding.signal])
          : request.signal;

        const stream = new ReadableStream<Uint8Array>({
          cancel: abortLive,
          pull() {
            liveConnections.get(connectionId)?.queue?.pull();
          },
          start(controller) {
            const connection: LiveConnection<Context> = {
              closed: false,
              controller,
              ctx,
              detach: () => signal.removeEventListener('abort', abortLive),
              id: connectionId,
              ...(imported && { hops: Number(request.headers.get('x-fate-hops') ?? 0) }),
              session: binding,
              subscriptions: new Map(),
            };
            liveConnections.set(connectionId, connection);
            signal.addEventListener('abort', abortLive, { once: true });
            controller.enqueue(encoder.encode(`event: ready\ndata: ${connectionId}\n\n`));

            // Wake at the earlier of the heartbeat and the session deadline.
            const schedule = () => {
              const delay = binding ? Math.min(25_000, binding.expiresAt - Date.now()) : 25_000;
              connection.heartbeat = setTimeout(() => {
                if (!isActive(connection)) {
                  return;
                }
                sendLiveComment(connection, 'heartbeat');
                if (!connection.closed) {
                  schedule();
                }
              }, delay);
            };
            schedule();
          },
        });

        return new Response(stream, { headers: sseHeaders });
      } catch (error) {
        const protocolError = operationError(error);
        return Response.json(
          {
            results: [{ error: protocolError, id: 'live', ok: false }],
            version: 4,
          } satisfies FateProtocolResponse,
          {
            headers: jsonHeaders,
            status: error instanceof FateRequestError ? error.status : 500,
          },
        );
      }
    },
    async handleRequest(request, adapterContext) {
      let pending: Array<OperationFinish | undefined> | undefined;
      try {
        const body = assertProtocolRequest(
          await parseJSON(request, maxBodyBytes, maxOperations),
          maxIds,
        );
        const readsOnly = !body.operations.some((op) => op.kind === 'mutation');
        let overflow: FateRequestError | undefined;
        try {
          checkComplexity?.(body.operations, readsOnly && body.operations.length > 1 ? 413 : 400);
        } catch (error) {
          if (
            !(error instanceof FateRequestError) ||
            (!idempotency && !imported?.writes.size) ||
            !complexity?.complexity ||
            !body.operations.some((op) => op.mutation)
          ) {
            throw error;
          }
          const { breadth, depth } = complexity;
          if (breadth || depth) {
            createComplexityCheck({ breadth, depth }, maxPageSize, rootFor)(body.operations);
          }
          overflow = error;
        }
        // Context can open a transaction or preload data before a resolver runs.
        const readAt = liveBus ? Date.now() : undefined;
        const ctx = await getContext(request, adapterContext);
        const graphRequest = imported && {
          hops: Number(request.headers.get('x-fate-hops') ?? 0),
          original: imported.original,
          signal: request.signal,
        };
        // Time a receipt probe and any subsequent execution as a single operation.
        if (overflow && observe) {
          pending = body.operations.map((operation) =>
            operation.mutation ? observe(operation, ctx) : undefined,
          );
        }
        const receipts = overflow
          ? await recoverBatch(body.operations, ctx, overflow, graphRequest)
          : undefined;
        const observed = pending;
        pending = undefined;
        const scope = readsOnly
          ? {
              batchByIds: body.operations.length > 1,
              ctx,
              graphRequest,
              registry: sources.registry,
            }
          : undefined;
        if (streaming && scope?.batchByIds && acceptsNDJSON(request.headers.get('accept'))) {
          return streamResults(
            request.signal,
            body.operations,
            ctx,
            (operation) => executeOperation(operation, ctx, scope),
            readAt,
          );
        }
        const results = await Promise.all(
          body.operations.map(async (operation, index) => {
            const finish =
              observed && operation.mutation ? observed[index] : observe?.(operation, ctx);
            const result =
              receipts?.[index] ??
              (await executeOperation(
                operation,
                ctx,
                scope ??
                  (graphRequest && {
                    batchByIds: false,
                    ctx,
                    graphRequest,
                    registry: sources.registry,
                  }),
              ));
            return encodeResult(operation, result, finish, readAt);
          }),
        );
        return new Response(`{"results":[${results.join(',')}],"version":4}`, {
          headers:
            streaming && scope?.batchByIds ? { ...jsonHeaders, vary: 'Accept' } : jsonHeaders,
        });
      } catch (error) {
        const protocolError = operationError(error);
        if (pending) {
          for (const finish of pending) {
            if (finish) {
              notify(finish, { error: { code: protocolError.code } });
            }
          }
        }
        return Response.json(
          {
            results: [{ error: protocolError, id: 'request', ok: false }],
            version: 4,
          } satisfies FateProtocolResponse,
          {
            headers: jsonHeaders,
            status: error instanceof FateRequestError ? error.status : 500,
          },
        );
      }
    },
    manifest,
  };

  Object.defineProperty(server, serverViews, {
    value: (type: string) => {
      const source = sourcesByType.get(type);
      if (source?.id !== 'id') {
        return;
      }
      const executor = sources.registry.get(source);
      if (executor?.byIds || executor?.byId || getBinding(source)) {
        return source.view;
      }
    },
  });
  return server;
}

/** Adapts a fate server to the Fetch API so it can handle a Request and return a Response. */
export function createFateFetchHandler<AdapterContext>(
  server: FateServer<unknown, AdapterContext>,
): (request: Request, adapterContext?: AdapterContext) => Promise<Response> {
  return (request, adapterContext) => {
    const url = new URL(request.url);
    return url.pathname.endsWith('/live')
      ? server.handleLiveRequest(request, adapterContext)
      : server.handleRequest(request, adapterContext);
  };
}

/** Adapts a fate server to a Hono route handler. */
export function createHonoFateHandler<Context>(
  server: FateServer<unknown, Context>,
): (context: Context & { req: { raw: Request } }) => Promise<Response> {
  return (context) => {
    const url = new URL(context.req.raw.url);
    return url.pathname.endsWith('/live')
      ? server.handleLiveRequest(context.req.raw, context)
      : server.handleRequest(context.req.raw, context);
  };
}
