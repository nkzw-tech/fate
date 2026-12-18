import { hasAliases, withAliasSupport } from './alias-transport.ts';
import { alias } from './alias.ts';
import {
  aliasedField,
  fieldAppliesTo,
  isAliasedSelection,
  isAliasedView,
  schemaField,
} from './alias.ts';
import { filterConnectionArgs, hashArgs, resolvedArgsFromPlan, scopeArgsPayload } from './args.ts';
import ViewDataCache, { type ViewDependencies } from './cache.ts';
import type { ClientStateReference, ClientStateSnapshot } from './client-persistence.ts';
import {
  clientMutationBuilder,
  type ClientDefinition,
  type ClientDefinitionOf,
  type ClientDefinitionShape,
  type ClientSchema,
  type ClientMutationBuilder,
  type ClientMutationDefinition,
  type ExtendedClient,
} from './client-schema.ts';
import ClientState, { recordPaths, type ClientStateWrite } from './client-state.ts';
import {
  createDeferred,
  getDeferredMetadata,
  getDeferredSelection,
  isDeferred,
  isDeferredSelection,
} from './defer.ts';
import {
  boundaryMode,
  isBoundary,
  type FieldError,
  type ErrorBoundary,
  type BoundaryMode,
  type BoundaryValue,
} from './error-boundary.ts';
import {
  isFieldFailure,
  boundaryFor,
  fieldResult,
  findFieldFailure,
  getPartial,
  projectFields,
  partialError,
  recoverFields,
  selectedErrors,
} from './field-errors.ts';
import { argumentFieldKey, getFieldKey, getStoragePath } from './field-key.ts';
import {
  decodeClientHydrationState,
  encodeHydrationValue,
  resolveHydrationLimits,
  type ClientHydrationState,
  type FateDehydratedState,
  type HydrationLimitOptions,
  type HydrationLimits,
  type HydrateOptions,
} from './hydration.ts';
import { keyPart, keyParts } from './key.ts';
import {
  extendListWindow,
  getListEntries,
  getListPageSize,
  getListWindow,
  getListWindowKey,
  nestedWindowKey,
  nestedWindowScope,
} from './list.ts';
import { CoverageSelection } from './mask.ts';
import {
  collectImplicitSelectedPaths,
  FateMutations,
  getRegisteredOptimisticUpdater,
  InsertPosition,
  MutationActionsFor,
  MutationFunction,
  MutationFunctionsFor,
  type MutationInsertion,
  type MutationRemoval,
  type ResolvedRemoval,
  type ResolvedInsertion,
  type ResolvedMutationInsertion,
  type InvalidationTarget,
  type MutationCommand,
  wrapAction,
  wrapMutation,
} from './mutation.ts';
import { createNodeRef, getNodeRefId, isNodeRef } from './node-ref.ts';
import {
  normalizationInput,
  normalizationReadContext,
  type NormalizationInput,
} from './normalization-input.ts';
import OperationLifetime, { type RetainHandle } from './operation-lifetime.ts';
import { observeTransport, type OperationListener } from './operation-observer.ts';
import {
  hasNewerOptimisticDescendant,
  isOptimisticFieldKey,
  isSnapshotRevision,
  latestOptimisticRevision,
  mergeOptimisticAcknowledgements,
  optimisticDeletionRevision,
  optimisticFieldKey,
  optimisticIncarnationFloor,
  optimisticSnapshotKey,
  preserveNewerOptimisticFields,
  readOptimisticField,
  readOptimisticSnapshot,
  reconcileOptimisticDeletion,
} from './optimistic-snapshot.ts';
import type {
  MutationIdentity,
  Persistence,
  PersistenceRuntime,
  PersistenceSession,
  RequestPersistenceOptions,
} from './persistence-types.ts';
import {
  FateEntityError,
  FateLiveListError,
  FateRequestError,
  type FateLiveConnectionEvent,
} from './protocol.ts';
import {
  abortable,
  readControl,
  SharedReads,
  validateTimeout,
  getAbortReason,
  throwIfAborted,
} from './read-control.ts';
import { isRecord, setRecordValue } from './record.ts';
import { recycleViewResult } from './recycle-view.ts';
import {
  assignViewTag,
  createRefWithViewNames,
  getRootViewNames,
  parseEntityId,
  toEntityId,
} from './ref.ts';
import { expandRefetchSelection, getRefetchFields, resolveRefetchArgs } from './refetch.ts';
import RenderReadErrors from './render-read-errors.ts';
import {
  createRequestDescriptor,
  getReadKey,
  selectionKey,
  getPaginationArgsInfo,
  getRootListWindowKey,
  getViewSignature,
  resolveSelectionPlan,
  type ListRequestDescriptor,
  type QueryRequestDescriptor,
  type ValueRequestDescriptor,
  type RequestDescriptor,
  type RequestItemDescriptor,
} from './request-descriptor.ts';
import {
  createRequestObserver,
  type RequestObserver,
  type RequestStateOptions,
} from './request-observer.ts';
import FateRequestPromise from './request-promise.ts';
import { clientRoot } from './root.ts';
import { compileSelectionTree, type SelectionTree } from './selection-tree.ts';
import {
  deferredRetentionKey,
  getDeferredSelectionPlan,
  getSelectionPlan,
  type DeferredRetention,
  type SelectionPlan,
} from './selection.ts';
import {
  compileListKey,
  coversPath,
  expandStalePaths,
  getListKey,
  List,
  mergePreservingExisting,
  parseListKey,
  readRecordPath,
  Store,
  type StorePreview,
} from './store.ts';
import { Transport } from './transport.ts';
import {
  SelectionArgs,
  ConnectionMetadata,
  ConnectionTag,
  isViewTag,
  ViewResult,
  ViewsTag,
  ViewPayload,
  type AnyRecord,
  type CheckedRequest,
  type Deferred,
  type Entity,
  type EntityId,
  type FateThenable,
  type MutationMapFromDefinitions,
  type Pagination,
  type Request,
  type RequestResult,
  type RelationDescriptor,
  type Selection,
  type TypeConfig,
  type View,
  type ViewData,
  type ViewRef,
  type PartialViewSnapshot,
  type ViewSnapshot,
  type ViewEntity,
  type ViewEntityName,
  type ViewSelection,
  FateRoots,
  MutationDefinition,
  RootDefinition,
} from './types.ts';
import { mergeViewCoverage, ViewCoverageBuilder, type ViewCoverage } from './view-coverage.ts';
import {
  addViewName,
  viewNamesForType,
  getViewNames,
  getViewPayloadEntries,
  hasMismatchedViewParameters,
  resolveView,
} from './view.ts';
import { isTypeBranch } from './viewFor.ts';
import { resolveConditionalSelection } from './when.ts';

/**
 * Strategy used when resolving a request.
 */
const viewNamesKeys = new WeakMap<ReadonlySet<string>, string>();
const getViewNamesKey = (names: ReadonlySet<string>) => {
  let key = viewNamesKeys.get(names);
  if (key === undefined) {
    key = [...names].sort().join(',');
    viewNamesKeys.set(names, key);
  }
  return key;
};

const splitPaths = new Map<string, ReadonlyArray<string>>();
const splitPath = (path: string) => {
  let parts = splitPaths.get(path);
  if (!parts) {
    parts = path.split('.');
    splitPaths.set(path, parts);
  }
  return parts;
};

const selectionEntries = new WeakMap<object, ReadonlyArray<[string, unknown]>>();

type NestedSelection = Readonly<{ hasArgsOnly: boolean; nextSelection: AnyRecord }>;
const nestedSelections = new WeakMap<AnyRecord, NestedSelection>();
const getNestedSelection = (selection: AnyRecord): NestedSelection => {
  let nested = nestedSelections.get(selection);
  if (!nested) {
    const { args, ...withoutArgs } = selection;
    const hasFields = Object.keys(withoutArgs).length > 0;
    nested = {
      hasArgsOnly: Boolean(args) && typeof args === 'object' && !hasFields,
      nextSelection: hasFields ? withoutArgs : selection,
    };
    nestedSelections.set(selection, nested);
  }
  return nested;
};

type RelationshipName<T> =
  NonNullable<T> extends ReadonlyArray<infer Item>
    ? RelationshipName<Item>
    : NonNullable<T> extends Entity
      ? NonNullable<T>['__typename']
      : never;

export type OwnerRelation<T extends Entity, Name extends string> = Readonly<{
  field: { [K in keyof T]-?: Name extends RelationshipName<T[K]> ? K : never }[keyof T] & string;
  type: T['__typename'];
  view: View<T, any>;
}>;

export type RequestMode =
  /** (default) Use cached data if present, otherwise fetch. */
  | 'cache-first'
  /** Show cached data immediately and refresh in the background. */
  | 'stale-while-revalidate'
  /** Always fetch from the network and ignore cached entries. */
  | 'network-only'
  /** Refresh a complete cached request in the background after this many milliseconds. */
  | Readonly<{ staleAfter: number }>;

const modeKey = (mode: RequestMode) => (typeof mode === 'object' ? mode.staleAfter : mode);
type ModeKey = ReturnType<typeof modeKey>;

class RequestHandles<T> extends Map<ModeKey, FateRequestPromise<T, RequestDescriptor>> {
  fetchedAt?: number;
  declare restoredAt?: number;
}

/**
 * Request options that affect how requests are fetched and retained.
 */
export type RequestOptions = Readonly<{
  /** Fetch deferred fields with this request while preserving deferred references. */
  deferred?: 'include' | undefined;
  mode?: RequestMode | undefined;
  /** Override disk retention in milliseconds; only used with persistence. */
  persist?: RequestPersistenceOptions | undefined;
  /** Cancel this reader without cancelling other readers of shared work. */
  signal?: AbortSignal | undefined;
  /** Maximum read duration in milliseconds, including persistence initialization. Opt-in. */
  timeout?: number | undefined;
}>;

type RequestSelection = Pick<RequestOptions, 'deferred'>;

export type DeferredSnapshot<T> = Readonly<{
  coverage: ReadonlyArray<readonly [id: EntityId, paths: ReadonlySet<string>]>;
  data: T;
}>;

type ListNode = BoundaryValue<ViewRef<string>, BoundaryMode>;
type BoundedRows = {
  coverage: ViewCoverage;
  dependencies?: ViewDependencies;
  snapshot: List & { rows: ReadonlyArray<{ cursor?: string; node: ListNode }> };
};

type EntityFetchResult = Readonly<{ generation: number; record: unknown }>;
type ScalarEntityRead = Readonly<{
  fields: ReadonlySet<string>;
  generation: number;
  ids: ReadonlySet<string | number>;
  plan: SelectionPlan;
}>;
type EntityResolution = { id: EntityId; next?: EntityResolution };

const isAccessRefusal = (error: FateRequestError) =>
  error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND';

type LiveConnectionTarget = {
  connection: ConnectionMetadata;
  pageLimit: number | null;
  view: View<any, any>;
};

const rejectHydrationFetch = (): never => {
  throw new Error('fate: Cannot fetch from the server hydration snapshot.');
};

type FateClientOptions<
  Roots extends FateRoots,
  Mutations extends FateMutations,
  HydrationScope extends string,
> = {
  /** Include cache-only observers in the release buffer. Defaults to true. */
  gcBufferCacheOnly?: boolean | undefined;
  /** Schedule collection when a record write detaches references. Defaults to false. */
  gcOnUnlink?: boolean | undefined;
  /**
   * Number of recently released requests to keep retained before their records
   * and lists are eligible for garbage collection.
   *
   * @defaultValue 10
   */
  gcReleaseBufferSize?: number | undefined;
  /**
   * Bounds hydration snapshot encoding and decoding work.
   */
  hydrationLimits?: HydrationLimitOptions | undefined;
  /**
   * Identifies snapshots compatible with this client. Change this value when
   * deploying an incompatible cache schema or separating cache namespaces.
   */
  hydrationScope?: HydrationScope | undefined;
  mutations?: Mutations | undefined;
  onFieldError?: ((error: FieldError) => void) | undefined;
  onLiveError?: ((error: unknown) => void) | undefined;
  persistence?: Persistence | undefined;
  /** Default mode for reads without an explicit mode. Defaults to cache-first. */
  requestMode?: RequestMode | undefined;
  roots?: Roots | undefined;
  transport?: Transport<MutationMapFromDefinitions<Mutations>> | undefined;
  types?:
    | ReadonlyArray<Omit<TypeConfig, 'getId'> & Partial<{ getId: TypeConfig['getId'] }>>
    | undefined;
};

const getId: TypeConfig['getId'] = (record: unknown) => {
  if (!record || typeof record !== 'object' || !('id' in record)) {
    throw new Error(`fate: Missing 'id' on entity record.`);
  }

  return validateId((record as { id: string | number }).id);
};

const validateId = (value: unknown): string | number => {
  const valueType = typeof value;
  if (valueType !== 'string' && valueType !== 'number') {
    throw new Error(`fate: Entity id must be a string or number, received '${valueType}'.`);
  }
  return value as string | number;
};

const normalizationId = (config: TypeConfig, record: AnyRecord, input?: NormalizationInput) =>
  input
    ? config.getId === getId
      ? input.has(record, 'id')
        ? validateId(input.get(record, 'id'))
        : getId(undefined)
      : config.getId(input.materialize(record))
    : config.getId(record);

const emptySet = new Set<string>();
const emptyDispose: () => void = () => undefined;
const retainTargets = (targets: Map<string, number>, keys: Iterable<string>) => {
  for (const key of keys) {
    targets.set(key, (targets.get(key) ?? 0) + 1);
  }
  return () => {
    for (const key of keys) {
      const count = targets.get(key)!;
      if (count === 1) {
        targets.delete(key);
      } else {
        targets.set(key, count - 1);
      }
    }
  };
};
const compareStrings = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

const getDefaultHydrationScope = (
  roots: FateRoots | undefined,
  types: ReadonlyArray<Omit<TypeConfig, 'getId'> & Partial<{ getId: TypeConfig['getId'] }>>,
) =>
  JSON.stringify({
    roots: Object.entries(roots ?? {})
      .map(([name, root]) => [name, root.type])
      .sort(([left], [right]) => compareStrings(left, right)),
    types: types
      .map(({ fields, possibleTypes, type }) => ({
        fields: Object.entries(fields ?? {})
          .map(([field, descriptor]) => [field, descriptor] as const)
          .sort(([left], [right]) => compareStrings(left, right)),
        possibleTypes,
        type,
      }))
      .sort((left, right) => compareStrings(left.type, right.type)),
  });

const dropCanonicalListIds = (
  listIds: ReadonlyArray<EntityId> | undefined,
  ids: ReadonlyArray<EntityId>,
) => {
  if (!listIds || listIds.length === 0) {
    return undefined;
  }

  const canonicalIds = new Set(ids);
  const next = listIds.filter((id) => !canonicalIds.has(id));
  return next.length > 0 ? next : undefined;
};

const removeListId = (
  listIds: ReadonlyArray<EntityId> | undefined,
  entityId: EntityId,
): ReadonlyArray<EntityId> | undefined =>
  listIds?.includes(entityId) ? listIds.filter((id) => id !== entityId) : listIds;

const areArraysEqual = <T>(
  left: ReadonlyArray<T> | undefined,
  right: ReadonlyArray<T> | undefined,
) => {
  if (left === right) {
    return true;
  }

  if (!left || !right || left.length !== right.length) {
    return false;
  }

  return left.every((value, index) => value === right[index]);
};

const arePaginationStatesEqual = (left: Pagination | undefined, right: Pagination | undefined) =>
  left === right ||
  (!left || !right
    ? false
    : left.hasNext === right.hasNext &&
      left.hasPrevious === right.hasPrevious &&
      left.nextCursor === right.nextCursor &&
      left.previousCursor === right.previousCursor);

const areListStatesEqual = (left: List | undefined, right: List) =>
  Boolean(left) &&
  left?.stale === right.stale &&
  areArraysEqual(left?.ids, right.ids) &&
  areArraysEqual(left?.acknowledgedInsertions, right.acknowledgedInsertions) &&
  areArraysEqual(left?.cursors, right.cursors) &&
  areArraysEqual(left?.insertedAfterIds, right.insertedAfterIds) &&
  areArraysEqual(left?.insertedBeforeIds, right.insertedBeforeIds) &&
  areArraysEqual(left?.liveAfterIds, right.liveAfterIds) &&
  areArraysEqual(left?.liveBeforeIds, right.liveBeforeIds) &&
  areArraysEqual(left?.pendingAfterIds, right.pendingAfterIds) &&
  areArraysEqual(left?.pendingBeforeIds, right.pendingBeforeIds) &&
  left?.backwardPageLimit === right.backwardPageLimit &&
  left?.forwardPageLimit === right.forwardPageLimit &&
  left?.unloaded === right.unloaded &&
  arePaginationStatesEqual(left?.pagination, right.pagination);

const createNodeRefsForIds = (
  ids: ReadonlyArray<EntityId>,
  current: unknown,
  options: { reuseCurrentArray?: boolean } = {},
): Array<ReturnType<typeof createNodeRef>> => {
  if (
    options.reuseCurrentArray !== false &&
    Array.isArray(current) &&
    current.length === ids.length
  ) {
    let matches = true;
    for (let index = 0; index < ids.length; index += 1) {
      const value = current[index];
      if (!isNodeRef(value) || getNodeRefId(value) !== ids[index]) {
        matches = false;
        break;
      }
    }

    if (matches) {
      return current as Array<ReturnType<typeof createNodeRef>>;
    }
  }

  if (!Array.isArray(current) || current.length === 0) {
    return ids.map(createNodeRef);
  }
  const existingRefsById = new Map<EntityId, ReturnType<typeof createNodeRef>>();
  if (Array.isArray(current)) {
    for (const value of current) {
      if (isNodeRef(value)) {
        existingRefsById.set(getNodeRefId(value), value);
      }
    }
  }

  return ids.map((id) => existingRefsById.get(id) ?? createNodeRef(id));
};

const getConnectionPageLimit = (args: AnyRecord | undefined, direction: 'forward' | 'backward') => {
  const value = direction === 'forward' ? (args?.first ?? args?.last) : (args?.last ?? args?.first);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
};

const isConnectionWindowFull = (
  listState: List,
  connection: ConnectionMetadata,
  direction: 'forward' | 'backward',
) => {
  const limit = getConnectionPageLimit(connection.args, direction);
  return limit != null && listState.ids.length >= limit;
};

const hasConnectionCursorCoverage = (
  listState: List,
  args: AnyRecord | undefined,
  direction: 'forward' | 'backward',
) => {
  const pagination = listState.pagination;
  const selected = getListWindow(listState, args);
  return (
    !selected?.ids.length ||
    !(direction === 'forward'
      ? selected.pagination?.hasNext &&
        selected.pagination.nextCursor === undefined &&
        pagination?.nextCursor !== undefined
      : selected.pagination?.hasPrevious &&
        selected.pagination.previousCursor === undefined &&
        pagination?.previousCursor !== undefined)
  );
};

const hasConnectionPageSize = (
  listState: List,
  args: AnyRecord | undefined,
  direction: 'forward' | 'backward',
  cursorPage = false,
) => {
  const limit = getConnectionPageLimit(args, direction);
  if (limit == null) {
    return true;
  }
  const forward = direction === 'forward';
  const fetchedLimit = forward ? listState.forwardPageLimit : listState.backwardPageLimit;
  if (!cursorPage && fetchedLimit != null && fetchedLimit >= limit) {
    return true;
  }
  const page = cursorPage ? getListWindow(listState, args) : listState;
  const hasMore = forward ? page?.pagination?.hasNext : page?.pagination?.hasPrevious;
  return hasMore === false || (page !== undefined && getListPageSize(page) >= limit);
};

const hasConnectionPageCoverage = (list: List, args?: AnyRecord) => {
  if (list.unloaded) {
    return false;
  }
  const { direction, hasCursorArg } = getPaginationArgsInfo(args);
  if (hasCursorArg) {
    const cursor = args?.after ?? args?.before;
    const origin = args?.after != null ? list.afterCursor : list.beforeCursor;
    return (
      (cursor === origin || list.cursors?.includes(cursor as string)) &&
      hasConnectionPageSize(list, args, direction, true)
    );
  }
  return (
    list.afterCursor === undefined &&
    list.beforeCursor === undefined &&
    !(direction === 'forward' ? list.pagination?.hasPrevious : list.pagination?.hasNext) &&
    hasConnectionCursorCoverage(list, args, direction) &&
    hasConnectionPageSize(list, args, direction)
  );
};

const getPaginationMergeInfo = (args: AnyRecord | undefined) => {
  const paginationArgs = getPaginationArgsInfo(args);
  return {
    ...paginationArgs,
    after: typeof args?.after === 'string' ? args.after : undefined,
    before: typeof args?.before === 'string' ? args.before : undefined,
    pageLimit: getConnectionPageLimit(args, paginationArgs.direction),
  };
};

const getConnectionBoundaryCursor = (
  listState: List,
  direction: 'forward' | 'backward',
): string | undefined => {
  if (!listState.cursors || listState.cursors.length === 0) {
    return undefined;
  }

  return direction === 'forward' ? listState.cursors.at(-1) : listState.cursors[0];
};

const markConnectionPageAvailable = (listState: List, direction: 'forward' | 'backward'): List => {
  const pagination = {
    hasNext: Boolean(listState.pagination?.hasNext),
    hasPrevious: Boolean(listState.pagination?.hasPrevious),
    nextCursor: listState.pagination?.nextCursor,
    previousCursor: listState.pagination?.previousCursor,
  };
  const cursor = getConnectionBoundaryCursor(listState, direction);

  if (direction === 'forward') {
    pagination.hasNext = true;
    pagination.nextCursor = cursor ?? pagination.nextCursor;
  } else {
    pagination.hasPrevious = true;
    pagination.previousCursor = cursor ?? pagination.previousCursor;
  }

  return {
    ...listState,
    pagination,
  };
};

const setNestedValue = (target: AnyRecord, key: string, value: unknown) => {
  const path = key.split('.');
  let current: AnyRecord = target;

  for (let index = 0; index < path.length; index += 1) {
    const segment = path[index];
    const isLeaf = index === path.length - 1;

    if (!segment) {
      continue;
    }

    if (isLeaf) {
      current[segment] = value;
      return;
    }

    current[segment] = (current[segment] as AnyRecord | undefined) ?? Object.create(null);
    current = current[segment] as AnyRecord;
  }
};

const omitUndefinedValues = (record: AnyRecord): AnyRecord => {
  const result: AnyRecord = Object.create(null);
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
};

const reuseNormalizedField = (value: unknown, previous: unknown): unknown => {
  if (
    Object.is(value, previous) ||
    (isNodeRef(value) && isNodeRef(previous) && getNodeRefId(value) === getNodeRefId(previous)) ||
    (Array.isArray(value) &&
      Array.isArray(previous) &&
      value.length === previous.length &&
      value.every((item, index) => Object.is(item, previous[index])))
  ) {
    return previous;
  }
  return value;
};

const groupSelectionByPrefix = (select: ReadonlySet<string>): ReadonlyMap<string, Set<string>> => {
  if (select.size === 0) {
    return new Map();
  }

  const result = new Map<string, Set<string>>();

  for (const path of select) {
    const separatorIndex = path.indexOf('.');
    if (separatorIndex === -1) {
      continue;
    }

    const prefix = path.slice(0, separatorIndex);
    const remainder = path.slice(separatorIndex + 1);

    let bucket = result.get(prefix);
    if (!bucket) {
      bucket = new Set();
      result.set(prefix, bucket);
    }

    bucket.add(remainder);
  }

  return result;
};

const emptySelectionTree: SelectionTree = new Map();

type NormalizationField = {
  args: ReturnType<SelectionPlan['args']['get']>;
  descriptor: RelationDescriptor | undefined;
  listKey?: (ownerId: EntityId) => string;
  name: string;
  nodeSelection?: Set<string>;
  path: string;
  storageKey: string;
};
const normalizationField = (
  fields: Record<string, NormalizationField>,
  key: string,
  prefix: string | null,
  config: TypeConfig,
  plan?: SelectionPlan,
): NormalizationField => {
  let field = fields[key];
  if (!field) {
    const path = prefix ? `${prefix}.${key}` : key;
    const name = schemaField(key);
    field = fields[key] = {
      args: plan?.args.get(path),
      descriptor: config.fields?.[name],
      name,
      path,
      storageKey: getFieldKey(path, plan),
    };
  }
  return field;
};

type NormalizationSelection = {
  children: ReadonlyMap<string, Set<string>>;
  coverage: Map<string, CoverageSelection>;
  embedded: Map<string, SelectionTree>;
  fields: Map<string, Record<string, NormalizationField>>;
  paths: ReadonlySet<string>;
  refetchPaths: ReadonlyArray<string>;
  storagePaths: Map<
    string,
    Array<{ path: string; recordKey: string; storageKey: string; storagePath: string }>
  >;
};
type NormalizationSelections = Map<ReadonlySet<string>, Map<string, NormalizationSelection>>;
type NormalizationContext = {
  optimisticMutationId?: string;
  selections: NormalizationSelections;
  windows: Map<
    string,
    {
      direction: 'forward' | 'backward';
      generation: number;
      ids: ReadonlyArray<EntityId>;
      pageLimit?: number | null;
    }
  >;
};
const createNormalizationContext = (optimisticMutationId?: string): NormalizationContext => ({
  optimisticMutationId,
  selections: new Map(),
  windows: new Map(),
});

type CoverageMode = 'read' | 'cache-first' | 'refresh';
type MissingSelection = (id: EntityId, fields: ReadonlySet<string>) => void;

type RequestListener = (() => void) & {
  observation?: {
    observer: RequestObserver<unknown>;
    options: RequestStateOptions;
    pending: () => Promise<unknown> | undefined;
    request: Request;
  };
};
type Observation = NonNullable<RequestListener['observation']>;
type RequestFilter = (observer: RequestObserver<unknown>) => boolean;
type RequestListenerGroup = {
  dependencies: Set<string>;
  descriptor: RequestDescriptor;
  dirty: boolean;
  dynamic: boolean;
  listeners: Set<RequestListener>;
  poll?:
    | { delay: number; reader: RequestObserver<unknown>; timer: ReturnType<typeof setTimeout> }
    | undefined;
  trailing?:
    | { done: Promise<void>; matches: Map<RequestFilter | undefined, Set<Observation>> }
    | undefined;
};

/**
 * Core client that normalizes records, manages the view cache, and coordinates
 * data fetching.
 */
export class FateClient<
  Roots extends FateRoots,
  Mutations extends FateMutations,
  HydrationScope extends string = string,
> {
  declare readonly [ClientDefinition]: {
    hydrationScope: HydrationScope;
    mutations: Mutations;
    roots: Roots;
  };
  private writeGeneration = 0;
  private lastInvalidation = 0;
  private mutationWrite: { fields?: ReadonlySet<string> } | undefined;
  private applyingGeneration: number | undefined;
  private applyingPaginationList: string | undefined;
  private uncontendedWriteGeneration: number | undefined;
  private readonly writeVersions = new Map<string, number>();
  private readonly fieldWriteVersions = new Map<EntityId, Map<string, number>>();
  private undoPreviewResolution?: () => void;

  private acceptFieldWrite(id: EntityId, field: string, generation: number): boolean {
    if (
      this.store.isPreviewing ||
      this.store.isRecordingOptimistic ||
      !this.pendingNetworkRequests
    ) {
      return true;
    }
    let fields = this.fieldWriteVersions.get(id);
    const previous = fields?.get(field);
    if (previous !== undefined) {
      if (previous > generation) {
        return false;
      }
      if (previous === generation) {
        return true;
      }
    }
    if (this.uncontendedWriteGeneration === generation) {
      return true;
    }
    if (!fields) {
      fields = new Map();
      this.fieldWriteVersions.set(id, fields);
    }
    fields.set(field, generation);
    return true;
  }

  private acceptWrite(key: string, generation: number): boolean {
    if (
      this.store.isPreviewing ||
      this.store.isRecordingOptimistic ||
      !this.pendingNetworkRequests
    ) {
      return true;
    }
    if ((this.writeVersions.get(key) ?? 0) > generation) {
      return false;
    }
    if (this.uncontendedWriteGeneration === generation) {
      return true;
    }
    this.writeVersions.set(key, generation);
    if (key.startsWith('list:') && key !== `list:${this.applyingPaginationList}`) {
      this.writeVersions.set(`refresh:${key}`, generation);
    }
    return true;
  }

  private withWriteGeneration<T>(generation: number, apply: () => T): T {
    const previous = this.applyingGeneration;
    this.applyingGeneration = generation;
    try {
      return apply();
    } finally {
      this.applyingGeneration = previous;
    }
  }

  private withResponseWrite<T>(generation: number | 'live', apply: () => T): T {
    this.remoteWriteDepth++;
    const previous = this.uncontendedWriteGeneration;
    // A live event never owns the pending request. Its writes must win over that response.
    if (
      this.pendingNetworkRequests === 1 &&
      generation === this.writeGeneration &&
      this.writeVersions.size === 0 &&
      this.fieldWriteVersions.size === 0
    ) {
      this.uncontendedWriteGeneration = generation;
    }
    try {
      const version = generation === 'live' ? ++this.writeGeneration : generation;
      return this.store.batch(() => this.withWriteGeneration(version, apply));
    } finally {
      this.remoteWriteDepth--;
      this.uncontendedWriteGeneration = previous;
    }
  }

  private withPaginationWrite<T>(key: string, generation: number, apply: () => T): T {
    const previous = this.applyingPaginationList;
    this.applyingPaginationList = key;
    try {
      return this.withWriteGeneration(generation, apply);
    } finally {
      this.applyingPaginationList = previous;
    }
  }

  private relatedEntityType(
    declaredType: string,
    possibleTypes: ReadonlyArray<string> | undefined,
    record: AnyRecord,
  ): string {
    if (!possibleTypes) {
      return declaredType;
    }
    const actualType = record.__typename;
    if (typeof actualType !== 'string' || !possibleTypes.includes(actualType)) {
      throw new Error(
        `fate: Expected '${declaredType}' relation to contain one of ${possibleTypes.join(', ')}, received '${String(actualType)}'.`,
      );
    }
    return actualType;
  }

  /** @internal */
  resolveEntityType(type: string, record: AnyRecord): string {
    return this.relatedEntityType(type, this.types.get(type)?.possibleTypes, record);
  }

  private readonly requestListeners = new Map<() => void, RequestListenerGroup>();
  private readonly requestListenerGroups = new Map<string, RequestListenerGroup>();
  private readonly requestListenersByDependency = new Map<string, Set<RequestListenerGroup>>();
  private readonly pendingRequestListeners = new Set<() => void>();
  private requestNotificationScheduled = false;
  private requestRevision = 0;
  private readonly requestCoverage = new WeakMap<
    RequestDescriptor,
    { complete: boolean; mode: CoverageMode; revision: number }
  >();
  private cacheOnlyRefs = new WeakSet<object>();
  private readonly cacheOnlyCopies = new WeakMap<object, object>();
  private readonly requestResults = new WeakMap<RequestDescriptor, AnyRecord>();
  private readonly requestItemResults = new WeakMap<
    RequestItemDescriptor,
    { source: unknown; value: unknown }
  >();
  private readonly mutationEntities?: ReadonlyMap<string, string>;
  private optimisticUpdaters?: Map<
    string,
    NonNullable<ReturnType<typeof getRegisteredOptimisticUpdater>>
  >;
  private readonly mutationMap: Record<string, MutationFunction<any>>;
  private readonly parentLists = new Map<
    string,
    Array<{ field: string; parentType: string; via?: string }>
  >();
  private readonly rootLists = new Map<string, Set<string>>();
  private listTargets = new WeakMap<object, ConnectionMetadata>();
  private deferredTargets = new WeakMap<object, string>();
  private readonly evaluatedDeferredPlans = new Map<
    EntityId,
    WeakMap<object, Map<string, SelectionPlan>>
  >();
  private readonly boundDeferredPlans = new Map<EntityId, Map<string, SelectionPlan>>();
  private readonly mutationLists = new Map<string, number>();
  private readonly mutationRecords = new Map<EntityId, number>();
  private readonly pendingViews = new Map<
    string,
    {
      plan?: SelectionPlan;
      snapshots: WeakMap<object, WeakMap<object, Promise<ViewSnapshot<any, any>>>>;
      work: Promise<unknown>;
    }
  >();
  private readonly connectionRequests = new Map<
    string,
    Promise<{ list: List | undefined; page?: List }>
  >();
  private readonly pendingDeferred = new Map<string, PromiseLike<DeferredSnapshot<any>>>();
  private readonly pendingOptimisticMutations = new Map<EntityId, Set<Promise<unknown>>>();
  // Live refs own redirect cells. The ID index must not keep those cells alive.
  private readonly optimisticEntityResolutions = new Map<EntityId, WeakRef<EntityResolution>>();
  private readonly optimisticRefResolutions = new WeakMap<object, EntityResolution>();
  private optimisticRefOwners = new WeakMap<object, object>();
  private readonly onFieldError?: (error: FieldError) => void;
  private hasFieldFailures = false;
  private recoverResponse<T>(
    error: unknown,
    plan: SelectionPlan | undefined,
    type: string | undefined,
  ): T {
    const joined = plan && this.joinedBoundaries?.get(plan);
    // Joined views can use different aliases for the same storage fields.
    let shared: Set<string> | undefined;
    if (plan && (plan.boundaries || joined?.size) && getPartial(error)) {
      if (type) {
        plan = this.clientState.fieldErrorPlan(type, plan, true);
      }
      if (joined?.size) {
        shared = new Set();
        for (const reader of joined) {
          const selection = type
            ? this.clientState.fieldErrorPlan(type, reader.plan, true)
            : reader.plan;
          for (const path of selection.boundaries!.keys()) {
            shared.add(getStoragePath(path, selection));
          }
        }
      }
    }
    const result = recoverFields<T>(error, plan, this.onFieldError, shared);
    this.hasFieldFailures = true;
    return result;
  }

  /** @internal A receipt can arrive through another tab's mutation journal. */
  noteFieldFailure() {
    this.hasFieldFailures = true;
  }

  /** @internal Strict callers still receive a failure after a confirmed write. */
  projectMutationResult<T>(result: T, plan?: SelectionPlan) {
    const projected = projectFields(result, plan);
    if (this.hasFieldFailures) {
      const failure = findFieldFailure(projected);
      if (failure) {
        throw new FateRequestError('INTERNAL_ERROR', failure.message);
      }
    }
    return projected;
  }

  /** @internal */
  assertBoundaries(plan: SelectionPlan) {
    if (plan.boundaries && !this.transport.supportsFieldErrors) {
      throw new Error('fate: This transport does not support field errors (errorBoundary).');
    }
  }

  private readonly onLiveError: ((error: unknown) => void) | undefined;
  private readonly liveSubscriptions = new Map<
    string,
    {
      connections?: Set<LiveConnectionTarget>;
      count: number;
      releaseScheduled?: boolean;
      unsubscribe: () => void;
    }
  >();
  private readonly liveConnectionInvalidations = new Map<string, number>();
  private readonly stableRefs = new Map<EntityId, Map<string, WeakRef<ViewRef<string>>>>();
  private readonly collectedRefs = new FinalizationRegistry<{
    entityId: EntityId;
    key: string;
    reference: WeakRef<ViewRef<string>>;
  }>(({ entityId, key, reference }) => {
    const refs = this.stableRefs.get(entityId);
    if (refs?.get(key) === reference) {
      refs.delete(key);
      if (!refs.size) {
        this.stableRefs.delete(entityId);
      }
    }
  });
  private readonly requests = new Map<string, RequestHandles<RequestResult<Roots, Request>>>();
  private readonly requestExecutionOptions = new WeakMap<
    RequestDescriptor,
    { fetchAll: boolean; persist?: { maxAge: number } }
  >();
  private readonly rootRequests = new Map<string, EntityId | null>();
  private readonly rootValues = new Map<string, unknown>();
  private readonly clientQueryResults = new WeakMap<
    QueryRequestDescriptor,
    { dependencies: Set<string>; error?: { value: unknown }; id: EntityId | null; revision: number }
  >();
  private missingIds?: Map<EntityId, Set<string | number>>;
  private readonly stalledRequests = new Set<string>();
  private readonly renderReadErrors = new RenderReadErrors();
  private collectionRootRevision = 0;
  private lastCollection?: { requests: number; retained: number; roots: number; store: number };
  private gcPending = false;
  private gcScheduled = false;
  private nextUnlinkSweep = 0;
  private unlinkTimer?: ReturnType<typeof setTimeout> | undefined;
  private pendingNetworkRequests = 0;
  // A request stays live through both the render gate and any background read.
  private readonly pendingReads = new Map<RequestDescriptor, number>();
  private readonly persistenceDisposal?: AbortController;
  private readonly persistenceRuntime?: PersistenceRuntime;
  readonly store = new Store(
    (ids, lists) => {
      for (const id of ids) {
        this.viewDataCache.invalidate(id);
      }
      this.runPendingGarbageCollection();
      this.notifyRequests([
        ...[...ids].map((id) => `entity:${id}`),
        ...[...lists].map((key) => `list:${key}`),
        ...[...ids].flatMap((id) =>
          this.store.getListKeysForEntity(id).map((key) => `list:${key}`),
        ),
      ]);
    },
    (change, listOwner) => {
      // Only the snapshot itself yields to pending responses. Writes made
      // synchronously by subscribers still claim their own write versions.
      if (!this.store.isRecordingOptimistic && !change.hydrated) {
        const generation = this.applyingGeneration ?? ++this.writeGeneration;
        if (change.kind === 'record') {
          if (change.invalidated) {
            // Only staleness restored with the disk data can be cleared by
            // the initial snapshot. A later invalidation requires a fresh read.
            const restored = this.restoredFields.get(change.key);
            if (restored) {
              for (const field of restored.keys()) {
                if (this.store.hasStalePath(change.key, field)) {
                  restored.delete(field);
                }
              }
              if (!restored.size) {
                this.restoredFields.delete(change.key);
              }
            }
          }
          if (change.paths) {
            for (const path of change.paths) {
              this.acceptFieldWrite(change.key, path.split('.')[0], generation);
            }
          } else {
            this.acceptWrite(`record:${change.key}`, generation);
          }
        } else {
          this.acceptWrite(`list:${change.key}`, generation);
        }
      }
      if (change.kind === 'record') {
        // Replacement hydration can remove a record and install a known miss.
        if (this.missingIds && (!change.hydrated || this.store.confirmedRecord(change.key))) {
          this.missingIds.delete(change.key);
        }
        this.viewDataCache.invalidate(change.key, change.paths);
      } else {
        const owner = listOwner === undefined ? parseListKey(change.key) : listOwner;
        if (owner) {
          this.viewDataCache.invalidateField(owner.ownerId, owner.field, owner.hash);
        }
      }
      this.persistenceRuntime?.changed(change);
      if (this.requestListeners.size === 0) {
        this.requestRevision++;
        return;
      }
      this.notifyRequests(
        change.kind === 'record'
          ? [
              `entity:${change.key}`,
              ...this.store.getListKeysForEntity(change.key).map((key) => `list:${key}`),
            ]
          : [`list:${change.key}`],
        change.kind === 'list' || change.referencesChanged,
      );
    },
  );
  private readonly operationLifetime: OperationLifetime;
  private readonly gcBufferCacheOnly: boolean;
  private readonly hydrationLimits: HydrationLimits;
  private hydrationScope: HydrationScope;
  // Readers and the live store start with the same immutable records, lists
  // and value roots. Each store replaces its own entries on write.
  private readonly hydrationData = new WeakMap<
    FateDehydratedState<HydrationScope>,
    ClientHydrationState
  >();
  private hasHydrated = false;
  private isHydrationReader = false;
  // The live client owns ref identity, optimistic resolutions and GC tracking.
  private refSource?: FateClient<Roots, Mutations, HydrationScope>;
  private readonly persistenceScope: string;
  private readonly types: Map<string, TypeConfig>;
  private readonly viewDataCache = new ViewDataCache(() => !this.store.isRebasing);
  private readonly clientState = new ClientState(this, this.viewDataCache);
  private remoteWriteDepth = 0;
  private readonly transport: Transport<MutationMapFromDefinitions<Mutations>>;
  private readonly aliases?: ReturnType<
    typeof withAliasSupport<MutationMapFromDefinitions<Mutations>>
  >;
  private observer?: ReturnType<typeof observeTransport<MutationMapFromDefinitions<Mutations>>>;

  private get dispatch() {
    return this.aliases ?? this.observer?.transport ?? this.transport;
  }

  // Weak keys ensure cached selections do not keep unmounted results alive.
  private readonly subtreeResults = new WeakMap<
    object,
    {
      argsKey: string;
      cacheOnly: boolean;
      coverage: ViewCoverage;
      dependencies: ViewDependencies;
      id: EntityId;
      paths: ReadonlySet<string>;
      prefix: string;
      selection: object;
      tag?: string;
    }
  >();
  private liveConnectionInvalidationToken = 0;

  readonly persistence?: PersistenceSession;
  readonly requestMode: RequestMode;
  readonly actions: MutationActionsFor<Mutations>;
  readonly mutations: MutationFunctionsFor<Mutations>;
  /** @internal */
  hasOptimisticSnapshots = false;
  readonly roots: Roots;

  constructor(options: FateClientOptions<Roots, Mutations, HydrationScope>) {
    this.persistenceDisposal = options.persistence ? new AbortController() : undefined;
    this.actions = Object.create(null) as MutationActionsFor<Mutations>;
    this.mutationMap = Object.create(null);
    this.mutationEntities = new Map(
      Object.entries(options.mutations ?? {}).map(([key, definition]) => [key, definition.entity]),
    );
    this.mutations = Object.create(null) as MutationFunctionsFor<Mutations>;
    this.onFieldError = options.onFieldError;
    this.onLiveError = options.onLiveError;
    this.requestMode = options.requestMode ?? 'cache-first';
    this.gcBufferCacheOnly = options.gcBufferCacheOnly ?? true;
    this.operationLifetime = new OperationLifetime(options.gcReleaseBufferSize ?? 10);
    if (options.gcOnUnlink) {
      this.store.onUnlink = () => this.scheduleUnlinkSweep();
    }
    this.hydrationLimits = resolveHydrationLimits(options.hydrationLimits);
    const hydrationScope =
      options.hydrationScope ?? getDefaultHydrationScope(options.roots, options.types ?? []);
    if (typeof hydrationScope !== 'string' || hydrationScope.length === 0) {
      throw new Error(`fate: Hydration scope must be a non-empty string.`);
    }
    this.hydrationScope = hydrationScope as HydrationScope;
    this.persistenceScope = hydrationScope;
    this.roots = { ...options.roots } as Roots;
    this.types = new Map(
      (options.types ?? []).map((entity) => [entity.type, { getId, ...entity }]),
    );
    this.transport = options.transport ?? {
      fetchById: async (type) => {
        throw new Error(`fate: No transport configured for '${type}'.`);
      },
    };
    if (!this.transport.supportsAliases) {
      this.aliases = withAliasSupport(
        this.transport,
        { mutations: this.mutationEntities, roots: this.roots, types: this.types },
        () => this.observer?.transport ?? this.transport,
      );
    }

    for (const config of this.types.values()) {
      if (config.refetch) {
        for (const field of getRefetchFields(config.refetch)) {
          const descriptor = config.fields?.[field];
          if (descriptor && descriptor !== 'scalar') {
            throw new Error(
              `fate: Refetch locator '${config.type}.${field}' must be a scalar field.`,
            );
          }
        }
        if (!this.transport.fetchQuery) {
          throw new Error(`fate: Refetching '${config.type}' requires transport.fetchQuery.`);
        }
      }
    }

    if (options.mutations) {
      for (const [key, definition] of Object.entries(options.mutations)) {
        const updater = getRegisteredOptimisticUpdater(definition);
        if (updater) {
          (this.optimisticUpdaters ??= new Map()).set(key, updater);
        }
        const mutation = wrapMutation(this, { ...definition, key });
        this.mutationMap[key] = mutation;

        setNestedValue(this.mutations as AnyRecord, key, mutation);

        setNestedValue(this.actions as AnyRecord, key, wrapAction(mutation));
      }
    }

    this.initializeParentLists();
    this.persistenceRuntime = options.persistence?.attach(this);
    this.persistence = this.persistenceRuntime;
  }

  /** Register client definitions at setup time and return this client with the updated types. */
  registerClientSchema<
    C extends { readonly [ClientDefinition]: ClientDefinitionShape },
    const S extends ClientSchema,
    Added extends FateMutations = Record<never, never>,
  >(
    this: C,
    schema: S,
    defineMutations?: (
      builder: ClientMutationBuilder<
        ClientDefinitionOf<C>['roots'],
        ClientDefinitionOf<C>['mutations'],
        S
      >,
    ) => Added,
  ): ExtendedClient<
    ClientDefinitionOf<C>['roots'],
    ClientDefinitionOf<C>['mutations'],
    ClientDefinitionOf<C>['hydrationScope'],
    S,
    Added
  >;
  registerClientSchema(
    schema: ClientSchema,
    defineMutations?: (builder: any) => FateMutations,
  ): any {
    if (this.requests.size || this.store.dehydrate().records.length) {
      throw new Error('fate: Register the client schema before reading or writing data.');
    }
    for (const name of Object.keys(schema.roots ?? {})) {
      if (Object.hasOwn(this.roots, name)) {
        throw new Error(`fate: Root '${name}' already exists.`);
      }
    }
    this.collectionRootRevision++;
    this.clientState.install(schema, this.types);
    this.hydrationScope = `${this.hydrationScope}|client:${hashArgs({
      roots: Object.fromEntries(
        [...this.clientState.roots].map(([name, root]) => [
          name,
          'id' in root ? root : { query: true, type: root.type },
        ]),
      ),
      types: [...this.clientState.definitions].map(([name, definition]) => ({
        fields: Object.entries(definition.view.fields).map(([field, config]) => {
          const descriptor = { field, kind: config === true ? 'stored' : config.kind };
          if (config === true) {
            return descriptor;
          }
          const typed =
            'typeName' in config ? { ...descriptor, type: config.typeName } : descriptor;
          if (!('select' in config)) {
            return typed;
          }
          const select =
            config.kind === 'computed'
              ? Object.fromEntries(
                  Object.entries(config.select ?? {}).map(([name, selection]) => [
                    name,
                    isRecord(selection) && typeof selection.args === 'function'
                      ? { ...selection, args: 'dynamic' }
                      : selection,
                  ]),
                )
              : config.select;
          return { ...typed, select };
        }),

        name,
      })),
    })}` as HydrationScope;
    for (const [name, root] of this.clientState.roots) {
      (this.roots as FateRoots)[name] = clientRoot(root.type);
    }
    const definitions: FateMutations = defineMutations?.(clientMutationBuilder) ?? {};
    for (const [key, definition] of Object.entries(definitions)) {
      if (this.mutationMap[key]) {
        throw new Error(`fate: Mutation '${key}' already exists.`);
      }
      this.clientState.mutations.set(key, definition as ClientMutationDefinition);
      const mutation = wrapMutation(this, { ...definition, key });
      this.mutationMap[key] = mutation;
      setNestedValue(this.mutations as AnyRecord, key, mutation);
      setNestedValue(this.actions as AnyRecord, key, wrapAction(mutation));
    }
    this.initializeParentLists();
    for (const [name, root] of this.clientState.roots) {
      if (!('id' in root)) {
        continue;
      }
      const data = {
        ...this.clientState.initial(root.type, root.id),
        id: root.id,
      };
      const entityId = this.write(root.type, data, recordPaths(data));
      this.rootRequests.set(name, entityId);
    }
    for (const [id, record] of this.store.dehydrate().records) {
      this.clientState.initialRecords.add(record);
      this.clientState.initialIds.add(id);
      if (this.persistence && this.getClientRecordMaxAge(id) !== undefined) {
        // A different tab can expire a saved override of this initializer.
        (this.clientState.expiringDefaults ??= new Map()).set(id, record);
      }
    }
    return this;
  }

  /** @internal */
  getMutationEntity(key: string) {
    return this.mutationEntities?.get(key);
  }

  /** @internal */
  isClientMutation(key: string) {
    return this.clientState.mutations.has(key);
  }

  /** @internal */
  prepareClientMutation(key: string, input: unknown, select: Set<string>, plan?: SelectionPlan) {
    return this.clientState.prepare(key, input, async (name, value, options) => {
      if (!this.mutationEntities?.has(name)) {
        throw new Error(`fate: Unknown remote mutation '${name}'.`);
      }
      const inherit =
        this.getMutationEntity(name) === this.clientState.mutations.get(key)?.entity &&
        !options?.view &&
        !options?.select;
      const remotePlan = options?.view
        ? getSelectionPlan(options.view, null)
        : options?.select
          ? getSelectionPlan(options.select as View<any, any>, null)
          : inherit
            ? plan
            : undefined;
      const result = await this.executeMutation(
        name,
        value,
        inherit ? select : (remotePlan?.paths ?? new Set()),
        {
          plan: remotePlan,
        },
      );
      return { plan: remotePlan, result };
    });
  }

  private prepareRead(type: string, plan: SelectionPlan, signal?: AbortSignal, value = false) {
    const selection = this.remoteSelection(type, plan.paths, plan);
    const selectionArgs = this.clientState.remoteArgs(type, resolvedArgsFromPlan(plan), plan);
    const context = selectionArgs ? { selectionArgs, signal } : signal ? { signal } : undefined;
    return {
      context: value ? context : normalizationReadContext(this.transport, context),
      selection,
    };
  }

  private remoteSelection(
    type: string,
    paths: Iterable<string>,
    plan?: SelectionPlan,
  ): Iterable<string> {
    return expandRefetchSelection(
      this.types,
      type,
      this.clientState.remoteSelection(type, paths, plan),
    );
  }

  private initializeParentLists() {
    for (const config of this.types.values()) {
      if (!config.fields) {
        continue;
      }

      for (const [field, descriptor] of Object.entries(config.fields)) {
        if (descriptor && typeof descriptor === 'object' && 'listOf' in descriptor) {
          const childType = descriptor.listOf;
          const childConfig = this.types.get(childType);
          if (!childConfig) {
            throw new Error(
              `fate: Unknown related type '${childType}' (field '${config.type}.${field}').`,
            );
          }

          if (!childConfig.fields) {
            continue;
          }

          let via: string | undefined;
          for (const [childField, childDescriptor] of Object.entries(childConfig.fields)) {
            if (
              childDescriptor &&
              typeof childDescriptor === 'object' &&
              'type' in childDescriptor &&
              childDescriptor.type === config.type
            ) {
              via = childField;
              break;
            }
          }

          if (!via) {
            continue;
          }

          let list = this.parentLists.get(childType);
          if (!list) {
            list = [];
            this.parentLists.set(childType, list);
          }

          list.push({ field, parentType: config.type, via });
        }
      }
    }
  }

  /**
   * Exports the durable normalized cache as an opaque JSON-safe value for SSR
   * transfer or persistence. Runtime requests, subscriptions, retainers, and
   * optimistic state are intentionally excluded.
   */
  dehydrate(): FateDehydratedState<HydrationScope> {
    if (this.hasActiveOptimisticUpdates()) {
      throw new Error(`fate: Cannot dehydrate while optimistic updates are active.`);
    }
    if (this.hasPendingRequests()) {
      throw new Error(`fate: Cannot dehydrate while requests are pending.`);
    }

    // The normalized key alone cannot distinguish a numeric ID from its string form.
    let missingIds: Array<[string, string | number]> | undefined;
    if (this.missingIds?.size) {
      missingIds = [];
      for (const [id, variants] of this.missingIds) {
        const { type } = parseEntityId(id);
        for (const raw of variants) {
          missingIds.push([type, raw]);
        }
      }
    }

    return {
      data: encodeHydrationValue(
        {
          ...(missingIds && { missingIds }),
          rootLists: [...this.rootLists].map(([type, keys]) => [type, [...keys]]),
          rootRequests: [...this.rootRequests],
          rootValues: [...this.rootValues],
          store: this.store.dehydrate(),
        },
        this.hydrationLimits,
        this.hasOptimisticSnapshots,
      ),
      scope: this.hydrationScope,
      version: 1,
    };
  }

  /**
   * Restores a durable normalized cache snapshot without restoring runtime
   * request handles, retainers, subscriptions, or optimistic update state.
   * Hydrate before rendering SSR content. Replaying the same snapshot is safe.
   *
   * The default `preserve-existing` mode may run while requests are in flight:
   * the snapshot only fills data the client does not have yet, and in-flight
   * responses still overwrite it when they arrive. Active optimistic updates
   * stay applied on top of the hydrated data until they commit or roll back.
   */
  hydrate(state: FateDehydratedState<HydrationScope>, options: HydrateOptions = {}): void {
    if (!state || typeof state !== 'object' || state.version !== 1) {
      throw new Error(`fate: Unsupported hydration state version.`);
    }
    if (state.scope !== this.hydrationScope) {
      throw new Error(`fate: Hydration state scope does not match this client.`);
    }

    const mode = options.merge ?? 'preserve-existing';
    if (mode !== 'preserve-existing' && mode !== 'replace') {
      throw new Error(`fate: Unsupported hydration merge mode.`);
    }

    // Replacing would discard data that in-flight responses already wrote, and
    // their write-version bookkeeping would no longer match the store.
    if (mode === 'replace' && this.hasPendingRequests()) {
      throw new Error(`fate: Cannot hydrate with 'replace' while requests are pending.`);
    }
    this.store.assertCanHydrate();
    const snapshots = this.refSource?.hydrationData ?? this.hydrationData;
    let decoded = snapshots.get(state);
    if (!decoded) {
      decoded = decodeClientHydrationState(state.data, this.hydrationLimits, true);
      snapshots.set(state, decoded);
    }
    this.hasFieldFailures ||= !!decoded.hasFieldFailures;
    this.hasOptimisticSnapshots ||= decoded.store.records.some(
      ([, record]) => latestOptimisticRevision(record) !== undefined,
    );

    // Register root state first: replaying optimistic layers inserts into the
    // root lists that arrive with the snapshot.
    this.hasHydrated = true;
    if (mode === 'replace') {
      for (const handles of this.requests.values()) {
        handles.fetchedAt = handles.restoredAt = undefined;
      }
      this.boundDeferredPlans.clear();
      this.evaluatedDeferredPlans.clear();
      this.missingIds = undefined;
      this.rootLists.clear();
      this.rootRequests.clear();
      this.rootValues.clear();
      this.stableRefs.clear();
      this.restoredFields.clear();
      this.restoredLists.clear();
      this.restoredRoots.clear();
    }

    for (const [type, incomingKeys] of decoded.rootLists) {
      let keys = this.rootLists.get(type);
      if (!keys) {
        keys = new Set();
        this.rootLists.set(type, keys);
      }
      for (const key of incomingKeys) {
        keys.add(key);
      }
    }

    for (const [key, entityId] of decoded.rootRequests) {
      if (
        mode === 'replace' ||
        !this.rootRequests.has(key) ||
        this.isRestored(this.restoredRoots, `request:${key}`, this.rootRequests.get(key))
      ) {
        this.rootRequests.set(key, entityId);
        this.restoredRoots.delete(`request:${key}`);
      }
    }

    for (const [key, value] of decoded.rootValues ?? []) {
      if (
        mode === 'replace' ||
        !this.rootValues.has(key) ||
        this.isRestored(this.restoredRoots, `value:${key}`, this.rootValues.get(key))
      ) {
        this.rootValues.set(key, value);
        this.restoredRoots.delete(`value:${key}`);
      }
    }

    // Only a record still supplied entirely by disk can yield to a server miss.
    let missing: Set<EntityId> | undefined;
    if (decoded.missingIds && this.restoredFields.size) {
      for (const [type, raw] of decoded.missingIds) {
        const id = toEntityId(type, raw);
        const record = this.store.confirmedRecord(id);
        const fields = record && this.getRestoredFields(id, record);
        if (
          record &&
          fields &&
          this.getTypeConfig(type).getId(record) === raw &&
          Object.keys(record).every((key) => key === '__typename' || fields.has(key))
        ) {
          (missing ??= new Set()).add(id);
          this.restoredFields.delete(id);
        }
      }
    }

    const notify = this.store.hydrate(decoded.store, mode, {
      deferNotifications: true,
      initialRecords: this.clientState.initialRecords,
      // Data restored from disk is older than a snapshot from this page load.
      restored: {
        fields: (id, record) => this.getRestoredFields(id, record),
        list: (key, list) => this.isRestored(this.restoredLists, key, list),
        missing,
      },
    });

    if (decoded.missingIds) {
      for (const [type, raw] of decoded.missingIds) {
        const id = toEntityId(type, raw);
        if (!this.store.confirmedRecord(id)) {
          this.markMissingById(id, raw);
        }
      }
    }
    this.stalledRequests.clear();
    this.viewDataCache.clear();
    this.requestRevision++;
    notify();
  }

  /** @internal Creates an isolated read source for React's initial hydration renders. */
  createHydrationReader(state: FateDehydratedState<HydrationScope>): FateClient<Roots, Mutations> {
    const reader = new FateClient<Roots, Mutations, HydrationScope>({
      hydrationLimits: this.hydrationLimits,
      hydrationScope: this.hydrationScope,
      roots: this.roots,
      transport: {
        fetchById: rejectHydrationFetch,
        fetchQuery: rejectHydrationFetch,
        supportsFieldErrors: this.transport.supportsFieldErrors,
      },
      types: [...this.types.values()],
    });
    reader.clientState.copyReadDefinitionsFrom(this.clientState);
    reader.refSource = this;
    reader.hydrate(state, { merge: 'replace' });
    reader.isHydrationReader = true;

    // References can cross from hydrated parents to pending children. Preserve
    // their metadata in either reader without sharing records or subscriptions.
    reader.cacheOnlyRefs = this.cacheOnlyRefs;
    reader.deferredTargets = this.deferredTargets;
    reader.listTargets = this.listTargets;
    reader.optimisticRefOwners = this.optimisticRefOwners;
    return reader;
  }

  /** @internal */
  exportPersistenceState(): FateDehydratedState<HydrationScope> {
    return {
      data: encodeHydrationValue(
        {
          rootLists: [...this.rootLists].map(([type, keys]) => [type, [...keys]]),
          rootRequests: [...this.rootRequests],
          rootValues: [...this.rootValues],
          store: this.store.dehydrateConfirmed(),
        },
        this.hydrationLimits,
        this.hasOptimisticSnapshots,
      ),
      scope: this.hydrationScope,
      version: 1,
    };
  }

  /** @internal */
  retainPersistenceRequest(request: RequestDescriptor) {
    return this.operationLifetime.retain(request, () => this.scheduleGarbageCollection());
  }

  /** @internal */
  getPersistenceTypes() {
    return this.types.keys();
  }

  /** @internal */
  getPersistenceScope() {
    return this.persistenceScope;
  }

  /** @internal Remote recovery data never includes client-owned fields. */
  isPersistenceScopeCompatible(scope: string) {
    return scope === this.persistenceScope || scope.startsWith(`${this.persistenceScope}|client:`);
  }

  /** @internal */
  hasClientState() {
    return this.clientState.definitions.size > 0;
  }

  /** @internal */
  getClientRecordMaxAge(id: EntityId) {
    return this.clientState.maxAges?.get(parseEntityId(id).type);
  }

  /** @internal */
  isClientOwnedType(type: string) {
    return this.clientState.localTypes.has(type);
  }

  /** @internal */
  isPersistedClientField(id: EntityId, key: string) {
    const { type } = parseEntityId(id);
    const field = key.split('(', 1)[0];
    return this.clientState.isLocalField(type, field) && !this.clientState.isComputed(type, field);
  }

  /** @internal */
  isClientStateList(key: string) {
    const owner = parseListKey(key);
    return !!owner && this.isPersistedClientField(owner.ownerId, owner.field);
  }

  /** @internal */
  getRemotePersistenceSelection(type: string, paths: Iterable<string>) {
    return this.clientState.remoteSelection(type, paths);
  }

  /** @internal Include client relationships when walking to cached server records. */
  getPersistenceSelection(type: string, paths: Iterable<string>, plan?: SelectionPlan) {
    return this.hasClientState() && type !== '__value__'
      ? this.clientState.expand(type, paths, false, plan)
      : paths;
  }

  /** @internal */
  getPersistenceClientRoot(item: QueryRequestDescriptor) {
    const root = this.clientState.roots.get(item.procedure);
    return (
      root && ('id' in root ? toEntityId(root.type, root.id) : this.resolveClientQuery(item)!.id)
    );
  }

  /** @internal Read client edges without copying their values into the read cache. */
  readClientPersistenceRecord(id: EntityId) {
    return this.store.readConfirmed(id)?.record ?? this.clientState.savedRecords.get(id);
  }

  /** @internal */
  readRemotePersistenceRecord(id: EntityId) {
    const value = this.store.readConfirmed(id, true);
    const { type } = parseEntityId(id);
    if (!value || this.isClientOwnedType(type)) {
      return;
    }
    if (!this.hasFieldFailures && !this.clientState.definitions.has(type)) {
      return value;
    }
    const isRemote = (path: string) => {
      const field = path.split('.', 1)[0];
      return (
        !this.isPersistedClientField(id, field) &&
        !(this.hasFieldFailures && findFieldFailure(value.record[field]))
      );
    };
    return {
      paths: value.paths.filter(isRemote),
      record: Object.fromEntries(Object.entries(value.record).filter(([key]) => isRemote(key))),
      stale: value.stale?.filter(isRemote),
    };
  }

  private initializePersistedClientFields(id: EntityId, record: AnyRecord) {
    const { id: rawId, type } = parseEntityId(id);
    const defaults = this.clientState.defaults(type, rawId, record);
    if (defaults) {
      const input = { ...defaults, id: record.id ?? rawId };
      this.writeEntity(
        type,
        input,
        recordPaths(input),
        undefined,
        null,
        undefined,
        undefined,
        undefined,
        rawId,
        true,
      );
    }
  }

  /** @internal */
  clientReferenceIds(record: AnyRecord) {
    const ids = new Set<EntityId>();
    this.markRecordReferences(record, (id) => {
      if (!this.clientState.localTypes.has(parseEntityId(id).type)) {
        ids.add(id);
      }
    });
    return ids;
  }

  /** @internal */
  hasClientReference(id: EntityId) {
    return (
      !this.isClientOwnedType(parseEntityId(id).type) &&
      this.store.hasConfirmedRecordReference(id, (owner, field) =>
        this.isPersistedClientField(owner, field),
      )
    );
  }

  /** @internal */
  captureClientReference(entityId: EntityId): ClientStateReference {
    const { id, type } = parseEntityId(entityId);
    const config = this.getTypeConfig(type);
    const saved = this.clientState.savedReferences.get(entityId);
    const record = this.store.readConfirmed(entityId)?.record;
    const rawId = (record && config.getId(record)) ?? saved?.id ?? record?.id ?? id;
    const fields = { ...saved?.record };
    for (const field of ['id', '__typename', ...getRefetchFields(config.refetch)]) {
      if (record && Object.hasOwn(record, field)) {
        fields[field] = record[field];
      }
    }
    return {
      id: typeof rawId === 'string' || typeof rawId === 'number' ? rawId : id,
      record: fields,
    };
  }

  /** @internal */
  previewClientMutation<T>(apply: () => void, read: (changes: StorePreview) => T): T {
    try {
      return this.store.preview(apply, read);
    } finally {
      this.undoPreviewResolution?.();
      this.undoPreviewResolution = undefined;
    }
  }

  /** @internal */
  captureClientRecord(id: EntityId, record?: AnyRecord) {
    if (!record || !this.clientState.definitions.has(parseEntityId(id).type)) {
      return;
    }
    const fields = Object.entries(record).filter(([key]) => this.isPersistedClientField(id, key));
    if (fields.length) {
      return { __typename: record.__typename, id: record.id, ...Object.fromEntries(fields) };
    }
  }

  /** @internal */
  isInitialClientRecord(id: EntityId) {
    return this.clientState.initialIds.has(id);
  }

  /** @internal */
  restoreClientState(state: ClientStateSnapshot, changes: ClientStateSnapshot) {
    this.collectionRootRevision++;
    this.clientState.savedRecords = state.records;
    this.clientState.savedReferences = state.references;
    if (!changes.records.size && !changes.lists.size) {
      return;
    }
    this.store.transaction(() =>
      this.store.update(() => {
        const deleted = new Set<EntityId>();
        const flushDeleted = () => {
          if (deleted.size) {
            this.deleteRecords(deleted);
            deleted.clear();
          }
        };
        for (const [id, change] of changes.records) {
          // Explicit deletes leave a tombstone. Expiry removes the saved override.
          const record =
            change ?? (!state.records.has(id) && this.clientState.expiringDefaults?.get(id));
          if (record) {
            flushDeleted();
            this.store.merge(id, record, recordPaths(record));
            this.initializePersistedClientFields(id, record);
          } else {
            const { type } = parseEntityId(id);
            if (this.clientState.localTypes.has(type)) {
              deleted.add(id);
            }
          }
        }
        flushDeleted();
        for (const [key, list] of changes.lists) {
          this.store.restoreList(key, list ?? undefined);
        }
      }),
    );
  }

  /** @internal */
  getPersistenceRootLists(type: string) {
    return this.rootLists.get(type) ?? new Set<string>();
  }

  /** @internal */
  getPersistenceQuery(key: string) {
    return this.rootRequests.get(key);
  }

  /** @internal */
  getPersistenceValue(key: string) {
    const value = this.rootValues.get(key);
    return this.hasFieldFailures && findFieldFailure(value) ? undefined : value;
  }

  /** Values supplied only by disk, still eligible for replacement by hydration. */
  private readonly restoredFields = new Map<EntityId, Map<string, unknown>>();
  private readonly restoredLists = new Map<string, List | undefined>();
  private readonly restoredRoots = new Map<string, unknown>();

  // A confirmed write can match disk exactly and produce no store change.
  private confirmRestoredFields(id: EntityId, paths: ReadonlySet<string>) {
    const restored = this.restoredFields.get(id);
    if (!restored || this.store.isRecordingOptimistic || this.store.isPreviewing) {
      return;
    }
    this.store.afterCommit(() => {
      for (const path of paths) {
        const field = path.split('.', 1)[0];
        if (field !== path && restored.has(field)) {
          // Split the disk value only on the first partial embedded write.
          const disk = { [field]: restored.get(field) };
          restored.delete(field);
          for (const leaf of expandStalePaths(disk, [field])) {
            if (leaf !== field) {
              restored.set(leaf, readRecordPath(disk, leaf));
            }
          }
        }
      }
      for (const path of restored.keys()) {
        if (coversPath(paths, path)) {
          restored.delete(path);
        }
      }
      if (!restored.size) {
        this.restoredFields.delete(id);
      }
    });
  }

  private rememberRestoredFields(id: EntityId, fields: ReadonlyArray<string>) {
    const record = this.store.read(id);
    if (!record || !fields.length) {
      return;
    }
    let restored = this.restoredFields.get(id);
    if (!restored) {
      restored = new Map();
      this.restoredFields.set(id, restored);
    }
    for (const field of fields) {
      restored.set(field, record[field]);
    }
  }

  /** Paths in `record` that still hold the value restored from disk. */
  private getRestoredFields(id: EntityId, record: AnyRecord) {
    const restored = this.restoredFields.get(id);
    if (!restored) {
      return undefined;
    }
    const fields = new Set<string>();
    for (const [path, value] of restored) {
      if (Object.is(readRecordPath(record, path), value)) {
        fields.add(path);
      } else {
        restored.delete(path);
      }
    }
    if (!restored.size) {
      this.restoredFields.delete(id);
    }
    return fields;
  }

  /** Whether `key` still holds the value restored from disk. */
  private isRestored<T>(restored: Map<string, T>, key: string, value: T) {
    if (!restored.has(key)) {
      return false;
    }
    if (Object.is(restored.get(key), value)) {
      return true;
    }
    restored.delete(key);
    return false;
  }

  /** @internal Merge a small disk read beneath optimistic layers. */
  restorePersistenceData(state: ClientHydrationState) {
    this.store.update(() => {
      const coverage = new Map(state.store.coverage);
      this.hasOptimisticSnapshots ||= state.store.records.some(
        ([, record]) => latestOptimisticRevision(record) !== undefined,
      );
      const reconcile = this.hasOptimisticSnapshots;
      const stale = new Map(state.store.stale);
      const local = this.persistenceRuntime?.mutateClient && this.hasClientState();
      for (const [id, saved] of state.store.records) {
        const { type } = parseEntityId(id);
        if (local && this.clientState.localTypes.has(type)) {
          continue;
        }
        const savedDeletion = reconcile ? optimisticDeletionRevision(saved) : undefined;
        if (savedDeletion !== undefined) {
          this.deleteRecords(new Set([id]), savedDeletion);
          continue;
        }
        // The normalized key alone cannot distinguish a numeric and a string ID.
        if (this.missingIds?.get(id)?.has(this.getTypeConfig(type).getId(saved))) {
          continue;
        }
        const deleted = this.store.deletionRevision(id);
        if (deleted !== undefined && (latestOptimisticRevision(saved) ?? -1) <= deleted) {
          continue;
        }
        const isRemote = (path: string) => !this.isPersistedClientField(id, path.split('.', 1)[0]);
        const record = local
          ? Object.fromEntries(Object.entries(saved).filter(([field]) => isRemote(field)))
          : saved;
        this.store.restoreRecordStaleness(
          id,
          local ? stale.get(id)?.filter(isRemote) : stale.get(id),
        );
        const existing = this.store.read(id);
        const incarnation =
          reconcile && existing ? reconcileOptimisticDeletion(existing, record) : undefined;
        if (incarnation && incarnation === existing) {
          continue;
        }
        if (incarnation) {
          this.deleteRecords(new Set([id]), optimisticIncarnationFloor(incarnation));
        }
        const paths = coverage.get(id) ?? [];
        const merged = existing ? mergePreservingExisting(record, existing) : record;
        const restoredFields = Object.keys(record).filter(
          (field) =>
            field !== '__typename' &&
            !isOptimisticFieldKey(field) &&
            !(existing && Object.hasOwn(existing, field)),
        );
        this.store.merge(
          id,
          incarnation ??
            (reconcile && existing ? preserveNewerOptimisticFields(record, merged) : merged),
          local ? paths.filter(isRemote) : paths,
        );
        this.rememberRestoredFields(id, restoredFields);
        if (local) {
          this.initializePersistedClientFields(id, record);
        }
      }
      for (const [key, list] of state.store.lists) {
        if (
          !this.store.getListState(key) &&
          !(this.persistenceRuntime?.mutateClient && this.isClientStateList(key))
        ) {
          this.store.setList(key, list);
          this.restoredLists.set(key, this.store.getListState(key));
        }
      }
      this.store.removeRestoredReferencesToDeletions(state.store, this.viewDataCache);
      for (const [key, id] of state.rootRequests) {
        if (!this.rootRequests.has(key)) {
          this.rootRequests.set(key, id);
          this.restoredRoots.set(`request:${key}`, id);
        }
      }
      for (const [key, value] of state.rootValues ?? []) {
        if (!this.rootValues.has(key)) {
          this.rootValues.set(key, value);
          this.restoredRoots.set(`value:${key}`, value);
        }
      }
      for (const [type, keys] of state.rootLists) {
        for (const key of keys) {
          this.registerRootList(type, key);
        }
      }
    });
    this.requestRevision++;
  }

  /** @internal */
  getRetainedRequests() {
    return this.operationLifetime.getDescriptors();
  }

  /** @internal */
  restoreRetainedRequests(requests: ReadonlyArray<RequestDescriptor>) {
    this.operationLifetime.restore(requests);
  }

  /** @internal */
  getOptimisticUpdater(key: string) {
    return this.optimisticUpdaters?.get(key);
  }

  /** @internal */
  hasMutation(key: string, entity: string): boolean {
    return (
      this.mutationEntities?.get(key) === entity &&
      (entity === '__value__' || this.types.has(entity))
    );
  }

  private registerRootList(type: string, key: string) {
    let lists = this.rootLists.get(type);
    if (!lists) {
      lists = new Set();
      this.rootLists.set(type, lists);
    }

    lists.add(key);
  }

  private applyListInsert(listState: List, entityId: EntityId, insert: InsertPosition) {
    const pendingBeforeIds = listState.pendingBeforeIds ?? [];
    const pendingAfterIds = listState.pendingAfterIds ?? [];
    const hasEntity =
      listState.ids.includes(entityId) ||
      pendingBeforeIds.includes(entityId) ||
      pendingAfterIds.includes(entityId);

    if (hasEntity) {
      return { list: listState, pending: false };
    }

    const insertion =
      insert === 'before'
        ? { insertedBeforeIds: [entityId, ...(listState.insertedBeforeIds ?? [])] }
        : { insertedAfterIds: [...(listState.insertedAfterIds ?? []), entityId] };

    const shouldStayPending =
      listState.unloaded ||
      (insert === 'before'
        ? Boolean(listState.pagination?.hasPrevious)
        : Boolean(listState.pagination?.hasNext));

    if (shouldStayPending) {
      return {
        list:
          insert === 'before'
            ? {
                ...listState,
                pendingBeforeIds: [entityId, ...pendingBeforeIds],
              }
            : {
                ...listState,
                pendingAfterIds: [...pendingAfterIds, entityId],
              },
        pending: true,
      };
    }

    const ids = insert === 'before' ? [entityId, ...listState.ids] : [...listState.ids, entityId];
    const cursors = listState.cursors
      ? insert === 'before'
        ? [undefined, ...listState.cursors]
        : [...listState.cursors, undefined]
      : listState.cursors;

    return {
      list: {
        ...listState,
        ...insertion,
        cursors,
        ids,
      },
      pending: false,
    };
  }

  private insertIntoRootLists(type: string, entityId: EntityId, insert: InsertPosition) {
    if (insert === 'none') {
      return;
    }

    const listNames = this.rootLists.get(type);
    if (!listNames) {
      return;
    }

    for (const key of listNames) {
      const listState = this.store.getListState(key);
      if (!listState) {
        continue;
      }

      const next = this.applyListInsert(listState, entityId, insert).list;
      if (next === listState) {
        continue;
      }

      this.store.setList(key, next);
    }
  }

  private exposeListTarget<T extends object>(target: T, metadata: ConnectionMetadata): T {
    Object.defineProperty(target, ConnectionTag, { value: metadata });
    this.listTargets.set(target, metadata);
    return target;
  }

  private nestedListMetadata(
    owner: EntityId,
    field: string,
    plan: SelectionPlan,
    path: string,
    windowScope?: string,
  ) {
    const { type } = parseEntityId(owner);
    const descriptor = this.types.get(type)?.fields?.[field];
    if (!descriptor || descriptor === 'scalar' || !('listOf' in descriptor)) {
      return undefined;
    }
    const args = plan.args.get(path);
    const boundary = plan.boundaries && boundaryFor(path, plan.boundaries);
    return {
      args: args?.value,
      ...(boundary && { boundary: plan.boundaries?.get(boundary) }),
      field,
      hash: args?.hash,
      key: getListKey(owner, field, args?.hash),
      live: plan.live.get(path),
      owner,
      procedure: `${type}.${field}`,
      root: false,
      type: descriptor.listOf,
      windowKey: nestedWindowKey(args?.value, windowScope, path),
    } satisfies ConnectionMetadata;
  }

  /** @internal Resolve invalidation targets before starting the mutation. */
  resolveMutationInvalidation(targets: ReadonlyArray<InvalidationTarget>) {
    const lists = new Set<string>();
    const records = new Set<EntityId>();
    for (const target of targets) {
      const metadata = this.listTargets.get(target);
      if (metadata) {
        lists.add(metadata.key);
      } else if (
        isRecord(target) &&
        ViewsTag in target &&
        typeof target.__typename === 'string' &&
        this.types.has(target.__typename)
      ) {
        const entityId = toEntityId(target.__typename, validateId(target.id));
        records.add(this.resolveEntityId(entityId, target));
      } else {
        throw new Error(
          'fate: Invalidation requires a view ref or a list returned by this client.',
        );
      }
    }
    return {
      ...(lists.size && { invalidate: [...lists] }),
      ...(records.size && { invalidateRecords: [...records] }),
    };
  }

  /** @internal Mark confirmed data stale without evicting its snapshot. */
  invalidateMutationTargets({ invalidate, invalidateRecords }: MutationCommand) {
    if (!this.store.isPreviewing && (invalidate || invalidateRecords)) {
      this.store.update(() => {
        for (const key of invalidate ?? []) {
          if (this.isClientStateList(key)) {
            continue;
          }
          const list = this.store.getListState(key);
          if (list) {
            const generation = this.recordInvalidation(`list:${key}`);
            this.withWriteGeneration(generation, () =>
              this.store.setList(key, { ...list, stale: true }),
            );
          }
        }
        for (const id of invalidateRecords ?? []) {
          const entityId = this.resolveEntityId(id);
          const { type } = parseEntityId(entityId);
          if (this.clientState.localTypes.has(type)) {
            continue;
          }
          const generation = this.recordInvalidation(`entity:${entityId}`);
          // An absent record has no paths for the store to invalidate.
          if (this.missingIds?.delete(entityId)) {
            this.requestRevision++;
          }
          this.acceptWrite(`record:${entityId}`, generation);
          this.withWriteGeneration(generation, () =>
            this.store.invalidateRecord(
              entityId,
              this.clientState.definitions.has(type)
                ? (path) => !this.clientState.isLocalField(type, path.split(/[.(]/, 1)[0])
                : undefined,
            ),
          );
        }
      });
    }
  }

  private recordInvalidation(dependency: string) {
    const generation = ++this.writeGeneration;
    if (this.pendingNetworkRequests || this.pendingReads.size) {
      this.lastInvalidation = generation;
      this.writeVersions.set(`invalidate:${dependency}`, generation);
    }
    return generation;
  }

  private requestInvalidation(request: RequestDescriptor, since = 0) {
    if (this.lastInvalidation <= since) {
      return 0;
    }
    let version = 0;
    for (const dependency of this.requestDependencies(request, true)) {
      version = Math.max(version, this.writeVersions.get(`invalidate:${dependency}`) ?? 0);
    }
    return version;
  }

  private resolveMutationList(target: object, operation: 'Insertion' | 'Removal') {
    let metadata = this.listTargets.get(target);
    const deferred = isDeferred(target) && this.deferredTargets.has(target);
    if (deferred) {
      const reference = getDeferredMetadata(target);
      const owner = this.resolveEntityId(reference.owner, target);
      if (!this.store.read(owner)) {
        throw new Error(`fate: The ${operation.toLowerCase()} list owner is no longer cached.`);
      }
      const descriptor = this.types.get(parseEntityId(owner).type)?.fields?.[reference.field];
      if (descriptor && descriptor !== 'scalar' && 'listOf' in descriptor) {
        metadata = this.nestedListMetadata(
          owner,
          reference.field,
          this.evaluateDeferredPlan(
            owner,
            reference.field,
            reference.selection,
            reference.retentionKey,
          ),
          reference.field,
        );
      }
    }
    if (!metadata || (!deferred && !this.store.getListState(metadata.key))) {
      throw new Error(`fate: ${operation} requires a list returned by this client.`);
    }
    return metadata;
  }

  /** @internal Capture the scoped removals for live and restored mutations. */
  resolveMutationRemoval(remove: MutationRemoval): ReadonlyArray<ResolvedRemoval> {
    const targets: Array<ResolvedRemoval> = [];
    const nodesByList = new Map<string, Set<EntityId>>();
    for (const instruction of Array.isArray(remove) ? remove : [remove]) {
      const { from, node } = isRecord(instruction) ? instruction : {};
      if (!from || typeof from !== 'object' || !isRecord(node) || !(ViewsTag in node)) {
        throw new Error('fate: Scoped removal requires a list and a node view ref.');
      }
      const type = node.__typename;
      if (typeof type !== 'string') {
        throw new Error('fate: Scoped removal requires a list and a node view ref.');
      }
      const metadata = this.resolveMutationList(from, 'Removal');
      if (metadata.type !== type && !this.types.get(metadata.type)?.possibleTypes?.includes(type)) {
        throw new Error(`fate: Cannot remove '${type}' from a '${metadata.type}' list.`);
      }
      const entityId = this.resolveEntityId(toEntityId(type, validateId(node.id)), node);
      let nodes = nodesByList.get(metadata.key);
      if (!nodes) {
        nodes = new Set();
        nodesByList.set(metadata.key, nodes);
      }
      if (!nodes.has(entityId)) {
        const { field, hash, key, owner, procedure, root, type } = metadata;
        targets.push({ list: { field, hash, key, owner, procedure, root, type }, node: entityId });
        nodes.add(entityId);
      }
    }
    return targets;
  }

  /** @internal Apply membership changes in the caller's optimistic transaction. */
  removeMutationTargets(targets: ReadonlyArray<ResolvedRemoval> | undefined, confirmed = false) {
    for (const { list, node } of targets ?? []) {
      const owner = list.root ? list.owner : this.resolveEntityId(list.owner);
      const target =
        owner === list.owner
          ? list
          : { ...list, key: getListKey(owner, list.field, list.hash), owner };
      const entityId = this.resolveEntityId(node);
      if (confirmed && !this.store.isPreviewing) {
        const generation = this.recordInvalidation(`list:${target.key}`);
        this.acceptWrite(`list:${target.key}`, generation);
        this.withWriteGeneration(generation, () => this.deleteConnectionEdge(target, entityId));
      } else {
        this.deleteConnectionEdge(target, entityId);
      }
    }
  }

  /** @internal Capture a mutation's list identities without retaining its result snapshots. */
  resolveMutationInsertion(type: string, insert: MutationInsertion): ResolvedMutationInsertion {
    if (typeof insert === 'string') {
      if (insert !== 'none' && insert !== 'before' && insert !== 'after') {
        throw new Error('fate: Invalid mutation insertion position.');
      }
      return insert;
    }
    const targets: Array<ResolvedInsertion> = [];
    const positions = new Map<string, string>();
    for (const instruction of Array.isArray(insert) ? insert : [insert]) {
      if (
        !isRecord(instruction) ||
        (instruction.position !== 'before' && instruction.position !== 'after') ||
        !instruction.into ||
        typeof instruction.into !== 'object'
      ) {
        throw new Error('fate: Invalid scoped list insertion.');
      }
      const metadata = this.resolveMutationList(instruction.into, 'Insertion');
      if (metadata.type !== type && !this.types.get(metadata.type)?.possibleTypes?.includes(type)) {
        throw new Error(`fate: Cannot insert '${type}' into a '${metadata.type}' list.`);
      }
      if (
        !metadata.root &&
        this.store.read(metadata.owner)?.[argumentFieldKey(metadata.field, metadata.hash)] === null
      ) {
        continue;
      }
      const previous = positions.get(metadata.key);
      if (previous && previous !== instruction.position) {
        throw new Error('fate: Conflicting insertion positions for the same list.');
      }
      if (!previous) {
        const { field, hash, key, owner, procedure, root, type } = metadata;
        targets.push({
          list: { field, hash, key, owner, procedure, root, type },
          position: instruction.position,
        });
        positions.set(metadata.key, instruction.position);
      }
    }
    return targets;
  }

  /** @internal Keep mutation targets alive until an optimistic or durable operation settles. */
  retainMutationTargets({
    insert,
    invalidate = [],
    invalidateRecords = [],
    remove,
  }: MutationCommand) {
    if (
      typeof insert === 'string' &&
      !invalidate.length &&
      !invalidateRecords.length &&
      !remove?.length
    ) {
      return () => {};
    }
    const keys = new Set(invalidate);
    const records = new Set(invalidateRecords);
    for (const { list, node } of remove ?? []) {
      keys.add(list.key);
      records.add(node);
    }
    if (typeof insert !== 'string') {
      for (const { list } of insert) {
        keys.add(list.key);
      }
    }
    const releaseLists = retainTargets(this.mutationLists, keys);
    const releaseRecords = retainTargets(this.mutationRecords, records);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        releaseLists();
        releaseRecords();
      }
    };
  }

  /** @internal Apply explicit membership changes in the caller's optimistic transaction. */
  insertMutationTargets(entityId: EntityId, targets: ReadonlyArray<ResolvedInsertion>) {
    if (this.store.deletionRevision(entityId) !== undefined) {
      return;
    }
    for (const { list, position } of targets) {
      if (
        !list.root &&
        this.store.read(list.owner)?.[argumentFieldKey(list.field, list.hash)] === null
      ) {
        continue;
      }
      const previous = this.store.getListState(list.key) ?? { ids: [], unloaded: true };
      const { list: next } = this.applyListInsert(previous, entityId, position);
      if (next !== previous) {
        this.store.setList(list.key, next);
        if (!next.unloaded) {
          this.syncNestedConnectionOwnerField(list, entityId, next, 'insert');
        }
      }
    }
  }

  getTypeConfig(type: string): TypeConfig {
    const config = this.types.get(type);
    if (!config) {
      throw new Error(`fate: Unknown entity type '${type}'.`);
    }
    return config;
  }

  private getListNodeType(type: string, field: string): string {
    const descriptor = this.getTypeConfig(type).fields?.[field];
    if (!descriptor || descriptor === 'scalar' || !('listOf' in descriptor)) {
      throw new Error(`fate: Could not find node type for '${type}.${field}'.`);
    }
    return descriptor.listOf;
  }

  /** @internal Validates local wiring without requiring network connectivity. */
  validatePersistence(key?: string): void {
    if (this.mutationEntities?.size) {
      this.requireDurableMutationTransport(key);
    }
  }

  /** @internal Whether server mutations can safely be journaled and retried. */
  supportsDurableMutations(key?: string): boolean {
    return (
      typeof this.transport.mutateDurably === 'function' &&
      (key === undefined ||
        !this.transport.durableMutations ||
        this.transport.durableMutations.includes(key))
    );
  }

  /** @internal */
  persistMutation(command: MutationCommand, onPersisted: () => void): Promise<unknown> {
    if (!this.persistenceRuntime) {
      throw new Error('fate: Persistence is not configured.');
    }
    this.requireDurableMutationTransport(command.key);
    const { entity, key, optimistic, plan } = command;
    if (this.aliases && plan && hasAliases(plan.paths)) {
      const paths = optimistic
        ? new Set([...plan.paths, ...collectImplicitSelectedPaths(optimistic)])
        : plan.paths;
      this.aliases.validateMutationSelection?.(
        key,
        entity === '__value__' ? paths : this.remoteSelection(entity, paths, plan),
      );
    }
    return this.persistenceRuntime.mutate(command, onPersisted);
  }

  /** @internal */
  persistClientMutation<T>(
    run: (commit: (apply: () => void) => void | Promise<void>) => Promise<T>,
    persistence: Pick<PromiseWithResolvers<void>, 'reject' | 'resolve'>,
  ) {
    if (!this.persistenceRuntime?.mutateClient) {
      persistence.reject(new Error('fate: This mutation is not persisted locally.'));
      return run((apply) => apply());
    }
    return this.persistenceRuntime.mutateClient((commit) =>
      run(async (apply) => {
        await commit(apply);
        persistence.resolve();
      }),
    );
  }

  /** @internal */
  assertPersistenceActive(): void {
    if (
      this.persistenceDisposal?.signal.aborted ||
      this.persistence?.getSnapshot().status === 'disposed'
    ) {
      throw new Error('fate: Persistence was disposed.');
    }
  }

  /** @internal */
  disposePersistence(): void {
    this.persistenceDisposal?.abort();
    for (const { unsubscribe } of this.liveSubscriptions.values()) {
      try {
        unsubscribe();
      } catch {
        /* One transport cannot prevent the other subscriptions from closing. */
      }
    }
    this.liveSubscriptions.clear();
  }

  /** Release the client's live subscriptions when its session ends. */
  closeLiveSubscriptions(): void {
    try {
      this.transport.closeLiveSubscriptions?.();
    } catch (error) {
      this.reportLiveError(error);
    }
    const subscriptions = [...this.liveSubscriptions.values()];
    this.liveSubscriptions.clear();
    for (const { connections, unsubscribe } of subscriptions) {
      connections?.clear();
      try {
        unsubscribe();
      } catch (error) {
        this.reportLiveError(error);
      }
    }
  }

  private requireDurableMutationTransport(key?: string): void {
    if (!this.supportsDurableMutations(key)) {
      throw new FateRequestError(
        'BAD_REQUEST',
        'fate: Persisted mutations require transport.mutateDurably connected to a server idempotency handler. Configure that adapter, or use persist: false for immediate calls. Cache persistence remains available.',
      );
    }
  }

  async executeMutation(
    key: string,
    input: unknown,
    select: ReadonlySet<string>,
    options: {
      identity?: MutationIdentity;
      mutationId?: string;
      plan?: SelectionPlan;
    } = {},
  ): Promise<unknown> {
    if (options.plan) {
      this.assertBoundaries(options.plan);
    }
    if (options.identity) {
      this.requireDurableMutationTransport(key);
    } else if (!this.transport.mutate) {
      throw new Error(
        `fate: transport does not support mutations. Please provide a 'mutate' implementation in your transport.`,
      );
    }

    const entity = this.mutationEntities?.get(key);
    if (entity && entity !== '__value__') {
      select = new Set(this.remoteSelection(entity, select, options.plan));
    }
    const selectionArgs = resolvedArgsFromPlan(options.plan);
    const argsPayload = entity
      ? this.clientState.remoteArgs(entity, selectionArgs, options.plan)
      : selectionArgs;
    let result: unknown;
    try {
      result = await this.trackPendingRequest(() =>
        options.identity
          ? this.dispatch.mutateDurably!(
              key as any,
              input as any,
              select,
              options.identity,
              argsPayload,
            )
          : options.mutationId
            ? this.dispatch.mutate!(key as any, input as any, select, argsPayload, {
                mutationId: options.mutationId,
              })
            : this.dispatch.mutate!(key as any, input as any, select, argsPayload),
      );
    } catch (error) {
      result = this.recoverResponse(error, options.plan, entity);
    }
    return entity ? this.clientState.sanitize(entity, result) : result;
  }

  write(
    type: string,
    data: AnyRecord,
    select: ReadonlySet<string>,
    plan?: SelectionPlan,
    insert?: InsertPosition,
  ) {
    return this.store.batch(() => this.writeEntity(type, data, select, plan, null, insert));
  }

  /** @internal Commit staged patches, sharing only selection metadata within this commit. */
  writeClientRecords(writes: ReadonlyArray<ClientStateWrite>) {
    const batches =
      writes.length > 1
        ? new Map<
            SelectionPlan | undefined,
            { normalization: NormalizationContext; paths: Map<string, Set<string>> }
          >()
        : undefined;
    const deleted = new Set<EntityId>();
    const flushDeleted = () => {
      if (deleted.size) {
        this.deleteRecords(deleted);
        deleted.clear();
      }
    };
    for (const operation of writes) {
      const { id: entityId } = operation;
      const { id, type } = parseEntityId(entityId);
      if ('append' in operation || 'remove' in operation) {
        flushDeleted();
        const { field, members } = 'append' in operation ? operation.append : operation.remove;
        const record = this.store.confirmedRecord(entityId);
        if (!record) {
          throw new Error(`fate: Cannot update missing client record '${entityId}'.`);
        }
        const previous = record[field];
        let next = Array.isArray(previous) ? previous.filter(isNodeRef) : [];
        const size = next.length;
        if ('remove' in operation) {
          next = next.filter((ref) => !members.has(getNodeRefId(ref)));
        } else {
          const seen = new Set(next.map(getNodeRefId));
          for (const member of members) {
            if (!seen.has(member)) {
              if (!this.store.confirmedRecord(member)) {
                throw new Error(
                  `fate: Cannot append missing record '${member}' to '${type}.${field}'.`,
                );
              }
              next.push(createNodeRef(member));
            }
          }
        }
        if (next.length !== size) {
          this.writeEntity(
            type,
            { [field]: next, id: record.id ?? id },
            new Set([field]),
            undefined,
            null,
            undefined,
            undefined,
            undefined,
            id,
          );
        }
        continue;
      }
      const { data, plan, prefix, remote } = operation;
      if (data === null) {
        deleted.add(entityId);
        continue;
      }
      // Preserve staged ordering: later replacements may recreate a deleted ID.
      flushDeleted();
      // Repeated relationship replacements often include unchanged scalar leaves.
      // Compare at commit time: a resolver may have awaited while other writes landed.
      if (
        !remote &&
        this.isClientOwnedType(type) &&
        !this.store.isRecordingOptimistic &&
        !this.store.hasStaleRecord(entityId)
      ) {
        const existing = this.store.read(entityId);
        const keys = Object.keys(data);
        const fields = this.getTypeConfig(type).fields;
        if (
          existing &&
          keys.every(
            (key) =>
              (key === 'id' || key === '__typename' || fields?.[key] === 'scalar') &&
              Object.hasOwn(existing, key) &&
              Object.is(existing[key], data[key]) &&
              this.store.hasCoverage(entityId, key),
          )
        ) {
          const generation = this.applyingGeneration ?? ++this.writeGeneration;
          if (this.restoredFields.has(entityId)) {
            this.confirmRestoredFields(entityId, new Set(keys));
          }
          for (const key of keys) {
            this.acceptFieldWrite(entityId, key, generation);
          }
          continue;
        }
      }
      let select = recordPaths(data);
      let normalization: NormalizationContext | undefined;
      if (batches) {
        let batch = batches.get(plan);
        if (!batch) {
          batch = { normalization: createNormalizationContext(), paths: new Map() };
          batches.set(plan, batch);
        }
        const key = JSON.stringify([...select]);
        const previous = batch.paths.get(key);
        if (previous) {
          select = previous;
        } else {
          batch.paths.set(key, select);
        }
        normalization = batch.normalization;
        // Each staged write is a separate replacement, not another window of
        // the same response. Only compiled selection metadata can be shared.
        normalization.windows.clear();
      }
      const write = () =>
        this.writeEntity(
          type,
          data,
          select,
          plan,
          prefix ?? null,
          undefined,
          normalization,
          undefined,
          id,
        );
      if (remote) {
        this.withMutationWrite(plan, write);
      } else {
        write();
      }
    }
    flushDeleted();
  }

  /** @internal Normalize an optimistic patch identified by its mutation input. */
  writeOptimistic(
    type: string,
    id: string | number,
    data: AnyRecord,
    select: ReadonlySet<string>,
    plan: SelectionPlan | undefined,
    insert: InsertPosition,
    mutationId?: string,
  ) {
    return this.writeEntity(
      type,
      data,
      select,
      plan,
      null,
      insert,
      createNormalizationContext(mutationId),
      undefined,
      id,
    );
  }

  /** @internal Normalize mutation snapshots while retaining unrelated loaded pages. */
  writeMutationResult(
    type: string,
    data: AnyRecord,
    select: ReadonlySet<string>,
    plan?: SelectionPlan,
    insert?: InsertPosition,
  ) {
    return this.withMutationWrite(plan, () => this.write(type, data, select, plan, insert));
  }

  private withMutationWrite<T>(plan: SelectionPlan | undefined, write: () => T): T {
    const previous = this.mutationWrite;
    const fields = plan ? new Set<string>() : undefined;
    if (fields && plan) {
      for (const path of plan.paths) {
        const parts = path.split('.');
        for (let index = 1; index <= parts.length; index++) {
          fields.add(parts.slice(0, index).join('.'));
        }
      }
    }
    this.mutationWrite = { fields };
    try {
      return write();
    } finally {
      this.mutationWrite = previous;
    }
  }

  deleteRecord(type: string, id: string | number, revision?: number) {
    this.deleteRecords(new Set([toEntityId(type, id)]), revision);
  }

  /** @internal Tell a mutation settlement whether a versioned deletion was accepted. */
  commitVersionedMutationDeletion(type: string, id: string | number, revision: number) {
    const entityId = toEntityId(type, id);
    return (
      this.store.deletionRevision(entityId) === revision ||
      this.deleteRecords(new Set([entityId]), revision).has(entityId)
    );
  }

  /** @internal Check the incarnation of an entity referenced by a received snapshot. */
  canReferenceEntity(id: EntityId, record: AnyRecord) {
    if (!this.hasOptimisticSnapshots) {
      return true;
    }
    if (this.store.deletionRevision(id) !== undefined) {
      return false;
    }
    const floor = this.store.incarnationFloor(id);
    if (floor === undefined || this.store.isRecordingOptimistic) {
      return true;
    }
    const snapshot = readOptimisticSnapshot(record);
    return snapshot === undefined || snapshot.revision > floor;
  }

  private deleteRecords(ids: ReadonlySet<EntityId>, revision?: number) {
    const versionedDeletion = isSnapshotRevision(revision) ? revision : undefined;
    this.hasOptimisticSnapshots ||= versionedDeletion !== undefined;
    return this.store.update(() => {
      const deleted = new Set<EntityId>();
      for (const entityId of ids) {
        const previousDeletion = this.store.deletionRevision(entityId);
        const current =
          !this.hasOptimisticSnapshots || this.store.isRecordingOptimistic
            ? undefined
            : latestOptimisticRevision(this.store.read(entityId));
        const next = versionedDeletion ?? current;
        if (
          (previousDeletion !== undefined && (next === undefined || next <= previousDeletion)) ||
          (current !== undefined && next !== undefined && next < current)
        ) {
          continue;
        }
        if (!this.store.isPreviewing) {
          this.boundDeferredPlans.delete(entityId);
          this.evaluatedDeferredPlans.delete(entityId);
          this.viewDataCache.invalidate(entityId);
          this.stableRefs.delete(entityId);
          this.clientState.collect(entityId);
        }
        this.store.deleteRecord(entityId, next);
        deleted.add(entityId);
      }
      this.store.removeReferencesToMany(deleted, this.viewDataCache);
      return deleted;
    });
  }

  private ownerRef(entityId: EntityId): ViewRef<string> {
    const { id, type } = parseEntityId(entityId);
    return this.stableRefWithViewNames(type, id, emptySet);
  }

  private stableRefWithViewNames<TName extends string>(
    type: TName,
    id: string | number,
    viewNames: ReadonlySet<string>,
  ): ViewRef<TName> {
    if (this.refSource) {
      return this.refSource.stableRefWithViewNames(type, id, viewNames);
    }
    const entityId = toEntityId(type, id);
    const names = viewNamesForType(viewNames, type);
    const key = `${typeof id}:${String(id)}:${getViewNamesKey(names)}`;
    let refs = this.stableRefs.get(entityId);
    if (!refs) {
      refs = new Map();
      this.stableRefs.set(entityId, refs);
    }

    const existing = refs.get(key)?.deref();
    if (existing) {
      return existing as ViewRef<TName>;
    }

    const ref = createRefWithViewNames(type, id, names);
    const resolution = this.optimisticEntityResolutions.get(entityId)?.deref();
    if (resolution) {
      this.optimisticRefResolutions.set(ref, resolution);
    }
    const reference = new WeakRef(ref);
    refs.set(key, reference);
    this.collectionRootRevision++;
    this.collectedRefs.register(ref, { entityId, key, reference });
    return ref;
  }

  /** Return incoming record edges without fetching or retaining either endpoint. */
  owners<T extends Entity, Name extends string>(
    targets: ViewRef<Name> | ReadonlyArray<ViewRef<Name>> | null,
    relation: OwnerRelation<T, NoInfer<Name>>,
  ) {
    const edges: Array<{ owner: ViewRef<T['__typename']>; target: ViewRef<Name> }> = [];
    const refs: ReadonlyArray<ViewRef<Name>> =
      targets === null ? [] : 'id' in targets ? [targets] : targets;
    for (const target of refs) {
      const key = toEntityId(target.__typename, target.id);
      for (const id of this.store.owners(key, relation.field)) {
        const owner = parseEntityId(id);
        if (owner.type === relation.type) {
          edges.push({ owner: this.ref<T>(relation.type, owner.id, relation.view), target });
        }
      }
    }
    return edges;
  }

  /** Subscribe to incoming edges, including the first owner of a missing record. */
  observeOwners<T extends Entity, Name extends string>(
    targets: ViewRef<Name> | ReadonlyArray<ViewRef<Name>> | null,
    relation: OwnerRelation<T, NoInfer<Name>>,
  ) {
    let snapshot = this.owners<T, Name>(targets, relation);
    const getSnapshot = () => {
      const next = this.owners<T, Name>(targets, relation);
      if (
        next.length !== snapshot.length ||
        next.some(
          ({ owner, target }, i) => owner !== snapshot[i].owner || target !== snapshot[i].target,
        )
      ) {
        snapshot = next;
      }
      return snapshot;
    };
    const subscribe = (listener: () => void) => {
      const refs: ReadonlyArray<ViewRef<Name>> =
        targets === null ? [] : 'id' in targets ? [targets] : targets;
      let pending = false;
      let active = true;
      const changed = () => {
        if (!pending) {
          pending = true;
          queueMicrotask(() => {
            pending = false;
            if (active) {
              listener();
            }
          });
        }
      };
      const stops = refs.map((ref) =>
        this.store.subscribeOwners(toEntityId(ref.__typename, ref.id), changed),
      );
      return () => {
        active = false;
        for (const stop of stops) {
          stop();
        }
      };
    };
    return { getSnapshot, subscribe };
  }

  ref<T extends Entity>(
    type: T['__typename'],
    id: string | number,
    view: View<T, Selection<T>>,
  ): ViewRef<T['__typename']> {
    return this.stableRefWithViewNames(type, id, getViewNames(view));
  }

  rootListRef<M extends BoundaryMode>(
    entityId: EntityId,
    rootView: View<any, any> & { items: { node: ErrorBoundary<unknown, M> } },
  ): BoundaryValue<ViewRef<string>, M>;
  rootListRef(entityId: EntityId, rootView: View<any, any>): ViewRef<string>;
  rootListRef(entityId: EntityId, rootView: View<any, any>) {
    const { id, type } = parseEntityId(entityId);
    const node = ((rootView as AnyRecord).items as AnyRecord | undefined)?.node;
    if (isBoundary(node)) {
      const ref = this.stableRefWithViewNames(
        type,
        id,
        getRootViewNames(node.selection as View<any, any>),
      );
      return this.listNodeResult(
        entityId,
        ref,
        this.clientState.fieldErrorPlan(type, getSelectionPlan(rootView, null)),
        getViewSignature(rootView),
      );
    }
    return this.stableRefWithViewNames(type, id, getRootViewNames(rootView));
  }

  /** @internal Track the fields that decide whether each visible row succeeds. */
  readBoundedRows(list: List, view: View<any, any>, type: string, previous?: BoundedRows) {
    const coverage = new ViewCoverageBuilder();
    const plan = this.clientState.fieldErrorPlan(type, getSelectionPlan(view, null));
    const scope = getViewSignature(view);
    const { items } = view as { items: { node: ErrorBoundary<View<any, any>> } };
    const names = getRootViewNames(items.node.selection);
    // Only flat selections can be validated from the row's own revision.
    const local =
      previous && ![...plan.paths].some((path) => path.includes('.'))
        ? previous.dependencies
        : undefined;
    const rows = getListEntries(list).map(({ cursor, id }, index) => {
      const before = previous?.snapshot.rows[index];
      if (local && before && this.viewDataCache.unchangedEntity(id, local)) {
        const fields = previous.coverage.get(id);
        if (fields) {
          coverage.merge(id, fields);
          return before;
        }
      }
      const entity = parseEntityId(id);
      const ref = this.stableRefWithViewNames(entity.type, entity.id, names);
      const node = this.listNodeResult(id, ref, plan, scope, coverage, before?.node);
      return before && node === before.node ? before : { cursor, node };
    });
    const dependencies = this.viewDataCache.capture(coverage, previous?.dependencies);
    return {
      coverage,
      dependencies,
      isCurrent: () => this.viewDataCache.isCurrent(dependencies),
      snapshot:
        previous && recycleViewResult(rows, previous.snapshot.rows) === previous.snapshot.rows
          ? previous.snapshot
          : { ...list, rows },
    };
  }

  private listNodeResult(
    id: EntityId,
    ref: ViewRef<string>,
    plan: SelectionPlan,
    scope: string,
    coverage?: ViewCoverageBuilder,
    previous?: ListNode,
  ) {
    const mode = plan.boundaries?.get('*');
    if (!mode) {
      return ref;
    }
    const record = this.store.read(id);
    const errors = record && selectedErrors(record, plan, this.store, id, scope, '*', coverage);
    if (
      previous &&
      'ok' in previous &&
      (previous.ok
        ? !errors && ref === previous.value
        : recycleViewResult(errors, previous.errors) === previous.errors)
    ) {
      return previous;
    }
    return fieldResult(mode, ref, errors);
  }

  /** @internal A retained reader can still hold a ref to a deleted record. */
  isViewRefDeleted(ref: ViewRef<string>) {
    return this.store.isRecordDeleted(
      this.resolveEntityId(toEntityId(ref.__typename, ref.id), ref),
    );
  }

  readView<V extends View<any, any>>(
    view: V,
    ref: ViewRef<ViewEntityName<V>>,
  ): FateThenable<ViewSnapshot<ViewEntity<V>, ViewSelection<V>>>;
  readView<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
  ): FateThenable<ViewSnapshot<T, S>>;
  readView<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
  ): FateThenable<ViewSnapshot<T, S>> {
    return this.readViewInternal(view, ref, undefined);
  }

  /** Read a complete cached snapshot synchronously, without fetching or restoring persisted data. */
  peekView<V extends View<any, any>>(
    view: V,
    ref: ViewRef<ViewEntityName<V>>,
  ): ViewSnapshot<ViewEntity<V>, ViewSelection<V>> | undefined;
  peekView<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
  ): ViewSnapshot<T, S> | undefined;
  /** Include incomplete snapshots without fetching the missing fields. */
  peekView<V extends View<any, any>>(
    view: V,
    ref: ViewRef<ViewEntityName<V>>,
    options: { partial: true },
  ): PartialViewSnapshot<ViewEntity<V>, ViewSelection<V>> | undefined;
  peekView<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
    options?: { partial: true },
  ): ViewSnapshot<T, S> | PartialViewSnapshot<T, S> | undefined {
    return this.readViewInternal<T, S, V>(view, ref, undefined, options?.partial ? 'partial' : true)
      ?.value;
  }

  /** @internal Keeps failures stable across discarded React render attempts. */
  readViewForRender<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
    scope?: object,
  ): FateThenable<ViewSnapshot<T, S>> {
    return this.readViewInternal(view, ref, scope ?? null);
  }

  private pendingViewSnapshot<T extends Entity, S extends Selection<T>>(
    key: string,
    view: View<T, S>,
    ref: ViewRef<T['__typename']>,
    work: () => Promise<unknown>,
    resolve: (joined: boolean) => ViewSnapshot<T, S> | PromiseLike<ViewSnapshot<T, S>>,
    plan?: SelectionPlan,
  ): FateThenable<ViewSnapshot<T, S>> {
    let pending = this.pendingViews.get(key);
    const joined = pending !== undefined;
    if (!pending) {
      pending = {
        plan,
        snapshots: new WeakMap(),
        work: work().finally(() => this.pendingViews.delete(key)),
      };
      this.pendingViews.set(key, pending);
    }
    let snapshots = pending.snapshots.get(view);
    if (!snapshots) {
      snapshots = new WeakMap();
      pending.snapshots.set(view, snapshots);
    }
    let snapshot = snapshots.get(ref);
    if (!snapshot) {
      const work =
        joined && plan?.boundaries && pending.plan
          ? this.shareBoundaries(pending.work, pending.plan, plan)
          : pending.work;
      snapshot = work.then(() => resolve(joined));
      snapshots.set(ref, snapshot);
    }
    // oxlint-disable-next-line quality/no-chained-type-assertions -- React instruments the cached pending promise when it suspends on this read.
    return snapshot as unknown as FateThenable<ViewSnapshot<T, S>>;
  }

  private readViewInternal<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
    renderScope: object | null | undefined,
  ): FateThenable<ViewSnapshot<T, S>>;
  private readViewInternal<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
    renderScope: object | null | undefined,
    cacheOnly: boolean | 'partial',
  ): Pick<FateThenable<ViewSnapshot<T, S>>, 'value'> | undefined;
  private readViewInternal<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
    renderScope: object | null | undefined,
    cacheOnly: boolean | 'partial' = false,
  ): Pick<FateThenable<ViewSnapshot<T, S>>, 'value'> | undefined {
    view = resolveView(view, ref);
    const persistence = this.persistence;
    const status = persistence?.getSnapshot().status;
    if (cacheOnly && persistence && status !== 'ready') {
      return undefined;
    }
    const id = ref.id;
    const type = ref.__typename;
    if (id == null) {
      const received = Object.keys(ref).length > 0 ? `'${JSON.stringify(ref)}'` : 'an empty object';

      throw new Error(
        `fate: Invalid view reference. Expected 'id' to be provided as part of the reference, received ${received}. Did you forget to spread the correct view into its parent or pass the wrong ref to 'useView'?`,
      );
    }

    if (type == null) {
      throw new Error(
        `fate: Invalid view reference. Expected '__typename' to be provided as part of the reference, received '${JSON.stringify(ref)}'.`,
      );
    }

    const entityId = toEntityId(type, id);
    const resolvedEntityId = this.resolveEntityId(entityId, ref);
    if (resolvedEntityId !== entityId) {
      const { id: resolvedId, type: resolvedType } = parseEntityId(resolvedEntityId);
      return this.readViewInternal<T, S, V>(
        view,
        this.stableRefWithViewNames(
          resolvedType as T['__typename'],
          resolvedId,
          getViewNames(view),
        ),
        renderScope,
        cacheOnly,
      );
    }
    const viewNames = getViewNames(view);
    const refViews = ref[ViewsTag];

    if (!refViews || ![...viewNames].every((name) => refViews.has(name))) {
      const received = refViews ? [...refViews].join(', ') : JSON.stringify(ref);

      if (refViews && hasMismatchedViewParameters(view, ref)) {
        throw new Error(
          `fate: View parameters do not match the reference. Expected '${[...viewNames].join("', '")}', received '${received}'. Bind parameters in the parent request or view, then read the existing binding with useView(ViewDefinition, ref) instead of useView(ViewDefinition(parameters), ref). If the reference carries multiple bindings of this view, use named fragment aliases or an explicitly matching binding.`,
        );
      }

      throw new Error(
        `fate: Invalid view reference. Expected the provided ref to include the view(s) '${[...viewNames].join("', '")}', received '${received}'. You can fix this issue by spreading the correct view into its parent so fate can create the correct view refs for you.`,
      );
    }

    const cached = this.viewDataCache.get(entityId, view, ref);
    if (cached && !cacheOnly && (!persistence || status === 'ready' || status === 'restoring')) {
      this.renderReadErrors.clear(view, ref);
      return cached as FateThenable<ViewSnapshot<T, S>>;
    }

    const plan = getSelectionPlan(view, ref);
    this.assertBoundaries(plan);
    const selectedPaths = plan.paths;
    const missing = this.missingForSelection(entityId, selectedPaths, plan);

    if (
      persistence &&
      status !== 'ready' &&
      (status !== 'restoring' || (missing.size > 0 && !this.cacheOnlyRefs.has(ref)))
    ) {
      const key = `restore:${ref.__typename}:${ref.id}:${[...getViewNames(view)].sort().join(',')}`;
      return this.renderReadErrors.read(view, ref, renderScope, key, () =>
        this.pendingViewSnapshot(
          key,
          view,
          ref,
          () => persistence.ready,
          () => {
            if (this.persistence?.getSnapshot().status === 'disposed') {
              throw new Error('fate: Persistence was disposed.');
            }
            return this.readViewInternal<T, S, V>(view, ref, renderScope);
          },
        ),
      ) as FateThenable<ViewSnapshot<T, S>>;
    }
    if (cacheOnly) {
      if (!this.store.read(entityId)) {
        return undefined;
      }
      // Even a cached snapshot may be incomplete after a stalled fetch.
      // Keep partial previews out of the complete snapshot cache.
      if (missing.size) {
        if (cacheOnly !== 'partial') {
          return undefined;
        }
        const value = this.readViewSelection<T, S>(view, ref, entityId, plan, true);
        if (this.cacheOnlyRefs.has(ref)) {
          this.markCacheOnly(value.data);
        }
        return { value };
      }
      if (cached) {
        return cached as FateThenable<ViewSnapshot<T, S>>;
      }
    }

    const resolveSnapshot = () => {
      this.renderReadErrors.clear(view, ref);
      const resolvedView = this.readViewSelection<T, S>(view, ref, entityId, plan);
      if (this.cacheOnlyRefs.has(ref)) {
        this.markCacheOnly(resolvedView.data);
      }

      const thenable = {
        status: 'fulfilled',
        then: <TResult1 = ViewSnapshot<T, S>, TResult2 = never>(
          onfulfilled?: (value: ViewSnapshot<T, S>) => TResult1 | PromiseLike<TResult1>,
          onrejected?: (reason: unknown) => TResult2 | PromiseLike<TResult2>,
        ): PromiseLike<TResult1 | TResult2> =>
          Promise.resolve(resolvedView).then(onfulfilled, onrejected),
        value: resolvedView,
      } as const;

      this.viewDataCache.set(entityId, view, ref, thenable);
      return thenable;
    };

    if (missing.size === 0) {
      this.clearStalledRequestsForEntity(entityId);
      return resolveSnapshot();
    }

    if (missing.size > 0) {
      if (this.isHydrationReader && !this.isMissingById(entityId, id)) {
        throw new Error(`fate: The server hydration snapshot is missing data for '${entityId}'.`);
      }
      if (this.cacheOnlyRefs.has(ref)) {
        throw new Error('fate: Cache-only view is missing selected fields.');
      }
      const key = this.pendingKey(
        entityId,
        new Set([...missing].map((path) => getStoragePath(path, plan))),
      );
      const args = resolvedArgsFromPlan(plan);
      // Views can share list storage while requesting different page sizes.
      const stalledKey = args ? `${key}|${hashArgs(args)}` : key;

      return this.renderReadErrors.read(view, ref, renderScope, stalledKey, () => {
        const pendingOptimistic = this.getPendingOptimisticMutations(entityId);
        if (pendingOptimistic) {
          return this.pendingViewSnapshot(
            key,
            view,
            ref,
            () => Promise.all(pendingOptimistic),
            () => this.readView<T, S, V>(view, ref),
          );
        }
        if (this.isMissingById(entityId, id) || this.stalledRequests.has(stalledKey)) {
          return resolveSnapshot();
        }

        return this.pendingViewSnapshot(
          key,
          view,
          ref,
          () =>
            this.trackPendingRequest(async () => {
              const persistence = this.persistenceRuntime;
              if (persistence) {
                const persistedRequest: RequestDescriptor = {
                  items: [
                    {
                      ids: [id],
                      kind: 'node',
                      name: type,
                      plan,
                      refViewNames: new Set(),
                      type,
                      viewSignature: '',
                    },
                  ],
                  key: `view:${key}`,
                };
                await persistence.restoreRequest(persistedRequest);
                const remaining = this.missingForSelection(entityId, selectedPaths, plan);
                if (remaining.size) {
                  await this.fetchMissingFields(type, id, remaining, plan);
                  persistence.fetched({
                    ...persistedRequest,
                    items: persistedRequest.items.map((item) => ({
                      ...item,
                      plan: { ...item.plan, paths: remaining },
                    })),
                    key: `${persistedRequest.key}:${JSON.stringify([...remaining].sort())}`,
                  });
                }
              } else {
                await this.fetchMissingFields(type, id, missing, plan);
              }
            }),
          (joined) => {
            if (!joined && this.missingForSelection(entityId, selectedPaths, plan).size > 0) {
              if (this.store.read(entityId)) {
                this.stalledRequests.add(stalledKey);
              }
              return resolveSnapshot().value;
            }
            return this.readViewInternal<T, S, V>(view, ref, renderScope);
          },
          plan,
        );
      }) as FateThenable<ViewSnapshot<T, S>>;
    }
    return resolveSnapshot();
  }

  readDeferred<T>(deferred: Deferred<T>): PromiseLike<DeferredSnapshot<T>> {
    return this.readDeferredInternal(deferred, undefined);
  }

  private evaluateDeferredPlan(
    owner: EntityId,
    field: string,
    selection: unknown,
    retentionKey?: string,
  ) {
    const plan = getDeferredSelectionPlan(field, selection);
    if (!(plan.args.size || plan.deferred?.length)) {
      return plan;
    }
    this.collectionRootRevision++;
    if (retentionKey !== undefined) {
      let evaluated = this.boundDeferredPlans.get(owner);
      if (!evaluated) {
        evaluated = new Map();
        this.boundDeferredPlans.set(owner, evaluated);
      }
      evaluated.set(retentionKey, plan);
    }
    if (isRecord(selection)) {
      let evaluated = this.evaluatedDeferredPlans.get(owner);
      if (!evaluated) {
        evaluated = new WeakMap();
        this.evaluatedDeferredPlans.set(owner, evaluated);
      }
      let fields = evaluated.get(selection);
      if (!fields) {
        fields = new Map();
        evaluated.set(selection, fields);
      }
      fields.set(field, plan);
    }
    return plan;
  }

  /** @internal Keeps deferred failures stable across discarded React renders. */
  readDeferredForRender<T>(
    deferred: Deferred<T>,
    scope?: object,
  ): PromiseLike<DeferredSnapshot<T>> {
    return this.readDeferredInternal(deferred, scope ?? null);
  }

  private readDeferredInternal<T>(
    deferred: Deferred<T>,
    renderScope: object | null | undefined,
  ): PromiseLike<DeferredSnapshot<T>> {
    const metadata = getDeferredMetadata(deferred);
    const resolvedOwner = this.resolveEntityId(metadata.owner, deferred);
    const parsedOwner = parseEntityId(resolvedOwner);
    const ownerRecord = this.store.read(resolvedOwner);
    const rawOwnerId =
      ownerRecord && (typeof ownerRecord.id === 'string' || typeof ownerRecord.id === 'number')
        ? ownerRecord.id
        : parsedOwner.id;
    const ownerType = parsedOwner.type || metadata.type;
    const plan = this.evaluateDeferredPlan(
      resolvedOwner,
      metadata.field,
      metadata.selection,
      metadata.retentionKey,
    );
    this.assertBoundaries(plan);
    const selectedPaths = plan.paths;
    const missing = this.missingForSelection(resolvedOwner, selectedPaths, plan);
    const hasMissingList = () =>
      this.hasMissingDeferredList(resolvedOwner, ownerType, metadata.field, plan);
    const listMissing = hasMissingList();
    const fetchPaths = listMissing ? selectedPaths : missing;
    const cacheOnly = this.cacheOnlyRefs.has(deferred);

    const resolveSnapshot = () => {
      this.renderReadErrors.clear(deferred, deferred);
      const ownerRef = this.stableRefWithViewNames(ownerType, rawOwnerId, new Set());
      const snapshot = this.readViewSelection(
        { [metadata.field]: metadata.selection } as View<any, any>,
        cacheOnly ? this.cacheOnlyResult(ownerRef) : ownerRef,
        resolvedOwner,
        plan,
        undefined,
        this.deferredTargets.get(deferred),
      );
      const resolved = {
        coverage: snapshot.coverage,
        data: (snapshot.data as AnyRecord)[metadata.field] as T,
      };
      if (cacheOnly) {
        this.markCacheOnly(resolved.data);
      }

      return {
        status: 'fulfilled',
        then: <TResult1 = DeferredSnapshot<T>, TResult2 = never>(
          onfulfilled?: (value: DeferredSnapshot<T>) => TResult1 | PromiseLike<TResult1>,
          onrejected?: (reason: unknown) => TResult2 | PromiseLike<TResult2>,
        ): PromiseLike<TResult1 | TResult2> =>
          Promise.resolve(resolved).then(onfulfilled, onrejected),
        value: resolved,
      } as const;
    };

    if (missing.size === 0 && !listMissing) {
      this.clearStalledRequestsForEntity(resolvedOwner);
      return resolveSnapshot();
    }
    if (this.isHydrationReader) {
      throw new Error(
        `fate: The server hydration snapshot is missing '${resolvedOwner}.${metadata.field}'.`,
      );
    }
    if (cacheOnly) {
      throw new Error('fate: Cache-only view is missing selected fields.');
    }

    const key = this.deferredPendingKey(
      resolvedOwner,
      fetchPaths,
      plan,
      this.deferredSelectionSignature(metadata.selection),
    );
    if (this.stalledRequests.has(key)) {
      return resolveSnapshot();
    }

    return this.renderReadErrors.read(deferred, deferred, renderScope, key, () => {
      const pendingOptimistic = this.getPendingOptimisticMutations(resolvedOwner);
      if (pendingOptimistic) {
        const pending = this.pendingDeferred.get(key);
        if (pending) {
          return pending as PromiseLike<DeferredSnapshot<T>>;
        }

        const promise = Promise.all(pendingOptimistic)
          .then(() => this.readDeferred(deferred))
          .finally(() => this.pendingDeferred.delete(key));

        this.pendingDeferred.set(key, promise);
        return promise as PromiseLike<DeferredSnapshot<T>>;
      }

      const pendingPromise = this.pendingDeferred.get(key) || null;
      if (pendingPromise) {
        return pendingPromise as PromiseLike<DeferredSnapshot<T>>;
      }

      const promise = this.trackPendingRequest(async () => {
        try {
          if (listMissing) {
            await this.fetchByIdAndNormalize(ownerType, [rawOwnerId], fetchPaths, plan);
          } else {
            await this.fetchMissingFields(ownerType, rawOwnerId, fetchPaths, plan);
          }
          const remainingMissing = this.missingForSelection(resolvedOwner, selectedPaths, plan);

          if (remainingMissing.size > 0 || hasMissingList()) {
            this.stalledRequests.add(key);
            return resolveSnapshot().value;
          }

          this.stalledRequests.delete(key);
          return (this.readDeferred(deferred) as FateThenable<DeferredSnapshot<T>>).value;
        } finally {
          this.pendingDeferred.delete(key);
        }
      });

      this.pendingDeferred.set(key, promise);
      return promise;
    });
  }

  assertLiveViewSupport() {
    if (!this.transport.subscribeById) {
      throw new Error(
        `fate: transport does not support live views. Please provide a 'subscribeById' implementation in your transport.`,
      );
    }
  }

  assertLiveConnectionSupport() {
    if (!this.transport.subscribeConnection) {
      throw new Error(
        `fate: transport does not support live list views. Please provide a 'subscribeConnection' implementation in your transport.`,
      );
    }
  }

  /** @internal A failed deferred projection can still have a live entity to subscribe to. */
  liveViewRef(
    view: View<any, any>,
    ref: ViewRef<string> | null | undefined,
    deferred?: Deferred<unknown>,
  ) {
    if (!ref && deferred) {
      const { field, owner, selection } = getDeferredMetadata(deferred);
      if (isBoundary(selection)) {
        const key = getFieldKey(field, getDeferredSelectionPlan(field, selection));
        const child = this.store.read(this.resolveEntityId(owner, deferred))?.[key];
        if (isNodeRef(child)) {
          const { id, type } = parseEntityId(getNodeRefId(child));
          ref = this.ref(type, id, selection.selection as View<any, any>);
        }
      }
    }
    return ref ? this.ref(ref.__typename, ref.id, resolveView(view, ref)) : null;
  }

  subscribeLiveView<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    view: V,
    ref: ViewRef<T['__typename']>,
    deferred?: Deferred<unknown>,
  ): () => void {
    view = resolveView(view, ref);
    this.assertPersistenceActive();

    const id = ref.id;
    const type = ref.__typename;
    if (id == null) {
      throw new Error(
        `fate: Invalid live view reference. Expected 'id' to be provided as part of the reference.`,
      );
    }

    if (type == null) {
      throw new Error(
        `fate: Invalid live view reference. Expected '__typename' to be provided as part of the reference.`,
      );
    }

    const viewNames = getViewNames(view);
    const refViews = ref[ViewsTag];

    if (!refViews || ![...viewNames].every((name) => refViews.has(name))) {
      const received = refViews ? [...refViews].join(', ') : JSON.stringify(ref);

      throw new Error(
        `fate: Invalid live view reference. Expected the provided ref to include the view(s) '${[...viewNames].join("', '")}', received '${received}'.`,
      );
    }

    const entityId = toEntityId(type, id);
    let plan = getSelectionPlan(view, ref, { includeNestedViews: true });
    const selection = deferred && getDeferredMetadata(deferred).selection;
    if (isBoundary(selection)) {
      plan = { ...plan, boundaries: new Map(plan.boundaries).set('*', boundaryMode(selection)) };
    }
    const remotePaths = new Set(this.remoteSelection(type, plan.paths, plan));
    if (
      this.clientState.localTypes.has(type) ||
      plan.paths.size === 0 ||
      (this.clientState.definitions.size &&
        this.clientState.expand(type, plan.paths, true).size === 0)
    ) {
      return () => {};
    }
    this.assertLiveViewSupport();
    this.assertBoundaries(plan);
    const key = `${entityId}|${this.liveSelectionKey(plan)}`;
    const existing = this.liveSubscriptions.get(key);
    if (existing) {
      existing.count += 1;
      existing.releaseScheduled = false;
      return () => {
        if (this.liveSubscriptions.get(key) === existing) {
          this.releaseLiveSubscription(key);
        }
      };
    }

    const args = resolvedArgsFromPlan(plan);
    const previousDeletion = this.store.deletionRevision(entityId, true);
    // A transport can deliver an event before subscribeById returns its disposer.
    const subscription = { count: 1, unsubscribe: emptyDispose };
    this.liveSubscriptions.set(key, subscription);
    const active = () =>
      this.liveSubscriptions.get(key) === subscription && !this.persistenceDisposal?.signal.aborted;
    const close = () => {
      if (this.liveSubscriptions.get(key) === subscription) {
        this.liveSubscriptions.delete(key);
        try {
          subscription.unsubscribe();
        } catch (error) {
          this.reportLiveError(error);
        }
      }
    };
    try {
      subscription.unsubscribe = this.dispatch.subscribeById!(
        type,
        id,
        remotePaths,
        this.clientState.remoteArgs(type, args, plan),
        {
          ...(plan.boundaries && { fieldErrors: true }),
          onClose: close,
          onData: (record, liveSelect, errors) => {
            if (!active() || !record || typeof record !== 'object') {
              return;
            }

            if (errors?.length) {
              try {
                record = this.recoverResponse(
                  partialError(new Error(errors[0].message), { data: record, errors }),
                  plan,
                  type,
                );
              } catch (error) {
                this.reportLiveError(error);
                return;
              }
            }
            const select = new Set(liveSelect ?? plan.paths);

            this.withResponseWrite('live', () =>
              this.write(type, record as AnyRecord, select, plan, 'none'),
            );
          },
          onDelete: (deletedId, revision) => {
            if (!active()) {
              return;
            }
            // Retire the entry before a notified reader can subscribe again.
            this.store.batch(() => {
              const target = toEntityId(type, deletedId ?? id);
              this.deleteRecords(new Set([target]), revision);
              // Other selections can receive the same deletion. A new subscription
              // must survive a replay of the deletion it started after.
              if (
                target === entityId &&
                (revision === undefined ||
                  (revision !== previousDeletion &&
                    this.store.deletionRevision(target, true) === revision))
              ) {
                close();
              }
            });
          },
          onError: (error) => {
            // A connector can report a failed unsubscribe after the entry is gone.
            if (this.persistenceDisposal?.signal.aborted) {
              return;
            }
            this.reportLiveError(error);
            if (error instanceof FateEntityError && isAccessRefusal(error)) {
              close();
            }
          },
          onRecover: (signal) =>
            this.trackPendingRequest(async () => {
              const generation = ++this.writeGeneration;
              const [result] = await this.fetchEntities(
                type,
                [id],
                plan.paths,
                generation,
                signal,
                plan,
              );
              if (!active() || signal.aborted) {
                return;
              }
              if (result?.record != null) {
                this.withResponseWrite(result.generation, () =>
                  this.write(type, result.record as AnyRecord, plan.paths, plan, 'none'),
                );
                return;
              }
              // A miss deletes the whole record, so any newer field wins.
              for (const version of this.fieldWriteVersions.get(entityId)?.values() ?? []) {
                if (version > generation) {
                  return;
                }
              }
              if (this.acceptWrite(`record:${entityId}`, generation)) {
                this.store.batch(() => {
                  this.deleteRecord(type, id);
                  close();
                });
              }
            }),
        },
      );
      if (!active()) {
        subscription.unsubscribe();
        return emptyDispose;
      }
    } catch (error) {
      close();
      this.reportLiveError(error);
      return emptyDispose;
    }

    return () => {
      if (this.liveSubscriptions.get(key) === subscription) {
        this.releaseLiveSubscription(key);
      }
    };
  }

  subscribeLiveListView<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
  ): () => void {
    this.assertPersistenceActive();
    if (
      this.clientState.localTypes.has(connection.type) ||
      (!connection.root &&
        this.clientState.isLocalField(parseEntityId(connection.owner).type, connection.field))
    ) {
      return () => {};
    }
    this.assertLiveConnectionSupport();

    const plan = getSelectionPlan(view, null);
    const connectionArgs = filterConnectionArgs(
      connection.root
        ? connection.args
        : { ...connection.args, id: parseEntityId(connection.owner).id },
    );
    this.assertBoundaries(plan);
    const key = this.liveConnectionSubscriptionKey(connection, plan, connectionArgs);
    const existing = this.liveSubscriptions.get(key);
    const connections = existing?.connections ?? new Set<LiveConnectionTarget>();
    const { direction } = getPaginationArgsInfo(connection.args);
    const target = {
      connection,
      pageLimit: getConnectionPageLimit(connection.args, direction),
      view,
    };
    connections.add(target);
    const dispose = () => {
      if (connections.delete(target)) {
        this.releaseLiveSubscription(key);
      }
    };
    if (existing) {
      existing.count += 1;
      existing.releaseScheduled = false;
      return dispose;
    }

    const getTargets = () => {
      if (connections.size <= 1) {
        return connections;
      }
      // Page sizes share a cache entry. Compare explicit sizes since the
      // server determines the size when no limit is provided.
      const widest = new Map<string, LiveConnectionTarget>();
      for (const target of connections) {
        const { key } = target.connection;
        const current = widest.get(key);
        if (
          !current ||
          (target.pageLimit !== null &&
            current.pageLimit !== null &&
            target.pageLimit > current.pageLimit)
        ) {
          widest.set(key, target);
        }
      }
      return widest.values();
    };

    const close = () => {
      // Old disposers must never release a subsequent subscription.
      connections.clear();
      const current = this.liveSubscriptions.get(key);
      if (current?.connections === connections) {
        this.liveSubscriptions.delete(key);
        current.unsubscribe();
      }
    };
    let unsubscribe: () => void;
    try {
      unsubscribe = this.dispatch.subscribeConnection!(
        connection.procedure,
        connection.type,
        connectionArgs,
        this.remoteSelection(connection.type, plan.paths, plan),
        this.clientState.remoteArgs(connection.type, resolvedArgsFromPlan(plan), plan),
        {
          onClose: close,
          onError: (error) => {
            if (!this.persistenceDisposal?.signal.aborted) {
              this.reportLiveError(error);
              if (error instanceof FateLiveListError && isAccessRefusal(error)) {
                close();
              }
            }
          },
          ...(plan.boundaries && { fieldErrors: true }),
          onEvent: (event) => {
            if (this.persistenceDisposal?.signal.aborted) {
              return;
            }
            if ('edge' in event && event.fieldErrors?.length) {
              const errors = event.fieldErrors;
              try {
                const node = this.recoverResponse(
                  partialError(new Error(errors[0].message), { data: event.edge.node, errors }),
                  plan,
                  connection.type,
                );
                event = { ...event, edge: { ...event.edge, node } };
              } catch (error) {
                this.reportLiveError(error);
                return;
              }
            }
            for (const { connection, view } of getTargets()) {
              this.applyLiveConnectionEvent(view, connection, plan, event);
            }
          },
          onRecover: async (signal) => {
            await Promise.all(
              Array.from(getTargets(), ({ connection, view }) =>
                this.refreshLiveConnection(view, connection, signal),
              ),
            );
          },
        },
      );
    } catch (error) {
      this.reportLiveError(error);
      return emptyDispose;
    }

    if (!connections.size || this.persistenceDisposal?.signal.aborted) {
      unsubscribe();
      return emptyDispose;
    }
    this.liveSubscriptions.set(key, { connections, count: 1, unsubscribe });
    return dispose;
  }

  private applyLiveConnectionEvent<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    plan: SelectionPlan,
    event: FateLiveConnectionEvent,
  ) {
    return this.store.update(() => {
      if (event.type === 'invalidate') {
        this.invalidateLiveConnection(view, connection);
        return;
      }

      if (event.type === 'deleteEdge') {
        this.deleteConnectionEdge(connection, toEntityId(event.nodeType, event.id));
        return;
      }

      const node = event.edge.node;
      if (!node || typeof node !== 'object') {
        return;
      }

      const nodeRecord = node as AnyRecord;
      const nodeType = event.nodeType;
      if (!nodeType) {
        this.reportLiveError(
          new Error(
            `fate: Live connection event for '${connection.procedure}' did not include a node type.`,
          ),
        );
        return;
      }

      const entityId = this.withResponseWrite('live', () =>
        this.write(nodeType, nodeRecord, plan.paths, plan, 'none'),
      );
      if (!this.canReferenceEntity(entityId, nodeRecord)) {
        return;
      }
      this.insertConnectionEdge(
        connection.key,
        entityId,
        event.edge.cursor,
        event.type,
        event.targetCursor,
        view,
        connection,
      );
    });
  }

  private invalidateLiveConnection<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
  ) {
    void this.refreshLiveConnection(view, connection).catch((error) => this.reportLiveError(error));
  }

  private async refreshLiveConnection<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    recoverySignal?: AbortSignal,
  ) {
    const args = { ...connection.args };
    const { direction } = getPaginationArgsInfo(args);
    const list = recoverySignal && this.store.getListState(connection.key);
    if (list) {
      const limit = direction === 'backward' ? 'last' : 'first';
      const size = Math.max(getListPageSize(list), getConnectionPageLimit(args, direction) ?? 0);
      if (size > 0) {
        args[limit] = size;
      }
    }
    const token = ++this.liveConnectionInvalidationToken;
    this.liveConnectionInvalidations.set(connection.key, token);
    try {
      await this.loadConnectionPage(view, connection, args, {
        direction: recoverySignal ? direction : undefined,
        invalidation: token,
        recoverySignal,
      });
    } finally {
      if (this.liveConnectionInvalidations.get(connection.key) === token) {
        this.liveConnectionInvalidations.delete(connection.key);
      }
    }
  }

  private deleteConnectionEdge(connection: ConnectionMetadata, entityId: EntityId) {
    const listState = this.store.getListState(connection.key);
    if (!listState) {
      this.syncNestedConnectionOwnerField(connection, entityId, undefined, 'delete');
      return;
    }

    const next = this.removeEntityFromListState(listState, entityId);
    if (!areListStatesEqual(listState, next)) {
      this.store.setList(connection.key, next);
    }
    this.syncNestedConnectionOwnerField(connection, entityId, next, 'delete');
  }

  private insertConnectionEdge(
    key: string,
    entityId: EntityId,
    cursor: string | undefined,
    type: Exclude<FateLiveConnectionEvent['type'], 'deleteEdge' | 'invalidate'>,
    targetCursor: string | undefined,
    view: View<any, any>,
    connection: ConnectionMetadata,
  ) {
    const listState = this.store.getListState(key) ?? { ids: [] };
    const isAppendEvent = type === 'appendEdge' || type === 'appendNode';
    const isPrependEvent = type === 'prependEdge' || type === 'prependNode';
    const appendMode = connection.live?.append ?? 'edge';
    const prependMode = connection.live?.prepend ?? 'edge';

    if (
      (isAppendEvent && listState.pendingAfterIds?.includes(entityId)) ||
      (isPrependEvent && listState.pendingBeforeIds?.includes(entityId))
    ) {
      this.syncNestedConnectionOwnerField(connection, entityId, listState, 'insert');
      return;
    }

    const visibleIndex = listState.ids.indexOf(entityId);
    const isVisibleAppendEvent = isAppendEvent && appendMode === 'visible';
    const isVisiblePrependEvent = isPrependEvent && prependMode === 'visible';
    if (visibleIndex >= 0 && (isVisibleAppendEvent || isVisiblePrependEvent)) {
      const acknowledge =
        !listState.acknowledgedInsertions?.includes(entityId) &&
        (listState.insertedBeforeIds?.includes(entityId) ||
          listState.insertedAfterIds?.includes(entityId));
      const nextListState =
        cursor === undefined && !acknowledge
          ? listState
          : {
              ...listState,
              acknowledgedInsertions: acknowledge
                ? [...(listState.acknowledgedInsertions ?? []), entityId]
                : listState.acknowledgedInsertions,
              cursors:
                cursor === undefined
                  ? listState.cursors
                  : listState.ids.map((_, index) =>
                      index === visibleIndex ? cursor : listState.cursors?.[index],
                    ),
            };

      if (nextListState !== listState) {
        this.store.setList(key, nextListState);
      }
      this.syncNestedConnectionOwnerField(connection, entityId, nextListState, 'insert');
      return;
    }

    const withoutExisting = this.removeEntityFromListState(listState, entityId);
    const keepLiveBeforeHidden =
      isPrependEvent &&
      prependMode !== 'visible' &&
      (Boolean(withoutExisting.pagination?.hasPrevious) ||
        isConnectionWindowFull(withoutExisting, connection, 'backward'));
    const keepLiveAfterHidden =
      isAppendEvent &&
      appendMode !== 'visible' &&
      (Boolean(withoutExisting.pagination?.hasNext) ||
        isConnectionWindowFull(withoutExisting, connection, 'forward'));
    const keepVisibleBeforePending =
      isPrependEvent &&
      prependMode === 'visible' &&
      (withoutExisting.pagination?.hasPrevious === true ||
        (withoutExisting.pagination?.hasPrevious === undefined &&
          isConnectionWindowFull(withoutExisting, connection, 'backward')));
    const keepVisibleAfterPending =
      isAppendEvent &&
      appendMode === 'visible' &&
      (withoutExisting.pagination?.hasNext === true ||
        (withoutExisting.pagination?.hasNext === undefined &&
          isConnectionWindowFull(withoutExisting, connection, 'forward')));

    if (keepLiveBeforeHidden) {
      const nextList = markConnectionPageAvailable(withoutExisting, 'backward');
      const nextListState = {
        ...nextList,
        liveBeforeIds: [entityId, ...(nextList.liveBeforeIds ?? [])],
      };
      this.store.setList(key, nextListState);
      this.syncNestedConnectionOwnerField(connection, entityId, nextListState, 'insert');
      return;
    }

    if (keepLiveAfterHidden) {
      const nextList = markConnectionPageAvailable(withoutExisting, 'forward');
      const nextListState = {
        ...nextList,
        liveAfterIds: [...(nextList.liveAfterIds ?? []), entityId],
      };
      this.store.setList(key, nextListState);
      this.syncNestedConnectionOwnerField(connection, entityId, nextListState, 'insert');
      return;
    }

    if (keepVisibleBeforePending) {
      const nextList = markConnectionPageAvailable(withoutExisting, 'backward');
      const nextListState = {
        ...nextList,
        pendingBeforeIds: [entityId, ...(nextList.pendingBeforeIds ?? [])],
      };
      this.store.setList(key, nextListState);
      this.syncNestedConnectionOwnerField(connection, entityId, nextListState, 'insert');
      return;
    }

    if (keepVisibleAfterPending) {
      const nextList = markConnectionPageAvailable(withoutExisting, 'forward');
      const nextListState = {
        ...nextList,
        pendingAfterIds: [...(nextList.pendingAfterIds ?? []), entityId],
      };
      this.store.setList(key, nextListState);
      this.syncNestedConnectionOwnerField(connection, entityId, nextListState, 'insert');
      return;
    }

    const index = this.getConnectionInsertIndex(withoutExisting, type, targetCursor);
    if (index == null) {
      this.invalidateLiveConnection(view, connection);
      return;
    }
    const ids = [...withoutExisting.ids];
    ids.splice(index, 0, entityId);

    const shouldStoreCursors = Boolean(withoutExisting.cursors) || cursor !== undefined;
    const cursors = shouldStoreCursors ? [...(withoutExisting.cursors ?? [])] : undefined;
    if (cursors) {
      while (cursors.length < withoutExisting.ids.length) {
        cursors.push(undefined);
      }
      cursors.splice(index, 0, cursor);
    }

    const nextListState = {
      ...withoutExisting,
      acknowledgedInsertions:
        isVisibleAppendEvent ||
        isVisiblePrependEvent ||
        type === 'insertEdgeAfter' ||
        type === 'insertEdgeBefore'
          ? [...(withoutExisting.acknowledgedInsertions ?? []), entityId]
          : withoutExisting.acknowledgedInsertions,
      cursors,
      ids,
      insertedAfterIds:
        isVisibleAppendEvent || type === 'insertEdgeAfter' || type === 'insertEdgeBefore'
          ? [...(withoutExisting.insertedAfterIds ?? []), entityId]
          : withoutExisting.insertedAfterIds,
      insertedBeforeIds: isVisiblePrependEvent
        ? [entityId, ...(withoutExisting.insertedBeforeIds ?? [])]
        : withoutExisting.insertedBeforeIds,
      liveAfterIds: removeListId(withoutExisting.liveAfterIds, entityId),
      liveBeforeIds: removeListId(withoutExisting.liveBeforeIds, entityId),
    };
    this.store.setList(key, nextListState);
    this.syncNestedConnectionOwnerField(connection, entityId, nextListState, 'insert');
  }

  private syncNestedConnectionOwnerField(
    connection: ConnectionMetadata,
    entityId: EntityId,
    listState: List | undefined,
    action: 'delete' | 'insert',
  ) {
    if (connection.root) {
      return;
    }

    const owner = this.store.read(connection.owner);
    const current = Array.isArray(owner?.[argumentFieldKey(connection.field, connection.hash)])
      ? (owner?.[argumentFieldKey(connection.field, connection.hash)] as Array<unknown>)
      : [];
    const currentIds = current
      .map((item) => (isNodeRef(item) ? getNodeRefId(item) : null))
      .filter((id): id is EntityId => id != null);
    const nextIds = currentIds.filter((id) => id !== entityId);

    if (action === 'insert' && listState) {
      const visibleIds = getListEntries(listState).map(({ id }) => id);
      const visibleIndex = visibleIds.indexOf(entityId);

      if (visibleIndex >= 0) {
        const nextIndexById = new Map(nextIds.map((id, index) => [id, index]));
        let insertIndex: number | null = null;
        for (let index = visibleIndex - 1; index >= 0; index -= 1) {
          const currentIndex = nextIndexById.get(visibleIds[index]);
          if (currentIndex != null) {
            insertIndex = currentIndex + 1;
            break;
          }
        }

        if (insertIndex == null) {
          for (let index = visibleIndex + 1; index < visibleIds.length; index += 1) {
            const currentIndex = nextIndexById.get(visibleIds[index]);
            if (currentIndex != null) {
              insertIndex = currentIndex;
              break;
            }
          }
        }

        nextIds.splice(insertIndex ?? (visibleIndex === 0 ? 0 : nextIds.length), 0, entityId);
      }
    }

    if (
      currentIds.length === nextIds.length &&
      currentIds.every((id, index) => id === nextIds[index])
    ) {
      return;
    }

    this.viewDataCache.invalidate(connection.owner);
    this.store.merge(
      connection.owner,
      {
        [argumentFieldKey(connection.field, connection.hash)]: createNodeRefsForIds(
          nextIds,
          current,
        ),
      },
      [argumentFieldKey(connection.field, connection.hash)],
    );
  }

  private getConnectionInsertIndex(
    listState: List,
    type: Exclude<FateLiveConnectionEvent['type'], 'deleteEdge' | 'invalidate'>,
    targetCursor: string | undefined,
  ): number | null {
    if (type === 'prependEdge' || type === 'prependNode') {
      return 0;
    }

    if (type === 'appendEdge' || type === 'appendNode') {
      return listState.ids.length;
    }

    if (targetCursor && listState.cursors) {
      const index = listState.cursors.indexOf(targetCursor);
      if (index >= 0) {
        return type === 'insertEdgeBefore' ? index : index + 1;
      }
    }

    return null;
  }

  private removeEntityFromListState(listState: List, entityId: EntityId): List {
    const ids: Array<EntityId> = [];
    const cursors = listState.cursors ? ([] as Array<string | undefined>) : undefined;

    listState.ids.forEach((id, index) => {
      if (id === entityId) {
        return;
      }
      ids.push(id);
      if (cursors) {
        cursors.push(listState.cursors?.[index]);
      }
    });

    return {
      ...listState,
      acknowledgedInsertions: removeListId(listState.acknowledgedInsertions, entityId),
      cursors,
      ids,
      insertedAfterIds: removeListId(listState.insertedAfterIds, entityId),
      insertedBeforeIds: removeListId(listState.insertedBeforeIds, entityId),
      liveAfterIds: removeListId(listState.liveAfterIds, entityId),
      liveBeforeIds: removeListId(listState.liveBeforeIds, entityId),
      pendingAfterIds: removeListId(listState.pendingAfterIds, entityId),
      pendingBeforeIds: removeListId(listState.pendingBeforeIds, entityId),
    };
  }

  private mergeListState(
    previous: List | undefined,
    incomingIds: ReadonlyArray<EntityId>,
    incomingCursors: ReadonlyArray<string | undefined>,
    incomingPagination: Pagination | undefined,
    options: {
      after?: string;
      before?: string;
      direction: 'forward' | 'backward';
      hasCursorArg: boolean;
      pageLimit?: number | null;
      refreshStale?: boolean;
      replace?: boolean;
      resetInsertions?: boolean;
    },
  ): List {
    const isBackward = options.direction === 'backward';
    const refreshStale = previous?.stale && options.refreshStale && !options.hasCursorArg;
    if (refreshStale) {
      previous = undefined;
    }
    const preserveTail = Boolean(
      options.replace &&
      !options.hasCursorArg &&
      !options.resetInsertions &&
      previous &&
      options.pageLimit != null &&
      previous.ids.length > Math.min(options.pageLimit, incomingIds.length) &&
      (isBackward
        ? incomingPagination?.hasPrevious === true
        : incomingPagination?.hasNext === true),
    );
    const previousWindow =
      options.replace && !options.hasCursorArg && !preserveTail ? undefined : previous;
    const existingIds = previousWindow?.ids ?? [];
    const cursor = isBackward ? options.before : options.after;
    const cursorIndex =
      cursor === undefined ? -1 : (previousWindow?.cursors?.indexOf(cursor) ?? -1);
    const cursorAnchor =
      cursorIndex >= 0
        ? cursorIndex
        : cursor !== undefined &&
            cursor === (isBackward ? previousWindow?.beforeCursor : previousWindow?.afterCursor)
          ? isBackward
            ? existingIds.length
            : -1
          : undefined;
    const terminalPage =
      (isBackward ? incomingPagination?.hasPrevious : incomingPagination?.hasNext) === false;
    let preserveCursorContinuation = false;

    const mergeIds = () => {
      if (!previousWindow) {
        return [...incomingIds];
      }

      if (!options.hasCursorArg) {
        const incomingSet = new Set(incomingIds);
        const boundary = isBackward ? incomingIds[0] : incomingIds.at(-1);
        const boundaryIndex = boundary === undefined ? -1 : existingIds.indexOf(boundary);
        const retained =
          preserveTail && boundaryIndex >= 0
            ? isBackward
              ? existingIds.slice(0, boundaryIndex)
              : existingIds.slice(boundaryIndex + 1)
            : existingIds;
        const remaining = retained.filter((id) => !incomingSet.has(id));
        return isBackward ? [...remaining, ...incomingIds] : [...incomingIds, ...remaining];
      }

      if (cursorAnchor !== undefined) {
        const incomingSet = new Set(incomingIds);
        const boundary = isBackward ? incomingIds[0] : incomingIds.at(-1);
        const boundaryIndex = boundary === undefined ? -1 : existingIds.indexOf(boundary);
        const continuation = terminalPage
          ? []
          : isBackward
            ? existingIds.slice(
                0,
                boundaryIndex >= 0 && boundaryIndex < cursorAnchor ? boundaryIndex : cursorAnchor,
              )
            : existingIds.slice(
                boundaryIndex > cursorAnchor ? boundaryIndex + 1 : cursorAnchor + 1,
              );
        const remaining = continuation.filter((id) => !incomingSet.has(id));
        preserveCursorContinuation = remaining.length > 0;
        const untouched = (
          isBackward ? existingIds.slice(cursorAnchor) : existingIds.slice(0, cursorAnchor + 1)
        ).filter((id) => !incomingSet.has(id));
        return isBackward
          ? [...remaining, ...incomingIds, ...untouched]
          : [...untouched, ...incomingIds, ...remaining];
      }

      const existingSet = new Set(existingIds);
      const newIds = incomingIds.filter((id) => !existingSet.has(id));
      return isBackward ? [...newIds, ...existingIds] : [...existingIds, ...newIds];
    };

    let acknowledgedInsertions = options.resetInsertions
      ? undefined
      : previous?.acknowledgedInsertions;
    let insertedBeforeIds = options.resetInsertions ? undefined : previous?.insertedBeforeIds;
    let insertedAfterIds = options.resetInsertions ? undefined : previous?.insertedAfterIds;
    const mergedIds = mergeIds();
    let ids = mergedIds;
    if (
      !options.resetInsertions &&
      (insertedBeforeIds?.length ||
        insertedAfterIds?.length ||
        previous?.pendingBeforeIds?.length ||
        previous?.pendingAfterIds?.length)
    ) {
      const incomingSet = new Set(incomingIds);
      const confirmInsertions = (
        existing: ReadonlyArray<EntityId> | undefined,
        pending: ReadonlyArray<EntityId> | undefined,
      ) => {
        const confirmed = pending?.filter((id) => incomingSet.has(id));
        return confirmed?.length ? [...new Set([...(existing ?? []), ...confirmed])] : existing;
      };
      insertedBeforeIds = confirmInsertions(insertedBeforeIds, previous?.pendingBeforeIds);
      insertedAfterIds = confirmInsertions(insertedAfterIds, previous?.pendingAfterIds);
      const acknowledged = new Set(acknowledgedInsertions);
      const boundary = isBackward ? incomingIds[0] : incomingIds.at(-1);
      const boundaryIndex = boundary === undefined ? -1 : (previous?.ids.indexOf(boundary) ?? -1);
      const complete =
        incomingPagination?.hasNext === false && incomingPagination.hasPrevious === false;
      const retainInsertion = (id: EntityId) => {
        if (incomingSet.has(id)) {
          acknowledged.add(id);
          return true;
        }
        if (!acknowledged.has(id)) {
          return true;
        }
        const index = previous?.ids.indexOf(id) ?? -1;
        if (options.hasCursorArg) {
          return (
            cursorAnchor === undefined ||
            index < 0 ||
            (isBackward ? index >= cursorAnchor : index <= cursorAnchor) ||
            (!terminalPage &&
              (boundaryIndex < 0 || (isBackward ? index < boundaryIndex : index > boundaryIndex)))
          );
        }
        return (
          !complete &&
          (boundaryIndex < 0 ||
            index < 0 ||
            (isBackward ? index < boundaryIndex : index > boundaryIndex))
        );
      };
      insertedBeforeIds = insertedBeforeIds?.filter(retainInsertion);
      insertedAfterIds = insertedAfterIds?.filter(retainInsertion);
      const retained = new Set([...(insertedBeforeIds ?? []), ...(insertedAfterIds ?? [])]);
      const confirmed = [...acknowledged].filter((id) => retained.has(id));
      acknowledgedInsertions = confirmed.length ? confirmed : undefined;
      const mergedSet = new Set(mergedIds);
      const pendingIds = new Set([
        ...(previous?.pendingBeforeIds ?? []),
        ...(previous?.pendingAfterIds ?? []),
      ]);
      const missingInsertions = (values: ReadonlyArray<EntityId> | undefined) =>
        values?.filter((id) => !mergedSet.has(id) && !pendingIds.has(id)) ?? [];
      ids = [
        ...missingInsertions(insertedBeforeIds),
        ...mergedIds,
        ...missingInsertions(insertedAfterIds),
      ];
    }
    const hasIncomingCursor = incomingCursors.some((cursor) => cursor !== undefined);

    const shouldStoreCursors =
      hasIncomingCursor ||
      incomingPagination?.nextCursor !== undefined ||
      incomingPagination?.previousCursor !== undefined ||
      Boolean(previousWindow?.cursors) ||
      options.hasCursorArg;
    let cursors: Array<string | undefined> | undefined;
    if (shouldStoreCursors) {
      const cursorMap = new Map<EntityId, string | undefined>();
      if (previousWindow?.cursors) {
        previousWindow.cursors.forEach((cursor, index) => {
          cursorMap.set(existingIds[index], cursor);
        });
      }
      incomingIds.forEach((id, index) => {
        const cursor =
          incomingCursors[index] ??
          (index === incomingIds.length - 1 ? incomingPagination?.nextCursor : undefined) ??
          (index === 0 ? incomingPagination?.previousCursor : undefined);
        if (cursor !== undefined) {
          cursorMap.set(id, cursor);
        }
      });
      cursors = ids.map((id) => cursorMap.get(id));
    }

    const previousPagination = previousWindow?.pagination;
    const newPagination = incomingPagination;
    // Cursor pages extend one edge of the accumulated list. Keep the other
    // edge's flag and cursor instead of replacing them with the new page's.
    const keepLeading =
      existingIds.length > 0 &&
      (options.hasCursorArg
        ? !isBackward || preserveCursorContinuation
        : preserveTail && isBackward);
    const keepTrailing =
      existingIds.length > 0 &&
      (options.hasCursorArg
        ? isBackward || preserveCursorContinuation
        : preserveTail && !isBackward);
    const leadingPagination = keepLeading ? (previousPagination ?? newPagination) : newPagination;
    const trailingPagination = keepTrailing ? (previousPagination ?? newPagination) : newPagination;

    const pagination =
      previousPagination || newPagination
        ? {
            hasNext: !!(trailingPagination?.hasNext ?? previousPagination?.hasNext),
            hasPrevious: !!(leadingPagination?.hasPrevious ?? previousPagination?.hasPrevious),
            nextCursor: trailingPagination?.nextCursor ?? previousPagination?.nextCursor,
            previousCursor: leadingPagination?.previousCursor ?? previousPagination?.previousCursor,
          }
        : undefined;

    return {
      acknowledgedInsertions,
      afterCursor: keepLeading ? previousWindow?.afterCursor : options.after,
      backwardPageLimit:
        !options.hasCursorArg && isBackward && options.pageLimit != null
          ? Math.max(previousWindow?.backwardPageLimit ?? 0, options.pageLimit)
          : previousWindow?.backwardPageLimit,
      beforeCursor: keepTrailing ? previousWindow?.beforeCursor : options.before,
      cursors,
      forwardPageLimit:
        !options.hasCursorArg && !isBackward && options.pageLimit != null
          ? Math.max(previousWindow?.forwardPageLimit ?? 0, options.pageLimit)
          : previousWindow?.forwardPageLimit,
      ids,
      insertedAfterIds,
      insertedBeforeIds,
      liveAfterIds: dropCanonicalListIds(previous?.liveAfterIds, ids),
      liveBeforeIds: dropCanonicalListIds(previous?.liveBeforeIds, ids),
      pagination,
      pendingAfterIds: dropCanonicalListIds(previous?.pendingAfterIds, ids),
      pendingBeforeIds: dropCanonicalListIds(previous?.pendingBeforeIds, ids),
      stale: previous?.stale,
      windows: previous?.windows,
    };
  }

  registerPendingOptimisticMutation(entityId: EntityId, promise: Promise<unknown>) {
    let entries = this.pendingOptimisticMutations.get(entityId);
    if (!entries) {
      entries = new Set();
      this.pendingOptimisticMutations.set(entityId, entries);
    }

    const trackedPromise = promise.catch(() => undefined);
    entries.add(trackedPromise);

    void trackedPromise.then(() => {
      const current = this.pendingOptimisticMutations.get(entityId);
      if (!current) {
        return;
      }

      current.delete(trackedPromise);
      if (current.size === 0) {
        this.pendingOptimisticMutations.delete(entityId);
      }

      this.runPendingGarbageCollection();
    });
  }

  resolveOptimisticEntity(optimisticEntityId: EntityId, resolvedEntityId: EntityId) {
    if (
      optimisticEntityId === resolvedEntityId ||
      this.store.deletionRevision(resolvedEntityId) !== undefined
    ) {
      return;
    }
    const resolution = this.entityResolution(optimisticEntityId);
    const target = this.entityResolution(resolvedEntityId);
    // Reusing an earlier ID must not introduce a redirect cycle.
    let previous = target;
    while (previous.next && previous.next !== resolution) {
      previous = previous.next;
    }
    if (this.store.isPreviewing) {
      const resolutionNext = resolution.next;
      const previousNext = previous.next;
      this.undoPreviewResolution = () => {
        resolution.next = resolutionNext;
        previous.next = previousNext;
      };
    }
    if (previous.next === resolution) {
      previous.next = undefined;
    }
    resolution.next = target;
    if (!this.store.isPreviewing) {
      for (const reference of this.stableRefs.get(optimisticEntityId)?.values() ?? []) {
        const ref = reference.deref();
        if (ref) {
          this.optimisticRefResolutions.set(ref, resolution);
        }
      }
    }
    this.store.replaceListEntityId(optimisticEntityId, resolvedEntityId);
  }

  private entityResolution(id: EntityId): EntityResolution {
    let resolution = this.optimisticEntityResolutions.get(id)?.deref();
    if (!resolution) {
      resolution = { id };
      this.optimisticEntityResolutions.set(id, new WeakRef(resolution));
    }
    return resolution;
  }

  private resolveEntityId(entityId: EntityId, reference?: object): EntityId {
    if (this.optimisticEntityResolutions.size === 0) {
      return entityId;
    }
    const owner = reference && (this.optimisticRefOwners.get(reference) ?? reference);
    let resolution =
      (owner && this.optimisticRefResolutions.get(owner)) ??
      this.optimisticEntityResolutions.get(entityId)?.deref();
    while (resolution?.next) {
      resolution = resolution.next;
    }
    return resolution?.id ?? entityId;
  }

  private getPendingOptimisticMutations(
    entityId: EntityId,
  ): ReadonlyArray<Promise<unknown>> | null {
    const pending = this.pendingOptimisticMutations.get(entityId);
    return pending && pending.size > 0 ? [...pending] : null;
  }

  async loadConnection<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    args: Record<string, unknown>,
    options: { direction?: 'forward' | 'backward' } = {},
  ) {
    const key = connection.windowKey ?? getListWindowKey(connection.args);
    const initial = this.store.getListState(connection.key);
    const previous = getListWindow(initial, connection.args, key);
    const initialWindow = initial?.windows?.[key];
    const response = await this.loadConnectionPage(view, connection, args, options);
    const current = this.store.getListState(connection.key);
    if (
      !current ||
      !response.page ||
      (connection.args?.first === undefined && connection.args?.last === undefined)
    ) {
      return current;
    }
    const window = extendListWindow(
      initial?.stale && !current.stale
        ? undefined
        : current.windows?.[key] === initialWindow
          ? previous
          : getListWindow(current, connection.args, key),
      response.page,
      connection.args,
      current.windows?.[key],
      options.direction ?? 'forward',
    );
    this.withPaginationWrite(
      connection.key,
      this.writeVersions.get(`list:${connection.key}`) ?? this.writeGeneration,
      () => this.store.setListWindow(connection, current, key, window),
    );
    return this.store.getListState(connection.key);
  }

  /** @internal */
  async loadConnectionPage<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    args: Record<string, unknown>,
    options: {
      direction?: 'forward' | 'backward';
      invalidation?: number;
      recoverySignal?: AbortSignal;
    } = {},
  ) {
    const requestArgs = omitUndefinedValues({ ...connection.args, ...args });
    const selection = resolveSelectionPlan(view, requestArgs);
    this.assertBoundaries(selection.plan);
    const key = hashArgs({
      ...(selection.plan.boundaries && { boundaries: [...selection.plan.boundaries] }),
      ...(connection.boundary && { boundary: connection.boundary }),
      args: selection.argsPayload,
      connection: connection.key,
      direction: options.direction ?? 'forward',
      field: connection.field,
      invalidation: options.invalidation,
      owner: connection.owner,
      refresh: this.writeVersions.get(`refresh:list:${connection.key}`),
      root: connection.root ?? false,
      select: [...selection.plan.paths].sort(),
      selectionArgs: resolvedArgsFromPlan(selection.plan),
      type: connection.type,
    });
    const pending = this.connectionRequests.get(key);
    if (pending) {
      return await pending;
    }
    const request = this.trackPendingRequest(() =>
      this.loadConnectionInternal(connection, requestArgs, selection, options),
    );
    this.connectionRequests.set(key, request);
    try {
      return await request;
    } finally {
      this.connectionRequests.delete(key);
    }
  }

  private async loadConnectionInternal(
    connection: ConnectionMetadata,
    requestArgs: Record<string, unknown>,
    { argsPayload, plan }: ReturnType<typeof resolveSelectionPlan>,
    options: {
      direction?: 'forward' | 'backward';
      invalidation?: number;
      recoverySignal?: AbortSignal;
    } = {},
  ) {
    let receivedPage: List | undefined;
    let generation = ++this.writeGeneration;
    const direction = options.direction ?? 'forward';
    const { invalidation, recoverySignal } = options;
    throwIfAborted(recoverySignal);
    const replacing = invalidation !== undefined;
    const withRecoveredWindows = (next: List): List => {
      const windows = recoverySignal && this.store.getListState(connection.key)?.windows;
      if (!windows) {
        return next;
      }
      // Cursors in a loaded window describe the old ordering. Project the
      // refreshed data at each reader's existing depth.
      return {
        ...next,
        windows: Object.fromEntries(
          Object.entries(windows).map(([key, { size }]) => [key, { size }]),
        ),
      };
    };
    const isPage = !replacing && getPaginationMergeInfo(requestArgs).hasCursorArg;
    const listVersionKey = `list:${connection.key}`;
    const refreshVersionKey = `refresh:${listVersionKey}`;
    const refreshVersion = this.writeVersions.get(refreshVersionKey);
    const acceptsList = () =>
      (!replacing || this.liveConnectionInvalidations.get(connection.key) === invalidation) &&
      (isPage
        ? this.writeVersions.get(refreshVersionKey) === refreshVersion &&
          (this.writeVersions.get(refreshVersionKey) ?? 0) <= generation
        : (this.writeVersions.get(listVersionKey) ?? 0) <= generation);
    const applyResponse = <T>(apply: () => T) =>
      this.withResponseWrite(generation, () =>
        isPage ? this.withPaginationWrite(connection.key, generation, apply) : apply(),
      );
    if (connection.root) {
      if (!this.transport.fetchList) {
        throw new Error(
          `fate: transport does not support list fetching. Please add support for 'fetchList' in your transport.`,
        );
      }

      const { context, selection } = this.prepareRead(connection.type, plan, recoverySignal);
      let connectionResult;
      try {
        connectionResult = await this.dispatch.fetchList!(
          connection.field,
          selection,
          argsPayload,
          ...(context ? [context] : []),
        );
      } catch (error) {
        connectionResult = this.recoverResponse<
          Awaited<ReturnType<NonNullable<typeof this.transport.fetchList>>>
        >(error, plan, connection.type);
      }
      throwIfAborted(recoverySignal);
      this.assertPersistenceActive();

      if (connectionResult === null) {
        if (replacing && acceptsList()) {
          this.rootValues.set(listVersionKey, null);
          this.restoredRoots.delete(`value:${listVersionKey}`);
          applyResponse(() => this.store.restoreList(connection.key));
        }
        return { list: this.store.getListState(connection.key), page: receivedPage };
      }
      const { items, pagination } = connectionResult;
      const input = normalizationInput(connectionResult);

      if (!items) {
        return { list: this.store.getListState(connection.key), page: receivedPage };
      }

      applyResponse(() =>
        this.store.update(() => {
          const incomingIds: Array<EntityId> = [];
          const incomingCursors: Array<string | undefined> = [];

          for (const entry of items) {
            const id = this.writeEntity(
              connection.type,
              entry.node as AnyRecord,
              plan.paths,
              plan,
              null,
              'none',
              undefined,
              input,
            );
            if (!this.store.read(id) || !this.canReferenceEntity(id, entry.node as AnyRecord)) {
              continue;
            }
            incomingIds.push(id);
            incomingCursors.push(entry.cursor);
          }

          // A refresh replaces the page window; independent page loads can still merge.
          if (!acceptsList()) {
            return;
          }
          this.rootValues.delete(listVersionKey);
          receivedPage = { cursors: incomingCursors, ids: incomingIds, pagination };
          const previous = replacing ? undefined : this.store.getListState(connection.key);

          const nextListState = this.mergeListState(
            previous,
            incomingIds,
            incomingCursors,
            pagination,
            { ...getPaginationMergeInfo(requestArgs), refreshStale: true, replace: true },
          );

          if (!filterConnectionArgs(connection.args)) {
            this.registerRootList(connection.type, connection.key);
          }
          this.store.setList(connection.key, withRecoveredWindows(nextListState));
        }),
      );
      return { list: this.store.getListState(connection.key), page: receivedPage };
    }

    const owner = parseEntityId(connection.owner);
    const nodeSelection = this.clientState.expand(connection.type, plan.paths, false, plan);
    const scopedArgsPayload = scopeArgsPayload(argsPayload, connection.field, plan);
    const parentSelection = new Set<string>();
    for (const path of nodeSelection) {
      parentSelection.add(`${connection.field}.${path}`);
    }

    const boundaries =
      plan.boundaries || connection.boundary ? new Map<string, BoundaryMode>() : undefined;
    if (boundaries) {
      if (connection.boundary) {
        boundaries.set(connection.field, connection.boundary);
      }
      for (const [path, mode] of plan.boundaries ?? []) {
        boundaries.set(connection.field + '.' + path, mode);
      }
    }
    const [response] = await this.fetchEntities(
      owner.type,
      [owner.id],
      parentSelection,
      generation,
      recoverySignal,
      boundaries ? { ...plan, args: new Map(), boundaries, paths: parentSelection } : undefined,
      scopedArgsPayload,
    );
    throwIfAborted(recoverySignal);
    this.assertPersistenceActive();

    generation = response?.generation ?? generation;
    const parentRecord = response?.record;
    if (!parentRecord || typeof parentRecord !== 'object') {
      return { list: this.store.getListState(connection.key), page: receivedPage };
    }

    const parentInput = normalizationInput(parentRecord);
    const listValue = parentInput
      ? parentInput.get(parentRecord as AnyRecord, connection.field)
      : (parentRecord as AnyRecord)[connection.field];
    if (isFieldFailure(listValue)) {
      const key = argumentFieldKey(connection.field, connection.hash);
      if (
        acceptsList() &&
        (this.writeVersions.get(`record:${connection.owner}`) ?? 0) <= generation &&
        this.acceptFieldWrite(connection.owner, key, generation)
      ) {
        applyResponse(() => this.store.merge(connection.owner, { [key]: listValue }, [key]));
      }
      return { list: this.store.getListState(connection.key), page: receivedPage };
    }
    const listInput = parentInput?.child(parentRecord as AnyRecord, connection.field);
    const list = (listInput ? listInput.connection(listValue) : listValue) as {
      items: Array<{ cursor: string | undefined; node: unknown }>;
      pagination: Pagination;
    };
    const connectionPayload = Array.isArray(list)
      ? {
          items: list.map((node) => ({ cursor: undefined, node })),
          pagination: undefined,
        }
      : list;

    if (!connectionPayload) {
      return { list: this.store.getListState(connection.key), page: receivedPage };
    }

    applyResponse(() =>
      this.store.update(() => {
        const incomingIds: Array<EntityId> = [];
        const incomingCursors: Array<string | undefined> = [];

        const nodeType = this.getListNodeType(owner.type, connection.field);

        for (const entry of connectionPayload.items) {
          const { node } = entry;
          const id = this.writeEntity(
            nodeType,
            node,
            nodeSelection,
            plan,
            null,
            'none',
            undefined,
            listInput,
          );
          if (!this.store.read(id) || !this.canReferenceEntity(id, node)) {
            continue;
          }
          incomingIds.push(id);
          incomingCursors.push(entry.cursor);
        }

        if (
          !acceptsList() ||
          (this.writeVersions.get(`record:${connection.owner}`) ?? 0) > generation
        ) {
          return;
        }
        receivedPage = {
          cursors: incomingCursors,
          ids: incomingIds,
          pagination: connectionPayload.pagination,
        };
        const previous = replacing ? undefined : this.store.getListState(connection.key);
        const nextListState = this.mergeListState(
          previous,
          incomingIds,
          incomingCursors,
          connectionPayload.pagination,
          { ...getPaginationMergeInfo(argsPayload), direction, hasCursorArg: true, replace: true },
        );

        this.store.setList(connection.key, withRecoveredWindows(nextListState));

        const current = this.store.read(connection.owner);
        const nextField = createNodeRefsForIds(
          nextListState.pendingBeforeIds?.length || nextListState.pendingAfterIds?.length
            ? getListEntries(nextListState).map(({ id }) => id)
            : nextListState.ids,
          current?.[argumentFieldKey(connection.field, connection.hash)],
        );

        this.viewDataCache.invalidate(connection.owner);
        this.store.merge(
          connection.owner,
          { [argumentFieldKey(connection.field, connection.hash)]: nextField },
          [argumentFieldKey(connection.field, connection.hash)],
        );
      }),
    );
    return { list: this.store.getListState(connection.key), page: receivedPage };
  }

  private resolveClientQuery(item: QueryRequestDescriptor) {
    const root = this.clientState.roots.get(item.procedure);
    if (!root || 'id' in root) {
      return undefined;
    }
    const revision = this.requestRevision;
    const cached = this.clientQueryResults.get(item);
    if (!this.store.isRebasing && cached?.revision === revision) {
      return cached;
    }
    const dependencies = new Set<string>();
    const read = <V extends View<any, any>>(
      view: V,
      type: ViewEntityName<NoInfer<V>>,
      id: string | number,
    ) => {
      if (!this.isClientOwnedType(type)) {
        throw new Error(`fate: Client queries must read client-owned records. Received '${type}'.`);
      }
      const entityId = toEntityId(type, id);
      dependencies.add(`entity:${entityId}`);
      if (!this.store.read(entityId)) {
        return null;
      }
      const plan = getSelectionPlan(view, null);
      if (this.missingForSelection(entityId, plan.paths, plan, dependencies).size) {
        throw new Error(`fate: Client query '${item.procedure}' read unavailable fields.`);
      }
      const snapshot = this.readViewSelection(view, this.ref(type, id, view), entityId, plan);
      return snapshot.data;
    };
    const result: NonNullable<ReturnType<typeof this.clientQueryResults.get>> = {
      dependencies,
      id: null,
      revision,
    };
    try {
      const args = root.args ? root.args.parse(item.argsPayload ?? {}) : (item.argsPayload ?? {});
      const id = root.resolve({ args, read });
      if (id !== null) {
        if (typeof id !== 'string' && typeof id !== 'number') {
          throw new Error(`fate: Client query '${item.procedure}' must return an ID or null.`);
        }
        const entityId = toEntityId(root.type, id);
        dependencies.add(`entity:${entityId}`);
        result.id = this.store.read(entityId) ? entityId : null;
      }
    } catch (error) {
      result.error = { value: error };
    }
    if (!this.store.isRebasing) {
      this.clientQueryResults.set(item, result);
    }
    return result;
  }

  private requestDependencies(request: RequestDescriptor, includeChildren = false): Set<string> {
    const dependencies = new Set<string>();
    for (const item of request.items) {
      if (item.kind === 'node' || item.kind === 'nodes') {
        for (const id of item.ids) {
          const entityId = toEntityId(item.type, id);
          dependencies.add(`entity:${entityId}`);
          if (includeChildren) {
            this.missingForSelection(entityId, item.plan.paths, item.plan, dependencies);
          }
        }
      } else if (item.kind === 'query') {
        dependencies.add(`root:${item.queryKey}`);
        const key = item.queryKey;
        if (key !== item.queryKey) {
          dependencies.add(`root:${key}`);
        }
        const local = this.resolveClientQuery(item);
        for (const dependency of local?.dependencies ?? []) {
          dependencies.add(dependency);
        }
        const entityId = local ? local.id : this.rootRequests.get(key);
        if (entityId) {
          dependencies.add(`entity:${entityId}`);
          if (includeChildren) {
            this.missingForSelection(entityId, item.plan.paths, item.plan, dependencies);
          }
        }
      } else if (item.kind === 'value') {
        dependencies.add(`root:${item.queryKey}`);
      } else if (item.kind === 'list') {
        dependencies.add(`list:${item.listKey}`);
        if (includeChildren) {
          for (const { id } of getListEntries(this.store.getListState(item.listKey))) {
            this.missingForSelection(id, item.plan.paths, item.plan, dependencies);
          }
        }
      }
    }
    return dependencies;
  }

  private updateRequestListenerDependencies(group: RequestListenerGroup) {
    if (!group.dirty) {
      return;
    }
    const next = this.requestDependencies(group.descriptor, true);
    for (const dependency of group.dependencies) {
      if (!next.has(dependency)) {
        const groups = this.requestListenersByDependency.get(dependency);
        groups?.delete(group);
        if (!groups?.size) {
          this.requestListenersByDependency.delete(dependency);
        }
      }
    }
    for (const dependency of next) {
      if (!group.dependencies.has(dependency)) {
        let groups = this.requestListenersByDependency.get(dependency);
        if (!groups) {
          groups = new Set();
          this.requestListenersByDependency.set(dependency, groups);
        }
        groups.add(group);
      }
    }
    group.dependencies = next;
    group.dirty = false;
  }

  private notifyRequests(dependencies: Iterable<string>, referencesChanged = true) {
    this.requestRevision++;
    for (const dependency of dependencies) {
      for (const group of this.requestListenersByDependency.get(dependency) ?? []) {
        group.dirty ||= referencesChanged || group.dynamic;
        for (const listener of group.listeners) {
          this.pendingRequestListeners.add(listener);
        }
      }
    }
    if (this.pendingRequestListeners.size === 0 || this.requestNotificationScheduled) {
      return;
    }
    this.requestNotificationScheduled = true;
    queueMicrotask(() => {
      this.requestNotificationScheduled = false;
      const listeners = [...this.pendingRequestListeners];
      this.pendingRequestListeners.clear();
      for (const listener of listeners) {
        const group = this.requestListeners.get(listener);
        if (group) {
          this.updateRequestListenerDependencies(group);
          listener();
        }
      }
    });
  }

  private markCacheOnly(value: unknown): void {
    if (!value || typeof value !== 'object' || this.cacheOnlyRefs.has(value)) {
      return;
    }
    this.cacheOnlyRefs.add(value);
    for (const child of Object.values(value)) {
      this.markCacheOnly(child);
    }
  }

  private cacheOnlyResult<T>(value: T): T {
    if (!value || typeof value !== 'object') {
      return value;
    }
    const cached = this.cacheOnlyCopies.get(value);
    if (cached) {
      return cached as T;
    }
    if (ViewsTag in value) {
      const copy = Object.create(
        Object.getPrototypeOf(value),
        Object.getOwnPropertyDescriptors(value),
      );
      this.cacheOnlyCopies.set(value, copy);
      this.cacheOnlyRefs.add(copy);
      this.optimisticRefOwners.set(copy, this.optimisticRefOwners.get(value) ?? value);
      return copy as T;
    }
    const metadata = this.listTargets.get(value);
    if (Array.isArray(value)) {
      const copy = value.map((child) => this.cacheOnlyResult(child));
      if (metadata) {
        this.exposeListTarget(copy, metadata);
      }
      this.cacheOnlyCopies.set(value, copy);
      return copy as T;
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      return value;
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const descriptor of Object.values(descriptors)) {
      if ('value' in descriptor) {
        descriptor.value = this.cacheOnlyResult(descriptor.value);
      }
    }
    const copy = Object.create(Object.prototype, descriptors);
    if (metadata) {
      this.listTargets.set(copy, metadata);
    }
    this.cacheOnlyCopies.set(value, copy);
    return copy;
  }

  private cacheOnlyRequestResult<T extends AnyRecord>(request: RequestDescriptor, data: T): T {
    const cached = this.cacheOnlyCopies.get(data);
    if (cached) {
      return cached as T;
    }
    const copy = Object.fromEntries(
      request.items.map((item) => [
        item.name,
        // Value roots are opaque payloads, not containers of normalized view refs.
        item.kind === 'value' ? data[item.name] : this.cacheOnlyResult(data[item.name]),
      ]),
    );
    this.cacheOnlyCopies.set(data, copy);
    return copy as T;
  }

  /**
   * Observe reads and mutations after deduplication and alias expansion. The name is
   * the entity type for by-ID reads and the procedure name for other operations.
   * Listeners run in microtasks. Unsubscribing stops new notifications and allows
   * completion callbacks for operations already started to run.
   */
  onOperation(listener: OperationListener): () => void {
    const observer = (this.observer ??= observeTransport(
      () => this.transport,
      this.persistenceDisposal?.signal,
    ));
    const notify: OperationListener = (operation) => listener(operation);
    observer.listeners.add(notify);
    return () => {
      if (observer.listeners.delete(notify) && !observer.listeners.size) {
        this.observer = undefined;
      }
    };
  }

  /** Observes complete request results without throwing or suspending on a cache miss. */
  observeRequest<R extends Request>(
    request: R,
    options: RequestStateOptions = {},
  ): RequestObserver<RequestResult<Roots, R>> {
    const mode = options.mode ?? this.requestMode;
    const descriptor = this.createRequestDescriptor(request, options);
    let active: RequestListener['observation'];
    const observer: RequestObserver<RequestResult<Roots, R>> = createRequestObserver({
      cancelOnUnsubscribe: options.cancelOnUnsubscribe === true,
      enabled: options.enabled !== false,
      getSignal: () => options.signal,
      invalidate: () =>
        this.refetchObserved({ deferred: options.deferred, policy: 'invalidate', request }),
      meta: options.meta,
      mode,
      onCancel: () => {
        if (active) {
          const group = this.requestListenerGroups.get(descriptor.key);
          if (group) {
            this.releaseWake(group, active);
          }
          if (group?.poll) {
            this.schedulePoll(group, true);
          }
        }
      },
      read: () => {
        if (!this.hasRequestData(descriptor)) {
          return undefined;
        }
        const data = this.requestValue(descriptor) as RequestResult<Roots, R>;
        return mode === 'cache-only' ? this.cacheOnlyRequestResult(descriptor, data) : data;
      },
      restore: this.persistenceRuntime
        ? async () => {
            await this.withPersistenceLifecycle(async () => {
              await this.persistenceRuntime!.ready;
              await this.persistenceRuntime!.restoreRequest(descriptor);
            });
          }
        : undefined,
      retain: () =>
        this.operationLifetime.retain(
          descriptor,
          () => this.scheduleGarbageCollection(),
          mode !== 'cache-only' || this.gcBufferCacheOnly,
        ),
      start: (refresh, signal) => {
        const promise = this.requestWithDescriptor<R>(
          descriptor,
          refresh || mode === 'stale-while-revalidate'
            ? 'network-only'
            : mode === 'cache-only'
              ? 'cache-first'
              : mode,
          { revalidateExisting: true },
          { persist: options.persist, signal, timeout: options.timeout },
        );
        return typeof mode === 'object'
          ? promise.then(async () => {
              await promise.revalidation;
              return this.requestValue(descriptor) as RequestResult<Roots, R>;
            })
          : promise;
      },
      subscribe: (listener, pending) => {
        const remove = this.subscribeRequestDescriptor(
          descriptor,
          listener,
          mode === 'cache-only' ? undefined : (active = { observer, options, pending, request }),
        );
        let release;
        try {
          release = options.onSubscribe?.();
        } catch (error) {
          remove();
          throw error;
        }
        if (!release) {
          return remove;
        }
        return () => {
          remove();
          release();
        };
      },
    });
    return observer;
  }

  /** Active network observers, grouped by selection. Released and cache-only readers never participate. */
  *observedRequests(request?: Request, options?: RequestSelection) {
    const groups = request
      ? [this.requestListenerGroups.get(this.getRequestKey(request, options))]
      : this.requestListenerGroups.values();
    for (const group of groups) {
      if (!group) {
        continue;
      }
      let active: { observers: Array<RequestObserver<unknown>>; request: Request } | undefined;
      for (const { observation } of group.listeners) {
        if (observation) {
          active ??= { observers: [], request: observation.request };
          active.observers.push(observation.observer);
        }
      }
      if (active) {
        yield active;
      }
    }
  }

  /** Refresh only currently subscribed network selections. */
  async refetchObserved({
    deferred,
    filter,
    policy = 'join',
    request,
  }: RequestSelection & {
    filter?: RequestFilter;
    policy?: 'join' | 'invalidate' | 'replace';
    request?: Request | undefined;
  } = {}) {
    const pending: Array<Promise<unknown>> = [];
    const groups = request
      ? [this.requestListenerGroups.get(this.getRequestKey(request, { deferred }))]
      : this.requestListenerGroups.values();
    for (const group of groups) {
      if (!group) {
        continue;
      }
      const selected = [];
      const reads = new Set<Promise<unknown>>();
      const ages = new Set<number | undefined>();
      for (const { observation } of group.listeners) {
        if (!observation) {
          continue;
        }
        const { observer } = observation;
        if (!filter || filter(observer)) {
          selected.push(observation);
          ages.add(observation.options.persist?.maxAge);
        }
        // An observer also owns its queued start and final snapshot update.
        const read = observation.pending();
        if (read) {
          reads.add(read);
        }
      }
      if (!selected.length) {
        continue;
      }
      // Imperative reads and page prefetches can own either execution even
      // when all observers are idle. Don't retain them by joining as a reader.
      if (policy !== 'join' && (!group.trailing || policy === 'replace')) {
        for (const age of ages) {
          const key = this.readRequestKey(group.descriptor, age);
          for (const id of [key, key + ':full']) {
            const work = this.readRequests.pendingWork(id);
            if (work) {
              reads.add(work);
            }
          }
        }
      }
      if (policy === 'replace') {
        for (const { observer } of selected) {
          observer.cancel();
        }
      }
      if (policy === 'join' || (!reads.size && !group.trailing)) {
        for (const { observer } of selected) {
          pending.push(observer.getSnapshot().refetch());
        }
        continue;
      }
      if (!group.trailing) {
        const matches = new Map<RequestFilter | undefined, Set<Observation>>();
        const eligible = () => new Set([...matches.values()].flatMap((set) => [...set]));
        const done = Promise.allSettled(reads).then(async () => {
          // An incoming reader may have joined the old execution during handoff.
          await Promise.allSettled([...eligible()].map((reader) => reader.pending()));
          if (group.trailing?.matches !== matches) {
            return;
          }
          group.trailing = undefined;
          await Promise.all(
            [...eligible()].map((reader) => reader.observer.getSnapshot().refetch()),
          );
        });
        group.trailing = { done, matches };
      }
      group.trailing.matches.set(filter, new Set(selected));
      pending.push(group.trailing.done);
    }
    await Promise.all(pending);
  }

  // A predicate remains live only across continuous, matching subscriptions.
  private releaseWake(group: RequestListenerGroup, reader: Observation) {
    const wake = group.trailing;
    if (!wake) {
      return;
    }
    for (const [filter, matches] of wake.matches) {
      if (matches.delete(reader) && !matches.size) {
        wake.matches.delete(filter);
      }
    }
    if (!wake.matches.size) {
      group.trailing = undefined;
    }
  }

  private schedulePoll(group: RequestListenerGroup, reset = false) {
    let delay = Infinity;
    let reader;
    for (const { observation } of group.listeners) {
      const interval = observation?.options.pollInterval;
      const ms = typeof interval === 'function' ? interval() : interval;
      if (ms && ms > 0 && ms < delay) {
        delay = ms;
        reader = observation?.observer;
      }
    }
    if (!reset && group.poll?.delay === delay && reader) {
      group.poll.reader = reader;
      return;
    }
    clearTimeout(group.poll?.timer);
    group.poll = undefined;
    if (!reader) {
      return;
    }
    const timer = setTimeout(() => {
      const active = group.poll;
      group.poll = undefined;
      if (!active) {
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) {
        this.schedulePoll(group);
        return;
      }
      const resume = () => {
        if (!group.poll) {
          this.schedulePoll(group);
        }
      };
      void active.reader.getSnapshot().refetch().then(resume, resume);
    }, delay);
    group.poll = { delay, reader, timer };
  }

  private subscribeRequestDescriptor(
    descriptor: RequestDescriptor,
    callback: () => void,
    observation?: RequestListener['observation'],
  ) {
    // Only the dependency graph is shared. Each reader keeps its own snapshot,
    // request options and lifetime, including repeated subscriptions of one callback.
    const listener: RequestListener = () => callback();
    if (observation) {
      listener.observation = observation;
    }
    let group = this.requestListenerGroups.get(descriptor.key);
    if (!group) {
      group = {
        dependencies: new Set(),
        descriptor,
        dirty: true,
        // Client query resolvers can choose a different ID after a scalar edit.
        dynamic: descriptor.items.some((item) => {
          const root = item.kind === 'query' && this.clientState.roots.get(item.procedure);
          return root && !('id' in root);
        }),
        listeners: new Set(),
      };
      this.requestListenerGroups.set(descriptor.key, group);
    }
    if (observation && group.trailing) {
      for (const [filter, matches] of group.trailing.matches) {
        if (!filter || filter(observation.observer)) {
          matches.add(observation);
        }
      }
    }
    group.listeners.add(listener);
    this.requestListeners.set(listener, group);
    this.updateRequestListenerDependencies(group);
    if (observation?.options.pollInterval) {
      this.schedulePoll(group);
    }
    return () => {
      if (!this.requestListeners.delete(listener)) {
        return;
      }
      this.pendingRequestListeners.delete(listener);
      group.listeners.delete(listener);
      if (observation) {
        this.releaseWake(group, observation);
      }
      if (observation?.options.pollInterval) {
        this.schedulePoll(group);
      }
      if (group.listeners.size) {
        return;
      }
      this.requestListenerGroups.delete(descriptor.key);
      for (const dependency of group.dependencies) {
        const groups = this.requestListenersByDependency.get(dependency);
        groups?.delete(group);
        if (!groups?.size) {
          this.requestListenersByDependency.delete(dependency);
        }
      }
    };
  }

  /** @internal One descriptor owns both snapshots for the lifetime of a render observer. */
  observeRequestForRender<R extends Request>(
    request: R,
    reader: FateClient<Roots, Mutations> | null,
    cacheOnly: boolean,
    options?: RequestSelection,
  ) {
    const descriptor = this.createRequestDescriptor(request, options);
    const read = (source: FateClient<Roots, Mutations>) => {
      if ((cacheOnly || source.isHydrationReader) && !source.hasRequestData(descriptor)) {
        if (cacheOnly) {
          return undefined;
        }
        throw source.hydrationRequestError(descriptor);
      }
      const data = source.getRequestResultFromDescriptor(descriptor, this);
      return cacheOnly ? this.cacheOnlyRequestResult(descriptor, data) : data;
    };
    const getSnapshot = () => read(this);
    return {
      getServerSnapshot: reader ? () => read(reader) : getSnapshot,
      getSnapshot,
      isComplete: (mode?: CoverageMode) => this.hasRequestData(descriptor, mode),
      subscribe: cacheOnly
        ? this.observeRequest(request, { deferred: options?.deferred, mode: 'cache-only' })
            .subscribe
        : (listener: () => void) => this.subscribeRequestDescriptor(descriptor, listener),
    };
  }

  /** @internal Observes result identities without starting work or restricting view refs. */
  observeRequestResult<R extends Request>(request: R, options?: RequestSelection) {
    const descriptor = this.createRequestDescriptor(request, options);
    return {
      getSnapshot: () => {
        if (this.isHydrationReader && !this.hasRequestData(descriptor)) {
          throw this.hydrationRequestError(descriptor);
        }
        return this.getRequestResultFromDescriptor(descriptor) as RequestResult<Roots, R>;
      },
      subscribe: (listener: () => void) => this.subscribeRequestDescriptor(descriptor, listener),
    };
  }

  request<const R extends Request>(
    request: CheckedRequest<Roots, R>,
    options?: RequestOptions,
  ): Promise<RequestResult<Roots, R>> & {
    /** @internal Used by page prefetches that must wait for a background read. */
    readonly revalidation?: Promise<void>;
  } {
    const mode = options?.mode ?? this.requestMode;
    return this.requestWithDescriptor(
      this.createRequestDescriptor(request, options),
      mode,
      {
        revalidateExisting: true,
      },
      options,
    );
  }

  requestForRender<R extends Request>(
    request: R,
    options?: RequestOptions,
  ): Promise<RequestResult<Roots, R>> {
    return this.prepareRequestForRender(request, options).promise;
  }

  prepareRequestForRender<R extends Request>(
    request: R,
    options: RequestOptions | undefined,
    revalidated = false,
  ) {
    const descriptor = this.createRequestDescriptor(request, options);
    const requestKey = this.requestCacheKey(descriptor, options);
    // Keep a suspended reader's original gate until commit. Only a new
    // reader can skip a refresh that the current visit already started.
    let mode = options?.mode ?? this.requestMode;
    if (
      revalidated &&
      (mode === 'stale-while-revalidate' || typeof mode === 'object') &&
      !this.requests.get(requestKey)?.has(modeKey(mode))
    ) {
      mode = 'cache-first';
    }

    return {
      mode,
      promise: this.requestWithDescriptor<R>(
        descriptor,
        mode,
        { revalidateExisting: false },
        options,
      ),
      requestKey,
    } as const;
  }

  private readonly readRequests = new SharedReads<
    string | undefined,
    string,
    SelectionPlan | Map<string, SelectionPlan>
  >();
  private joinedBoundaries?: WeakMap<SelectionPlan, Set<{ plan: SelectionPlan }>>;

  // Register each reader separately so cancelling one handle cannot drop
  // another reader with the same selection.
  private shareBoundaries<T>(work: Promise<T>, owner: SelectionPlan, plan: SelectionPlan) {
    const joined = (this.joinedBoundaries ??= new WeakMap());
    const readers = joined.get(owner) ?? new Set<{ plan: SelectionPlan }>();
    const reader = { plan };
    readers.add(reader);
    joined.set(owner, readers);
    return work.finally(() => {
      readers.delete(reader);
      if (!readers.size) {
        joined.delete(owner);
      }
    });
  }

  private checkFieldErrors(request: RequestDescriptor) {
    for (const item of request.items) {
      if (item.kind === 'value') {
        this.getRequestItemResult(item, this);
        continue;
      }
      const plan = this.clientState.fieldErrorPlan(item.type, item.plan);
      const check = (id: EntityId | undefined | null) => {
        const record = id && this.store.read(id);
        if (record) {
          selectedErrors(record, plan, this.store, id, item.viewSignature);
        }
      };
      if ('ids' in item) {
        for (const id of item.ids) {
          check(toEntityId(item.type, id));
        }
      } else if (item.kind === 'query') {
        check(this.rootRequests.get(item.queryKey));
      } else if (item.kind === 'list') {
        for (const { id } of getListEntries(
          getListWindow(
            this.store.getListState(item.listKey),
            item.argsPayload,
            getRootListWindowKey(item),
          ),
        )) {
          check(id);
        }
      }
    }
  }

  private requestValue(descriptor: RequestDescriptor) {
    if (this.hasFieldFailures) {
      this.checkFieldErrors(descriptor);
    }
    return this.getRequestResultFromDescriptor(descriptor);
  }
  private hasUsableRequestData(descriptor: RequestDescriptor) {
    if (!this.hasRequestData(descriptor)) {
      return false;
    }
    if (!this.hasFieldFailures) {
      return true;
    }
    try {
      this.checkFieldErrors(descriptor);
      return true;
    } catch (error) {
      if (!isFieldFailure(error)) {
        throw error;
      }
      return false;
    }
  }
  private readonly signalKeys = new WeakMap<AbortSignal, number>();
  private nextSignalKey = 0;
  private readonly controlledRequestKeys = new Map<string, Set<string>>();

  /** @internal Restore the original age without overwriting a newer network read. */
  restoreRequestTime(key: string, time: number) {
    if (Number.isFinite(time)) {
      this.requestHandles(key).restoredAt ??= time;
    }
  }

  private isRequestFresh(request: RequestDescriptor, staleAfter: number) {
    const handles = this.requests.get(request.key);
    const time = handles?.fetchedAt ?? handles?.restoredAt;
    const age = time === undefined ? Infinity : Date.now() - time;
    if (age < 0 || age >= staleAfter) {
      return false;
    }
    // Only a merge of SSR and disk data needs a provenance check. A snapshot
    // can replace disk values, but never overwrites a network read.
    if (this.hasHydrated && handles?.fetchedAt === undefined) {
      for (const dependency of this.requestDependencies(request, true)) {
        const key = dependency.slice(dependency.indexOf(':') + 1);
        if (dependency.startsWith('entity:')) {
          const record = this.store.confirmedRecord(key);
          const restored = record && this.getRestoredFields(key, record);
          if (
            !record ||
            !restored ||
            Object.keys(record).some((field) => field !== '__typename' && !restored.has(field))
          ) {
            return false;
          }
        } else if (dependency.startsWith('list:')) {
          // Null connections are stored as value roots.
          const restored = this.rootValues.has(dependency)
            ? this.restoredRoots.has(`value:${dependency}`)
            : this.isRestored(this.restoredLists, key, this.store.getListState(key));
          if (!restored) {
            return false;
          }
        } else if (
          !this.restoredRoots.has(`request:${key}`) &&
          !this.restoredRoots.has(`value:${key}`)
        ) {
          return false;
        }
      }
    }
    return true;
  }

  private requestHandles(key: string) {
    let handles = this.requests.get(key);
    if (!handles) {
      handles = new RequestHandles();
      this.requests.set(key, handles);
    }
    return handles;
  }

  private requestCacheKey(descriptor: RequestDescriptor, options?: RequestOptions) {
    if (options?.timeout === undefined && !options?.signal) {
      return descriptor.key;
    }
    let signalKey = 0;
    if (options.signal) {
      signalKey = this.signalKeys.get(options.signal) ?? ++this.nextSignalKey;
      this.signalKeys.set(options.signal, signalKey);
    }
    return `controlled:${signalKey}:${options.timeout ?? ''}:${descriptor.key}`;
  }

  private requestWithDescriptor<R extends Request>(
    descriptor: RequestDescriptor,
    mode: RequestMode,
    { revalidateExisting }: { revalidateExisting: boolean },
    options?: RequestOptions,
  ): Promise<RequestResult<Roots, R>> & { readonly revalidation?: Promise<void> } {
    this.assertPersistenceActive();
    const persistence = this.persistenceRuntime;
    if (
      persistence &&
      options?.persist &&
      (!Number.isSafeInteger(options.persist.maxAge) ||
        options.persist.maxAge < 0 ||
        options.persist.maxAge > Number.MAX_SAFE_INTEGER - Date.now())
    ) {
      throw new Error('fate: Persistence maxAge must be a non-negative finite duration.');
    }
    validateTimeout(options?.timeout);
    if (
      typeof mode === 'object' &&
      (!Number.isSafeInteger(mode.staleAfter) || mode.staleAfter < 0)
    ) {
      throw new Error('fate: staleAfter must be a non-negative integer duration in milliseconds.');
    }
    const controlled = options?.timeout !== undefined || options?.signal !== undefined;
    // A render needs a stable Suspense gate. Imperative timed reads share
    // network work without retaining a separate handle for every duration.
    const cacheHandle = !revalidateExisting || (!controlled && typeof mode !== 'object');
    const requestKey = this.requestCacheKey(descriptor, options);
    const existingRequest = cacheHandle
      ? this.requests.get(requestKey)?.get(modeKey(mode))
      : undefined;
    const superseded =
      existingRequest?.status === 'pending' &&
      this.requestInvalidation(descriptor, existingRequest.generation) > existingRequest.generation;
    if (
      existingRequest &&
      !superseded &&
      !(
        existingRequest.status === 'rejected' &&
        isFieldFailure(existingRequest.reason) &&
        this.hasUsableRequestData(descriptor)
      )
    ) {
      if (persistence && options?.persist) {
        const executionOptions = this.requestExecutionOptions.get(existingRequest.descriptor);
        if (executionOptions) {
          executionOptions.persist = { ...options.persist };
        }
      }
      if (persistence && options?.persist && existingRequest.status === 'fulfilled') {
        persistence.used(existingRequest.descriptor, options.persist);
      }
      const isFulfilledCacheFirstNeedingFetch =
        mode === 'cache-first' &&
        existingRequest.status === 'fulfilled' &&
        !this.hasRequestData(
          existingRequest.descriptor,
          this.missingIds?.size &&
            this.readRequests.has(
              this.readRequestKey(descriptor, options?.persist?.maxAge) + ':full',
            )
            ? 'refresh'
            : 'cache-first',
        );

      // A render can be abandoned before it releases its gate. Recheck age on
      // later reads, keeping zero's SWR gate and known misses stable on retry.
      const expiredRender =
        typeof mode === 'object' &&
        existingRequest.status === 'fulfilled' &&
        !this.pendingReads.has(existingRequest.descriptor) &&
        (!this.hasRequestData(descriptor, 'cache-first') ||
          (mode.staleAfter > 0 &&
            !this.isRequestFresh(descriptor, mode.staleAfter) &&
            this.hasUsableRequestData(descriptor)));

      if (
        existingRequest.status !== 'pending' &&
        (isFulfilledCacheFirstNeedingFetch ||
          expiredRender ||
          (revalidateExisting && (mode !== 'cache-first' || existingRequest.status === 'rejected')))
      ) {
        this.executeRequestHandle(existingRequest, mode, options);
      }

      return existingRequest as Promise<RequestResult<Roots, R>>;
    }

    const handle = new FateRequestPromise<RequestResult<Roots, Request>, RequestDescriptor>(
      descriptor,
      () => this.requestValue(descriptor),
    );

    if (!cacheHandle) {
      this.executeRequestHandle(handle, mode, options);
      return handle as Promise<RequestResult<Roots, R>>;
    }
    if (controlled) {
      let keys = this.controlledRequestKeys.get(descriptor.key);
      if (!keys) {
        keys = new Set();
        this.controlledRequestKeys.set(descriptor.key, keys);
      }
      keys.add(requestKey);
    }
    this.requestHandles(requestKey).set(modeKey(mode), handle);
    this.executeRequestHandle(handle, mode, options);

    return handle as Promise<RequestResult<Roots, R>>;
  }

  releaseRequest(request: Request, mode: RequestMode, options?: RequestSelection): void {
    const key = this.createRequestDescriptor(request, options).key;
    this.releaseRequestKey(key, mode);
    for (const controlledKey of this.controlledRequestKeys.get(key) ?? []) {
      this.releaseRequestKey(controlledKey, mode);
    }
  }

  releaseRequestKey(requestKey: string, mode: RequestMode, expected?: PromiseLike<unknown>): void {
    this.dropRequest(requestKey, modeKey(mode), expected);
  }

  private dropRequest(requestKey: string, mode: ModeKey, expected?: PromiseLike<unknown>): void {
    const requests = this.requests.get(requestKey);
    if (!requests || (expected && requests.get(mode) !== expected)) {
      return;
    }

    const descriptor = requests.get(mode)?.descriptor;
    requests.delete(mode);
    if (requests.size === 0 && descriptor) {
      const keys = this.controlledRequestKeys.get(descriptor.key);
      keys?.delete(requestKey);
      if (!keys?.size) {
        this.controlledRequestKeys.delete(descriptor.key);
      }
    }
    if (
      requests.size === 0 &&
      requests.fetchedAt === undefined &&
      requests.restoredAt === undefined
    ) {
      this.requests.delete(requestKey);
    }
  }

  retainRequestKey(requestKey: string, mode?: RequestMode): RetainHandle {
    const requests = this.requests.get(requestKey);
    const descriptor =
      (mode ? requests?.get(modeKey(mode))?.descriptor : undefined) ??
      requests?.values().next().value?.descriptor;

    return descriptor
      ? this.operationLifetime.retain(descriptor, () => this.scheduleGarbageCollection())
      : { dispose: emptyDispose };
  }

  /**
   * Keeps the records and lists reachable from a request alive until the
   * returned handle is disposed.
   *
   * `useRequest` calls this automatically while the component is mounted.
   * Use it directly for non-React request lifetimes, tests, or preloaded data
   * that must survive manual garbage collection.
   */
  retain(request: Request, options?: RequestSelection): RetainHandle {
    return this.operationLifetime.retain(this.createRequestDescriptor(request, options), () =>
      this.scheduleGarbageCollection(),
    );
  }

  // A sliding window can detach a record on every frame. Collect the first
  // removal promptly and coalesce further removals into one trailing sweep.
  private scheduleUnlinkSweep() {
    if (this.gcScheduled || this.unlinkTimer !== undefined) {
      return;
    }
    const now = performance.now();
    if (now >= this.nextUnlinkSweep) {
      this.nextUnlinkSweep = now + 1000;
      this.scheduleGarbageCollection();
    } else {
      this.unlinkTimer = setTimeout(() => {
        this.nextUnlinkSweep = performance.now() + 1000;
        this.gc();
      }, this.nextUnlinkSweep - now);
    }
  }

  private scheduleGarbageCollection() {
    if (this.gcScheduled) {
      return;
    }

    this.gcScheduled = true;
    queueMicrotask(() => {
      this.gcScheduled = false;
      this.gc();
    });
  }

  /**
   * Removes unreachable records, lists, and cached field variants. Retained
   * requests and the release buffer keep their argument variants available.
   *
   * Garbage collection is scheduled automatically when retained requests are
   * released. Calling this method manually is mainly useful in tests and custom
   * memory-management flows.
   */
  gc(): void {
    if (this.unlinkTimer !== undefined) {
      clearTimeout(this.unlinkTimer);
      this.unlinkTimer = undefined;
    }
    if (
      this.persistence
        ? this.store.hasTransientOptimisticUpdates
        : this.hasActiveOptimisticUpdates()
    ) {
      this.lastCollection = undefined;
      this.gcPending = true;
      return;
    }

    this.gcPending = false;
    const reusable = () =>
      !this.store.hasOptimisticUpdates &&
      !this.store.isInTransaction &&
      !this.store.isPreviewing &&
      !this.mutationRecords.size &&
      !this.mutationLists.size &&
      !this.pendingNetworkRequests &&
      !this.pendingReads.size &&
      !this.optimisticEntityResolutions.size;
    const previous = this.lastCollection;
    if (
      previous &&
      reusable() &&
      previous.store === this.store.gcRevision &&
      previous.requests === this.requestRevision &&
      previous.retained === this.operationLifetime.revision &&
      previous.roots === this.collectionRootRevision
    ) {
      return;
    }
    this.lastCollection = undefined;
    const requestsBefore = this.requestRevision;
    const retainedBefore = this.operationLifetime.revision;
    const rootsBefore = this.collectionRootRevision;

    const retainedRequests = new Map(
      this.operationLifetime.getDescriptors().map((descriptor) => [descriptor.key, descriptor]),
    );
    for (const descriptor of this.pendingReads.keys()) {
      retainedRequests.set(descriptor.key, descriptor);
    }
    for (const [key, modes] of this.requests) {
      for (const [mode, handle] of modes) {
        if (handle.status === 'pending') {
          // Suspended readers have not committed a retainer yet.
          retainedRequests.set(handle.descriptor.key, handle.descriptor);
        } else if (!retainedRequests.has(handle.descriptor.key)) {
          this.dropRequest(key, mode);
        }
      }
      if (!modes.size && !retainedRequests.has(key)) {
        this.requests.delete(key);
      }
    }
    const markedLists = new Set<string>();
    const markedRecords = new Set<EntityId>();
    const markedQueries = new Set<string>();
    const queue: Array<EntityId> = [];
    const selectedFields = new Map<EntityId, Set<string>>();
    const retainedDeferredKeys = new Map<EntityId, Set<string>>();
    const pinnedRecords = new Set<EntityId>();

    const markRecord = (entityId: EntityId | null | undefined) => {
      if (!entityId || markedRecords.has(entityId)) {
        return;
      }

      markedRecords.add(entityId);
      queue.push(entityId);
    };

    const pinRecord = (id: EntityId) => {
      pinnedRecords.add(id);
      markRecord(id);
    };

    const markList = (key: string) => {
      if (markedLists.has(key)) {
        return;
      }
      markedLists.add(key);
      const listState = this.store.getListState(key);
      if (!listState) {
        return;
      }

      for (const id of this.store.getListReferencedEntityIds(listState)) {
        markRecord(id);
      }
    };

    const markSelection = (ids: Iterable<EntityId>, type: string, plan: SelectionPlan) => {
      // Expanding client computations can add argument-bearing dependencies.
      if (this.clientState.definitions.size) {
        plan = { ...plan, args: new Map(plan.args) };
        this.clientState.expand(type, plan.paths, false, plan);
      }
      const argumentPaths = new Set([...plan.args.keys()].filter(Boolean));
      const deferred = new Map<string, Array<DeferredRetention>>();
      for (const selection of plan.deferred ?? []) {
        const path = selection.ownerPath;
        const atPath = deferred.get(path) ?? [];
        atPath.push(selection);
        deferred.set(path, atPath);
        if (path) {
          argumentPaths.add(path);
        }
      }
      if (!argumentPaths.size && !deferred.size) {
        return;
      }
      const tree = compileSelectionTree(argumentPaths);
      const visited = new Map<SelectionTree, Set<EntityId>>();
      const walk = (value: unknown, fields: SelectionTree, prefix: string, owner?: EntityId) => {
        if (isNodeRef(value)) {
          visit(getNodeRefId(value), fields, prefix);
          return;
        }
        if (Array.isArray(value)) {
          for (const entry of value) {
            walk(entry, fields, prefix);
          }
          return;
        }
        if (!isRecord(value)) {
          return;
        }
        const config = owner ? this.types.get(parseEntityId(owner).type) : undefined;
        for (const [field, children] of fields) {
          if (config && !fieldAppliesTo(field, config.type)) {
            continue;
          }
          const path = prefix ? `${prefix}.${field}` : field;
          const storageKey = getFieldKey(path, plan);
          const args = plan.args.get(path);
          if (owner && args) {
            let selected = selectedFields.get(owner);
            if (!selected) {
              selected = new Set();
              selectedFields.set(owner, selected);
            }
            selected.add(storageKey);
          }
          const name = schemaField(field);
          const relation = config?.fields?.[name];
          if (
            owner &&
            (children.size || deferred.has(path)) &&
            relation &&
            relation !== 'scalar' &&
            'listOf' in relation
          ) {
            const key = getListKey(owner, name, args?.hash);
            const list = this.store.getListState(key);
            if (list) {
              for (const id of this.store.getListReferencedEntityIds(list)) {
                visit(id, children, path);
              }
              continue;
            }
          }
          walk(value[storageKey], children, path);
        }
      };
      const visit = (id: EntityId, fields: SelectionTree, prefix: string) => {
        if (!fields.size && !deferred.has(prefix)) {
          return;
        }
        let seen = visited.get(fields);
        if (!seen) {
          seen = new Set();
          visited.set(fields, seen);
        }
        if (seen.has(id)) {
          return;
        }
        seen.add(id);
        const record = this.store.read(id);
        if (record) {
          for (const selection of deferred.get(prefix) ?? []) {
            // A deferred read supplies the plan. Collection must never run
            // argument getters for a field that has not been opened.
            const key = 'key' in selection ? selection.key : undefined;
            let evaluated =
              key === undefined ? undefined : this.boundDeferredPlans.get(id)?.get(key);
            if (evaluated && key !== undefined) {
              let keys = retainedDeferredKeys.get(id);
              if (!keys) {
                keys = new Set();
                retainedDeferredKeys.set(id, keys);
              }
              keys.add(key);
            }
            evaluated ??=
              'plan' in selection
                ? selection.plan
                : isRecord(selection.selection)
                  ? this.evaluatedDeferredPlans
                      .get(id)
                      ?.get(selection.selection)
                      ?.get(selection.field)
                  : undefined;
            if (evaluated) {
              markSelection([id], parseEntityId(id).type, evaluated);
            }
          }
          if (fields.size) {
            walk(record, fields, prefix, id);
          }
        }
      };
      for (const id of ids) {
        visit(id, tree, '');
      }
    };

    const dependents = new Map<string, Array<string>>();
    for (const type of this.clientState.localTypes) {
      for (const owner of this.clientState.definitions.get(type)?.retainWith ?? []) {
        const types = dependents.get(owner) ?? [];
        types.push(type);
        dependents.set(owner, types);
      }
    }
    let hasClientQueries = false;
    for (const [name, root] of this.clientState.roots) {
      if ('id' in root) {
        markedQueries.add(name);
        markRecord(toEntityId(root.type, root.id));
      } else {
        hasClientQueries = true;
      }
    }
    if (hasClientQueries) {
      for (const id of this.store.recordIds()) {
        const { type } = parseEntityId(id);
        if (this.isClientOwnedType(type) && !this.clientState.definitions.get(type)?.retainWith) {
          markRecord(id);
        }
      }
    }
    for (const [id, record] of this.clientState.savedRecords) {
      if (record && this.clientState.localTypes.has(parseEntityId(id).type)) {
        markRecord(id);
      }
    }
    const optimisticRoots = this.store.getOptimisticRoots();
    optimisticRoots.baseRecords.forEach((record) => this.markRecordReferences(record, markRecord));
    optimisticRoots.records.forEach(pinRecord);
    optimisticRoots.lists.forEach(markList);
    for (const id of this.pendingOptimisticMutations.keys()) {
      if (this.store.deletionRevision(id) !== undefined) {
        pinRecord(id);
      }
    }
    this.mutationRecords.forEach((_count, id) => pinRecord(this.resolveEntityId(id)));
    for (const key of this.mutationLists.keys()) {
      markList(key);
      const owner = parseListKey(key)?.ownerId;
      if (owner && owner !== '__root__') {
        pinRecord(owner);
      }
    }

    const retainedValueKeys = new Set<string>();
    for (const descriptor of retainedRequests.values()) {
      for (const item of descriptor.items) {
        if (item.kind === 'node' || item.kind === 'nodes') {
          const ids = item.ids.map((id) => toEntityId(item.type, id));
          ids.forEach(markRecord);
          markSelection(ids, item.type, item.plan);
          continue;
        }

        if (item.kind === 'query') {
          const key = item.queryKey;
          markedQueries.add(key);
          const id = this.getPersistenceClientRoot(item) ?? this.rootRequests.get(key);
          markRecord(id);
          if (id) {
            markSelection([id], item.type, item.plan);
          }
          continue;
        }

        if (item.kind === 'value') {
          retainedValueKeys.add(item.queryKey);
          continue;
        }

        if (item.kind === 'list') {
          markList(item.listKey);
          const list = this.store.getListState(item.listKey);
          if (list) {
            markSelection(this.store.getListReferencedEntityIds(list), item.type, item.plan);
          }
          retainedValueKeys.add(`list:${item.listKey}`);
        }
      }
    }

    const listsByType = new Map<string, Array<string>>();
    for (const [type, config] of this.types) {
      for (const [field, descriptor] of Object.entries(config.fields ?? {})) {
        if (descriptor && descriptor !== 'scalar' && 'listOf' in descriptor) {
          const fields = listsByType.get(type) ?? [];
          fields.push(field);
          listsByType.set(type, fields);
        }
      }
    }
    for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
      const entityId = queue[queueIndex];
      if (!entityId) {
        continue;
      }

      const { id, type } = parseEntityId(entityId);
      for (const dependent of dependents.get(type) ?? []) {
        markRecord(toEntityId(dependent, id));
      }
      const record = this.store.read(entityId);
      if (!record) {
        continue;
      }

      const fields = listsByType.get(type);
      const variants = this.store.argumentFields(entityId, record);
      if (!fields && !variants) {
        this.store.visitRecordReferences(entityId, markRecord);
        continue;
      }
      const selected = selectedFields.get(entityId);
      const keepField = (field: string) =>
        pinnedRecords.has(entityId) ||
        selected?.has(field) ||
        this.clientState.isLocalField(type, field.split('(', 1)[0]) ||
        this.store.hasFieldSubscribers(entityId, field);
      const listFields = new Set<string>();

      for (const field of fields ?? []) {
        for (const [listKey] of this.store.getListsForField(entityId, field)) {
          const hash = parseListKey(listKey)?.hash;
          const storageKey = argumentFieldKey(field, hash);
          if (
            storageKey === field ||
            markedLists.has(listKey) ||
            keepField(storageKey) ||
            this.store.hasListSubscribers(listKey)
          ) {
            markList(listKey);
            listFields.add(storageKey);
          }
        }
      }
      const released = new Set<string>();
      for (const field of variants ?? []) {
        if (!listFields.has(field) && !keepField(field)) {
          released.add(field);
        }
      }
      if (released.size) {
        this.store.collectRecordFields(entityId, released);
        this.clientState.collect(entityId);
        this.viewDataCache.collectFields(entityId, released);
        this.clearStalledRequestsForEntity(entityId);
      }
      this.store.visitRecordReferences(entityId, markRecord);
    }

    const swept = this.store.collectGarbage(markedRecords, markedLists, {
      onRecordDeleted: (id, record) => {
        this.restoredFields.delete(id);
        this.persistenceRuntime?.clientRecordCollected?.(id, record);
        this.clientState.collect(id);
        this.viewDataCache.invalidate(id);
        this.stableRefs.delete(id);
        this.evaluatedDeferredPlans.delete(id);
        this.clearStalledRequestsForEntity(id);
      },
    });
    this.requestRevision++;

    if (this.missingIds) {
      for (const id of this.missingIds.keys()) {
        if (!markedRecords.has(id)) {
          this.missingIds.delete(id);
        }
      }
      if (!this.missingIds.size) {
        this.missingIds = undefined;
      }
    }
    for (const id of this.stableRefs.keys()) {
      if (!markedRecords.has(id)) {
        this.stableRefs.delete(id);
      }
    }
    for (const id of this.evaluatedDeferredPlans.keys()) {
      if (!markedRecords.has(id)) {
        this.evaluatedDeferredPlans.delete(id);
      }
    }
    for (const [id, plans] of this.boundDeferredPlans) {
      const retained = retainedDeferredKeys.get(id);
      for (const key of plans.keys()) {
        if (!retained?.has(key)) {
          plans.delete(key);
        }
      }
      if (!plans.size) {
        this.boundDeferredPlans.delete(id);
      }
    }
    for (const [id, resolution] of this.optimisticEntityResolutions) {
      if (!resolution.deref()) {
        this.optimisticEntityResolutions.delete(id);
      }
    }

    for (const key of this.rootRequests.keys()) {
      if (!markedQueries.has(key)) {
        this.rootRequests.delete(key);
        this.restoredRoots.delete(`request:${key}`);
      }
    }

    for (const key of this.rootValues.keys()) {
      if (!retainedValueKeys.has(key)) {
        this.rootValues.delete(key);
        this.restoredRoots.delete(`value:${key}`);
      }
    }

    for (const key of swept.lists) {
      this.restoredLists.delete(key);
    }
    if (swept.lists.size > 0) {
      for (const [type, keys] of this.rootLists.entries()) {
        for (const key of swept.lists) {
          keys.delete(key);
        }

        if (keys.size === 0) {
          this.rootLists.delete(type);
        }
      }
    }
    // Collection increments requestRevision once itself. A callback that writes,
    // retains or creates refs during the sweep requires another complete pass.
    if (
      !swept.interrupted &&
      reusable() &&
      this.requestRevision === requestsBefore + 1 &&
      this.operationLifetime.revision === retainedBefore &&
      this.collectionRootRevision === rootsBefore
    ) {
      this.lastCollection = {
        requests: this.requestRevision,
        retained: this.operationLifetime.revision,
        roots: this.collectionRootRevision,
        store: this.store.gcRevision,
      };
    }
  }

  private executeRequestHandle(
    handle: FateRequestPromise<RequestResult<Roots, Request>, RequestDescriptor>,
    mode: RequestMode,
    options?: RequestOptions,
  ) {
    handle.generation = this.writeGeneration;
    const persistence = this.persistenceRuntime;
    const control = readControl(options);
    if (handle.revalidation) {
      handle.revalidation = undefined;
    }
    const executionOptions = {
      fetchAll: mode !== 'cache-first',
      persist: options?.persist ? { ...options.persist } : undefined,
      signal: control?.signal,
    };
    if (persistence) {
      this.requestExecutionOptions.set(handle.descriptor, executionOptions);
    }
    // A complete selection can render immediately. Only the refresh waits
    // for persistence startup, and it never needs a second copy from disk.
    const swr = mode === 'stale-while-revalidate' || typeof mode === 'object';
    const cached = swr && !control?.signal.aborted && this.hasUsableRequestData(handle.descriptor);
    const read = () => {
      this.assertPersistenceActive();
      throwIfAborted(control?.signal);
      return this.executeRequest(handle.descriptor, executionOptions);
    };
    const { descriptor } = handle;
    this.pendingReads.set(descriptor, (this.pendingReads.get(descriptor) ?? 0) + 1);
    let remaining = 1;
    const settle = () => {
      if (--remaining === 0) {
        control?.dispose();
        const active = this.pendingReads.get(descriptor)!;
        if (active === 1) {
          this.pendingReads.delete(descriptor);
          this.clearWriteVersionsIfIdle();
        } else {
          this.pendingReads.set(descriptor, active - 1);
        }
      }
      this.notifyRequests(this.requestDependencies(descriptor));
    };
    const execute = (): Promise<RequestResult<Roots, Request>> => {
      // A cold request may have become complete during the disk restore.
      if (cached || (swr && persistence && this.hasUsableRequestData(handle.descriptor))) {
        // Cache-first still fetches explicitly invalidated fields.
        if (typeof mode === 'object' && this.isRequestFresh(handle.descriptor, mode.staleAfter)) {
          executionOptions.fetchAll = false;
        }
        const refresh =
          cached && persistence
            ? this.withPersistenceLifecycle(() =>
                abortable(persistence.ready, control?.signal),
              ).then(read)
            : read();
        remaining++;
        handle.revalidation = refresh.then(() => {
          if (this.hasFieldFailures) {
            this.checkFieldErrors(handle.descriptor);
          }
        });
        void handle.revalidation.then(settle, settle);
        return Promise.resolve(this.getRequestResultFromDescriptor(handle.descriptor));
      }
      return read().then(() => this.requestValue(handle.descriptor));
    };
    const execution =
      persistence && !cached
        ? this.withPersistenceLifecycle(() =>
            persistence.ready
              .then(() => {
                throwIfAborted(control?.signal);
                return mode === 'network-only'
                  ? undefined
                  : persistence.restoreRequest(handle.descriptor);
              })
              .then(execute),
          )
        : control?.signal.aborted
          ? Promise.reject(getAbortReason(control.signal))
          : execute();
    handle.start(
      abortable(execution, control?.signal).then((result) => {
        for (const key of [
          handle.descriptor.key,
          ...(this.controlledRequestKeys.get(handle.descriptor.key) ?? []),
        ]) {
          const requests = this.requests.get(key);
          for (const [mode, previous] of requests ?? []) {
            if (previous.status === 'rejected') {
              this.dropRequest(key, mode);
            }
          }
        }
        return result;
      }),
    );
    void handle.then(settle, settle);
  }

  private markRecordReferences(record: AnyRecord, markRecord: (entityId: EntityId) => void) {
    const seen = new Set<object>();

    const walk = (value: unknown) => {
      if (isNodeRef(value)) {
        markRecord(getNodeRefId(value));
        return;
      }

      if (!value || typeof value !== 'object') {
        return;
      }

      if (seen.has(value)) {
        return;
      }

      seen.add(value);

      if (Array.isArray(value)) {
        for (const item of value) {
          walk(item);
        }
        return;
      }

      for (const child of Object.values(value as AnyRecord)) {
        walk(child);
      }
    };

    walk(record);
  }

  private hasActiveOptimisticUpdates(): boolean {
    return this.store.hasOptimisticUpdates || this.pendingOptimisticMutations.size > 0;
  }

  private hasPendingRequests(): boolean {
    return this.pendingNetworkRequests > 0;
  }

  /** @internal */
  async withPersistenceLifecycle<T>(request: () => Promise<T>): Promise<T> {
    this.assertPersistenceActive();
    const signal = this.persistenceDisposal?.signal;
    let onDispose: (() => void) | undefined;
    try {
      const execution = request();
      const result = signal
        ? await Promise.race([
            execution,
            new Promise<never>((_, reject) => {
              onDispose = () => reject(new Error('fate: Persistence was disposed.'));
              signal.addEventListener('abort', onDispose, { once: true });
              if (signal.aborted) {
                onDispose();
              }
            }),
          ])
        : await execution;
      this.assertPersistenceActive();
      return result;
    } finally {
      if (onDispose) {
        signal?.removeEventListener('abort', onDispose);
      }
    }
  }

  async trackPendingRequest<T>(request: () => Promise<T>): Promise<T> {
    return this.withPersistenceLifecycle(async () => {
      if (this.persistence) {
        await this.persistence.ready;
      }
      this.assertPersistenceActive();
      this.pendingNetworkRequests += 1;
      try {
        return await this.withPersistenceLifecycle(request);
      } finally {
        this.pendingNetworkRequests -= 1;
        this.clearWriteVersionsIfIdle();
        this.persistenceRuntime?.changed();
      }
    });
  }

  private clearWriteVersionsIfIdle() {
    if (!this.pendingNetworkRequests && !this.pendingReads.size) {
      this.lastInvalidation = 0;
      this.writeVersions.clear();
      this.fieldWriteVersions.clear();
    }
  }

  private runPendingGarbageCollection() {
    if (this.gcPending && !this.hasActiveOptimisticUpdates()) {
      this.gc();
    }
  }

  private getRootType(name: string): string {
    const root = this.roots[name];
    if (!root) {
      throw new Error(`fate: Unknown root request '${name}'.`);
    }
    return root.type;
  }

  private createRequestDescriptor(request: Request, options?: RequestSelection): RequestDescriptor {
    const descriptor = createRequestDescriptor(request, (name) => this.getRootType(name), options);
    if (!this.transport.supportsFieldErrors) {
      for (const item of descriptor.items) {
        this.assertBoundaries(item.plan);
      }
    }
    return descriptor;
  }

  getRequestKey(request: Request, options?: RequestSelection): string {
    return this.createRequestDescriptor(request, options).key;
  }

  private missingForSelection(
    entityId: EntityId,
    paths: Iterable<string>,
    plan: SelectionPlan,
    dependencies?: Set<string>,
    revalidate = false,
  ): Set<string> {
    const { type } = parseEntityId(entityId);
    const rootType = type;
    const selection = expandRefetchSelection(
      this.types,
      type,
      this.clientState.definitions.size ? this.clientState.expand(type, paths, false, plan) : paths,
    );
    dependencies?.add(`entity:${entityId}`);
    if (!this.store.read(entityId)) {
      const missing = new Set(
        plan.hasTypeBranches
          ? [...selection].filter((path) => fieldAppliesTo(path.split('.')[0], type))
          : selection,
      );
      // Dependency-free computations still need an entity to read from.
      if (!missing.size && plan.paths.size) {
        missing.add('id');
      }
      return missing;
    }
    const missing = new Set<string>();
    // The same selected path is checked for every row of a relationship.
    const storageKeys = new Map<string, string>();
    const covered = (
      id: EntityId,
      parts: ReadonlyArray<string>,
      index: number,
      prefix: string,
    ): boolean => {
      dependencies?.add(`entity:${id}`);
      const record = this.store.read(id);
      if (!record) {
        return false;
      }
      const field = parts[index];
      const last = index === parts.length - 1;
      const type = id === entityId ? rootType : parseEntityId(id).type;
      if (plan.hasTypeBranches && !fieldAppliesTo(field, type)) {
        return true;
      }
      const path = prefix ? `${prefix}.${field}` : field;
      let storageKey = storageKeys.get(path);
      if (storageKey === undefined) {
        storageKey = getFieldKey(path, plan);
        storageKeys.set(path, storageKey);
      }
      if (
        revalidate &&
        this.store.hasStaleRecord(id) &&
        this.store.hasStalePath(
          id,
          last ? storageKey : getStoragePath(parts.slice(index).join('.'), plan, prefix),
        )
      ) {
        return false;
      }
      const value = Object.hasOwn(record, storageKey) ? record[storageKey] : undefined;
      if (this.hasFieldFailures && isFieldFailure(value)) {
        return true;
      }
      const relation = this.types.get(type)?.fields?.[schemaField(field)];
      if (
        relation &&
        typeof relation === 'object' &&
        ('type' in relation || 'listOf' in relation)
      ) {
        if (value === null) {
          return true;
        }
        if (isNodeRef(value)) {
          return last || covered(getNodeRefId(value), parts, index + 1, path);
        }
        if (Array.isArray(value) && 'listOf' in relation) {
          const args = plan.args.get(path);
          const key = getListKey(id, schemaField(field), args?.hash);
          dependencies?.add(`list:${key}`);
          const list = this.store.getListState(key);
          if (revalidate && list?.stale) {
            return false;
          }
          const { direction, hasCursorArg } = getPaginationArgsInfo(args?.value);
          let childrenCovered =
            !list ||
            (hasConnectionCursorCoverage(list, args?.value, direction) &&
              (!args?.ignoreKeys ||
                hasConnectionPageSize(list, args.value, direction, hasCursorArg)));
          if (!childrenCovered && !dependencies) {
            return false;
          }
          if (last) {
            return childrenCovered;
          }
          const children = list ? getListEntries(getListWindow(list, args?.value)) : value;
          for (const child of children) {
            const childId = list
              ? (child as { id: EntityId }).id
              : isNodeRef(child)
                ? getNodeRefId(child)
                : undefined;
            if (childId === undefined) {
              continue;
            }
            // Keep collecting dependencies even if an earlier child is missing.
            if (!covered(childId, parts, index + 1, path)) {
              if (!dependencies) {
                return false;
              }
              childrenCovered = false;
            }
          }
          return childrenCovered;
        }
      }
      return this.store.hasCoverage(
        id,
        last ? storageKey : getStoragePath(parts.slice(index).join('.'), plan, prefix),
      );
    };
    for (const path of selection) {
      if (!covered(entityId, splitPath(path), 0, '')) {
        missing.add(path);
      }
    }
    // Masked node views can leave only the connection arguments in this plan.
    // Its membership and boundary cursors still need to be covered.
    for (const [path, args] of plan.args) {
      if (path && args.ignoreKeys && !covered(entityId, splitPath(path), 0, '')) {
        missing.add(path);
      }
    }
    return missing;
  }

  private hasRootListData(
    item: ListRequestDescriptor,
    revalidate = false,
    onMissing?: MissingSelection,
  ): boolean {
    if (this.rootValues.has(`list:${item.listKey}`)) {
      return true;
    }
    const listState = this.store.getListState(item.listKey);
    if (!listState || (revalidate && listState.stale)) {
      return false;
    }

    if (!hasConnectionPageCoverage(listState, item.argsPayload)) {
      return false;
    }

    for (const { id } of getListEntries(
      getListWindow(listState, item.argsPayload, getRootListWindowKey(item)),
    )) {
      const missing = this.missingForSelection(
        id,
        item.plan.paths,
        item.plan,
        undefined,
        revalidate,
      );
      if (missing.size > 0) {
        onMissing?.(id, missing);
        return false;
      }
    }

    return true;
  }

  private readRequestKey(request: RequestDescriptor, maxAge?: number) {
    return `${this.requestInvalidation(request)}:${maxAge ?? ''}:${getReadKey(request)}`;
  }

  private settleObserved(
    request: RequestDescriptor,
    signal: AbortSignal | undefined,
    outcome: { error?: unknown },
  ) {
    const group = this.requestListenerGroups.get(request.key);
    if (!group || signal?.aborted) {
      return;
    }
    for (const { observation } of group.listeners) {
      if (observation?.options.onSettled && !observation.options.signal?.aborted) {
        observation.options.onSettled(outcome);
        break;
      }
    }
    this.schedulePoll(group, true);
  }

  private executeRequest(
    request: RequestDescriptor,
    options: { fetchAll?: boolean; persist?: { maxAge: number }; signal?: AbortSignal } = {},
  ) {
    const key = this.readRequestKey(request, options.persist?.maxAge);
    const fullKey = key + ':full';
    const run = (readKey: string) => {
      const owner = this.readRequests.metadata(readKey);
      const sources =
        owner ??
        (request.items.length === 1 ? request.items[0].plan : new Map<string, SelectionPlan>());
      let pending = this.readRequests.run(
        readKey,
        (signal) => {
          const work = this.executeRequestWork(
            request,
            options,
            signal,
            'get' in sources ? sources : undefined,
          );
          return work.then(
            (key) => {
              if (key !== undefined) {
                this.settleObserved(request, signal, {});
              }
              return key;
            },
            (error) => {
              this.settleObserved(request, signal, { error });
              throw error;
            },
          );
        },
        options.signal,
        sources,
      );
      if (owner || 'get' in sources) {
        for (const item of request.items) {
          if (item.plan.boundaries) {
            const source = 'get' in sources ? sources.get(item.name) : sources;
            if (source && source !== item.plan) {
              pending = this.shareBoundaries(pending, source, item.plan);
            }
          }
        }
      }
      // Readers with different error boundaries share a fetch but have
      // separate result keys. Only a complete fetch renews either selection.
      if (owner) {
        return pending.then((fetchedKey) => {
          if (fetchedKey !== undefined && fetchedKey !== request.key) {
            this.requestHandles(request.key).fetchedAt = this.requests.get(fetchedKey)?.fetchedAt;
            this.persistenceRuntime?.fetched(request, options.persist);
          }
          return fetchedKey;
        });
      }
      return pending;
    };
    if (options.fetchAll) {
      return run(fullKey);
    }
    if (!this.readRequests.has(fullKey) || this.hasRequestData(request, 'refresh')) {
      return run(key);
    }
    // Join with this reader's boundaries. After the full read, retry only
    // missing data and account for invalidations that arrived while waiting.
    const retry = () => run(this.readRequestKey(request, options.persist?.maxAge));
    return run(fullKey).then(retry, retry);
  }

  private async executeRequestWork(
    request: RequestDescriptor,
    options: { fetchAll?: boolean; persist?: { maxAge: number } } = {},
    signal?: AbortSignal,
    sources?: Map<string, SelectionPlan>,
  ) {
    const generation = this.writeGeneration;
    const fetchAll = options.fetchAll ?? false;
    type GroupKey = string;
    const groups = new Map<
      GroupKey,
      {
        fields: ReadonlySet<string>;
        ids: Array<string | number>;
        plan: SelectionPlan;
        type: string;
      }
    >();

    const promises: Array<Promise<void>> = [];
    const fetchedItems: Array<RequestDescriptor['items'][number]> = [];
    let argumentGroups = 0;
    let fetchedAll = true;
    for (const item of request.items) {
      if (item.kind === 'node' || item.kind === 'nodes') {
        const fields = item.plan.paths;
        const groupKey = request.items.length === 1 ? item.type : selectionKey(item);
        let group = groups.get(groupKey);
        if (!group) {
          group = { fields, ids: [], plan: item.plan, type: item.type };
          groups.set(groupKey, group);
          if (item.argsKey !== undefined) {
            argumentGroups++;
          }
        }

        // Every item in a by-ID batch shares the first plan for recovery.
        sources?.set(item.name, group.plan);
        const fetchedIds: Array<string | number> = [];
        for (const raw of item.ids) {
          const entityId = toEntityId(item.type, raw);
          if (
            fetchAll ||
            (this.missingForSelection(entityId, fields, item.plan, undefined, true).size > 0 &&
              !this.isMissingById(entityId, raw))
          ) {
            group.ids.push(raw);
            fetchedIds.push(raw);
          }
        }
        if (fetchedIds.length) {
          fetchedItems.push({ ...item, ids: fetchedIds });
        }
        fetchedAll &&= fetchedIds.length === item.ids.length;
      } else {
        sources?.set(item.name, item.plan);
        if (item.kind === 'value') {
          if (fetchAll || !this.rootValues.has(item.queryKey)) {
            promises.push(this.fetchValue(item, signal));
            fetchedItems.push(item);
          } else {
            fetchedAll = false;
          }
          continue;
        }

        if (item.kind === 'query') {
          const local = this.resolveClientQuery(item);
          if (local?.error) {
            throw local.error.value;
          }
          const key = item.queryKey;
          const entityId = local ? local.id : this.rootRequests.get(key);
          const hasResult = local !== undefined || this.rootRequests.has(key);
          const missing =
            !fetchAll && hasResult && entityId
              ? this.missingForSelection(entityId, item.plan.paths, item.plan, undefined, true)
              : item.plan.paths;

          if (fetchAll || !hasResult || (entityId && missing.size > 0)) {
            promises.push(this.fetchQueryAndNormalize(item, signal, fetchAll));
            fetchedItems.push(item);
          } else {
            fetchedAll = false;
          }
        }

        if (item.kind !== 'list') {
          continue;
        }

        if (!fetchAll && this.hasRootListData(item, true)) {
          fetchedAll = false;
          continue;
        }
        promises.push(this.fetchListAndNormalize(item, signal, fetchAll));
        fetchedItems.push(item);
      }
    }

    // Argument variants from one request can fill overlapping windows on the same entity.
    const batch =
      argumentGroups > 1
        ? { generation: ++this.writeGeneration, normalization: createNormalizationContext() }
        : undefined;
    await Promise.all([
      ...promises,
      ...Array.from(groups.values()).map((group) =>
        group.ids.length
          ? this.fetchByIdAndNormalize(
              group.type,
              group.ids,
              group.fields,
              group.plan,
              null,
              signal,
              group.plan.args.size ? batch : undefined,
              fetchAll,
            )
          : Promise.resolve(),
      ),
    ]);
    if (this.requestInvalidation(request, generation) > generation) {
      return;
    }
    const complete = fetchedAll && fetchedItems.length > 0;
    if (complete) {
      this.requestHandles(request.key).fetchedAt = Date.now();
    }
    const persistence = this.persistenceRuntime;
    if (persistence) {
      if (fetchedItems.length) {
        // Only a successful fetch can renew the data it actually requested.
        persistence.fetched(
          fetchedAll
            ? request
            : {
                items: fetchedItems,
                key: `partial:${JSON.stringify([
                  request.key,
                  fetchedItems.map((item) => [item.name, 'ids' in item ? item.ids : null]),
                ])}`,
              },
          options.persist,
        );
      }
      if (!fetchedItems.length || !fetchedAll) {
        persistence.used(request, options.persist);
      }
    }
    return complete ? request.key : undefined;
  }

  private hasRequestData(request: RequestDescriptor, mode: CoverageMode = 'read'): boolean {
    // Equivalent active readers share coverage only for this store revision.
    request = this.requestListenerGroups.get(request.key)?.descriptor ?? request;
    const cached = this.requestCoverage.get(request);
    if (
      !this.store.isRebasing &&
      cached?.revision === this.requestRevision &&
      cached.mode === mode
    ) {
      return cached.complete;
    }
    const complete = this.checkRequestData(request.items, mode);
    if (!this.store.isRebasing) {
      this.requestCoverage.set(request, { complete, mode, revision: this.requestRevision });
    }
    return complete;
  }

  private markMissingById(id: EntityId, raw: string | number) {
    const misses = (this.missingIds ??= new Map());
    const variants = misses.get(id) ?? new Set<string | number>();
    misses.set(id, variants.add(raw));
  }

  private isMissingById(id: EntityId, raw: string | number) {
    return this.missingIds?.get(id)?.has(raw) && !this.store.read(id);
  }

  // Only a failed hydration read needs details. Report the first incomplete
  // record per root, even when the page asks for a large list.
  private hydrationRequestError(request: RequestDescriptor) {
    const details: Array<string> = [];
    for (const item of request.items) {
      let reason = item.kind === 'list' ? 'missing list or page' : 'missing result';
      const complete = this.checkRequestData([item], 'read', (id, fields) => {
        reason = this.store.read(id)
          ? `${id} is missing ${[...fields].join(', ')}`
          : `missing record ${id}`;
      });
      if (!complete) {
        const args = 'argsPayload' in item && item.argsPayload;
        const label = args ? `${item.name}(${Object.keys(args).join(', ')})` : item.name;
        details.push(`- ${label} — ${reason}`);
      }
    }
    return new Error(
      [
        'fate: The server hydration snapshot is missing data for this request.',
        ...details,
        'Make sure the server prefetch includes the roots, arguments and fields the page requests.',
      ].join('\n'),
    );
  }

  private checkRequestData(
    items: RequestDescriptor['items'],
    mode: CoverageMode,
    onMissing?: MissingSelection,
  ): boolean {
    const revalidate = mode !== 'read';
    const acceptMiss = mode === 'cache-first' || this.isHydrationReader;
    for (const item of items) {
      if (item.kind === 'node' || item.kind === 'nodes') {
        const fields = item.plan.paths;
        for (const raw of item.ids) {
          const entityId = toEntityId(item.type, raw);
          const missing = this.missingForSelection(
            entityId,
            fields,
            item.plan,
            undefined,
            revalidate,
          );
          // A miss skips a new fetch, but still waits for a matching refresh in flight.
          if (missing.size > 0 && !(acceptMiss && this.isMissingById(entityId, raw))) {
            onMissing?.(entityId, missing);
            return false;
          }
        }
        continue;
      }

      if (item.kind === 'query') {
        const local = this.resolveClientQuery(item);
        if (local?.error) {
          return false;
        }
        const key = item.queryKey;
        const entityId = local ? local.id : this.rootRequests.get(key);
        const hasResult = local !== undefined || this.rootRequests.has(key);
        const missing =
          hasResult && entityId
            ? this.missingForSelection(entityId, item.plan.paths, item.plan, undefined, revalidate)
            : item.plan.paths;
        if (!hasResult || (entityId && missing.size > 0)) {
          if (entityId) {
            onMissing?.(entityId, missing);
          }
          return false;
        }
        continue;
      }

      if (item.kind === 'value') {
        if (!this.rootValues.has(item.queryKey)) {
          return false;
        }
        continue;
      }

      if (item.kind !== 'list') {
        continue;
      }

      if (!this.hasRootListData(item, revalidate, onMissing)) {
        return false;
      }
    }
    return true;
  }

  getRequestResult<R extends Request>(
    request: R,
    options?: RequestSelection,
  ): RequestResult<Roots, R> {
    return this.getRequestResultFromDescriptor(
      this.createRequestDescriptor(request, options),
    ) as RequestResult<Roots, R>;
  }

  private getRequestResultFromDescriptor(
    request: RequestDescriptor,
    cache: FateClient<Roots, Mutations> = this,
  ): RequestResult<Roots, Request> {
    const previous = cache.requestResults.get(request);
    let result: AnyRecord = previous ?? {};
    for (const item of request.items) {
      const value = this.getRequestItemResult(item, cache);
      if (!previous || !Object.is(previous[item.name], value)) {
        if (result === previous) {
          result = { ...previous };
        }
        result[item.name] = value;
      }
    }
    if (result !== previous) {
      cache.requestResults.set(request, result);
    }
    return result as RequestResult<Roots, Request>;
  }

  private getRequestItemResult(item: RequestItemDescriptor, cache: FateClient<Roots, Mutations>) {
    if (item.kind === 'node') {
      return this.stableRefWithViewNames(item.type, item.ids[0], item.refViewNames);
    }
    if (item.kind === 'query') {
      const local = this.resolveClientQuery(item);
      if (
        local?.error &&
        (!this.persistence || this.persistence.getSnapshot().status === 'ready')
      ) {
        throw local.error.value;
      }
      const entityId = local ? local.id : this.rootRequests.get(item.queryKey);
      if (!entityId || !this.store.read(entityId)) {
        return null;
      }
      const { id, type } = parseEntityId(entityId);
      return this.stableRefWithViewNames(type, id, item.refViewNames);
    }
    if (item.kind === 'value') {
      const source = this.rootValues.get(item.queryKey);
      if (!item.plan.boundaries && !this.hasFieldFailures) {
        return source;
      }
      const cached = cache.requestItemResults.get(item);
      if (cached && Object.is(cached.source, source)) {
        return cached.value;
      }
      if (!item.plan.boundaries) {
        const error = findFieldFailure(source);
        if (error) {
          throw error;
        }
      }
      const value = projectFields(source, item.plan);
      cache.requestItemResults.set(item, { source, value });
      return value;
    }
    if (item.kind === 'list' && this.rootValues.has(`list:${item.listKey}`)) {
      return null;
    }

    const listState =
      item.kind === 'list'
        ? getListWindow(
            this.store.getListState(item.listKey),
            item.argsPayload,
            getRootListWindowKey(item),
          )
        : undefined;
    // These containers depend only on immutable descriptor IDs or normalized list
    // state. Entity field changes are observed by views through their stable refs.
    const source =
      item.kind === 'nodes'
        ? item.ids
        : item.plan.boundaries?.has('*')
          ? this.requestRevision
          : listState;
    const cached = cache.requestItemResults.get(item);
    if (cached && Object.is(cached.source, source)) {
      return cached.value;
    }

    let value: unknown;
    if (item.kind === 'nodes') {
      value = item.ids.map((id) => this.stableRefWithViewNames(item.type, id, item.refViewNames));
    } else if (item.kind === 'list') {
      const entries = getListEntries(listState);
      const rowPlan =
        item.plan.boundaries?.has('*') && this.clientState.fieldErrorPlan(item.type, item.plan);
      const nodes = entries.map(({ id }) => {
        const { id: rawId, type } = parseEntityId(id);
        const ref = this.stableRefWithViewNames(type, rawId, item.nodeRefViewNames);
        return rowPlan ? this.listNodeResult(id, ref, rowPlan, item.viewSignature) : ref;
      });
      if (item.hasItems) {
        const connection: AnyRecord = {
          items: nodes.map((node, index) => ({ cursor: entries[index]?.cursor, node })),
          pagination: listState?.pagination,
        };
        const metadata: ConnectionMetadata = {
          args: item.argsPayload,
          field: item.procedure,
          key: item.listKey,
          live: item.plan.live.get(''),
          owner: item.name,
          procedure: item.procedure,
          root: true,
          type: item.type,
          windowKey: getRootListWindowKey(item),
        };
        value = this.exposeListTarget(connection, metadata);
      } else {
        value = this.exposeListTarget(nodes, {
          args: item.argsPayload,
          field: item.procedure,
          key: item.listKey,
          owner: item.name,
          procedure: item.procedure,
          root: true,
          type: item.type,
          windowKey: getRootListWindowKey(item),
        });
      }
    }
    cache.requestItemResults.set(item, { source, value });
    return value;
  }

  private readonly entityRefetches = new SharedReads<EntityFetchResult, string, SelectionPlan>();
  private readonly scalarEntityReads = new SharedReads<void, ScalarEntityRead>();
  private readonly scalarEntityReadsById = new Map<EntityId, Set<ScalarEntityRead>>();

  private async fetchEntities(
    type: string,
    ids: Array<string | number>,
    select: Iterable<string>,
    generation: number,
    signal?: AbortSignal,
    plan?: SelectionPlan,
    scopedArgs?: SelectionArgs,
  ): Promise<Array<EntityFetchResult>> {
    const config = this.getTypeConfig(type);
    const selection = this.remoteSelection(type, select, plan);
    const fieldArgs = this.clientState.remoteArgs(
      type,
      scopedArgs ?? resolvedArgsFromPlan(plan),
      plan,
    );
    if (!config.refetch) {
      const context = normalizationReadContext(this.transport, signal ? { signal } : undefined);
      let records: Array<unknown>;
      try {
        records = await abortable(
          this.dispatch.fetchById(type, ids, selection, fieldArgs, ...(context ? [context] : [])),
          signal,
        );
      } catch (error) {
        records = this.recoverResponse(error, plan, type);
      }
      return records.map((record) => ({ generation, record }));
    }
    const recipe = config.refetch;
    if (!this.transport.fetchQuery) {
      throw new Error(`fate: Refetching '${type}' requires transport.fetchQuery.`);
    }
    const signature = keyPart(fieldArgs && hashArgs(fieldArgs)) + keyParts([...selection].sort());
    return Promise.all(
      ids.map(async (id) => {
        const entityId = toEntityId(type, id);
        const locator = resolveRefetchArgs(
          recipe,
          {
            ...this.clientState.savedReferences.get(entityId)?.record,
            ...this.store.readConfirmed(entityId)?.record,
          },
          type,
        );
        const key =
          keyPart(entityId) + keyPart(recipe.root) + keyPart(hashArgs(locator)) + signature;
        const owner = plan?.boundaries && this.entityRefetches.metadata(key);
        const pending = this.entityRefetches.run(
          key,
          async (signal) => {
            let record: unknown;
            try {
              record = await abortable(
                this.dispatch.fetchQuery!(
                  recipe.root,
                  selection,
                  locator,
                  normalizationReadContext(this.transport, {
                    refetch: type,
                    selectionArgs: fieldArgs,
                    signal,
                  }),
                ),
                signal,
              );
            } catch (error) {
              record = this.recoverResponse(error, plan, type);
            }
            throwIfAborted(signal);
            this.assertPersistenceActive();
            if (record == null) {
              throw new FateRequestError(
                'NOT_FOUND',
                `fate: Refetch query '${recipe.root}' did not find '${entityId}'. Refresh its parent query to recover the locator.`,
              );
            }
            if (
              !isRecord(record) ||
              (record.__typename != null && record.__typename !== type) ||
              toEntityId(type, normalizationId(config, record, normalizationInput(record))) !==
                entityId
            ) {
              throw new Error(
                `fate: Refetch query '${recipe.root}' returned a different entity for '${entityId}'.`,
              );
            }
            return { generation, record };
          },
          signal,
          plan,
        );
        return owner && plan ? this.shareBoundaries(pending, owner, plan) : pending;
      }),
    );
  }

  private getScalarRead(
    type: string,
    ids: Array<string | number>,
    select: ReadonlySet<string>,
    plan: SelectionPlan,
  ) {
    const config = this.getTypeConfig(type);
    if (!ids.length || !select.size || config.refetch || config.possibleTypes) {
      return undefined;
    }
    const fields = new Set<string>();
    for (const path of select) {
      const field = config.fields?.[schemaField(path)];
      // Generated native clients only describe relations. Unconfigured leaf
      // fields are stored directly on the normalized record.
      if (path.includes('.') || (field && field !== 'scalar')) {
        return undefined;
      }
      fields.add(getStoragePath(path, plan));
    }
    return { fields, ids: new Set(ids) };
  }

  private async loadClientEdges(
    ids: Iterable<EntityId>,
    paths: Iterable<string>,
    plan?: SelectionPlan,
    signal?: AbortSignal,
    fetchAll = false,
  ) {
    if (!this.clientState.definitions.size) {
      return;
    }
    const tasks: Array<Promise<unknown>> = [];
    const walk = (owner: EntityId, segments: Array<string>, prefix: string) => {
      const [segment, ...tail] = segments;
      if (!tail.length) {
        return;
      }
      const { type } = parseEntityId(owner);
      if (!fieldAppliesTo(segment, type)) {
        return;
      }
      const field = schemaField(segment);
      const path = prefix ? `${prefix}.${segment}` : segment;
      const value = this.store.read(owner)?.[getFieldKey(path, plan)];
      const refs = Array.isArray(value) ? value.filter(isNodeRef) : isNodeRef(value) ? [value] : [];
      for (const ref of refs) {
        const childId = getNodeRefId(ref);
        if (this.clientState.isLocalField(type, field)) {
          const child = parseEntityId(childId);
          const record = this.store.read(childId);
          const rawId =
            (record && this.getTypeConfig(child.type).getId(record)) ??
            this.clientState.savedReferences.get(childId)?.id ??
            record?.id;
          // A client edge starts a new wire selection at the child. Keep
          // boundaries below the edge and rebase any enclosing boundary.
          const boundaries = plan?.boundaries && new Map<string, BoundaryMode>();
          if (boundaries && plan?.boundaries) {
            const enclosing = boundaryFor(path, plan.boundaries);
            if (enclosing) {
              boundaries.set('*', plan.boundaries.get(enclosing)!);
            }
            for (const [key, mode] of plan.boundaries) {
              if (key.startsWith(path + '.')) {
                boundaries.set(key.slice(path.length + 1), mode);
              }
            }
          }
          const childPlan: SelectionPlan = {
            ...plan,
            args: new Map(
              Array.from(plan?.args ?? []).flatMap(([key, value]) =>
                key.startsWith(`${path}.`) ? [[key.slice(path.length + 1), value] as const] : [],
              ),
            ),
            boundaries: boundaries?.size ? boundaries : undefined,
            live: new Map(),
            paths: new Set([tail.join('.')]),
          };
          if (
            fetchAll ||
            this.missingForSelection(childId, childPlan.paths, childPlan, undefined, true).size
          ) {
            const id = typeof rawId === 'string' || typeof rawId === 'number' ? rawId : child.id;
            tasks.push(
              fetchAll
                ? this.fetchByIdAndNormalize(
                    child.type,
                    [id],
                    childPlan.paths,
                    childPlan,
                    null,
                    signal,
                    undefined,
                    true,
                  )
                : this.fetchMissingFields(child.type, id, childPlan.paths, childPlan, signal, true),
            );
          }
        } else {
          walk(childId, tail, path);
        }
      }
    };
    for (const id of ids) {
      for (const path of this.clientState.expand(parseEntityId(id).type, paths, false, plan)) {
        walk(id, path.split('.'), '');
      }
    }
    await Promise.all(tasks);
  }

  private async fetchMissingFields(
    type: string,
    id: string | number,
    select: ReadonlySet<string>,
    plan: SelectionPlan,
    signal?: AbortSignal,
    revalidate = false,
  ) {
    const entityId = toEntityId(type, id);
    if (this.hasClientState() && !this.isClientOwnedType(type) && this.store.read(entityId)) {
      // An existing parent may already cover every server field in the view.
      // Resolve client relationships first, including on query-only types.
      await this.loadClientEdges([entityId], select, plan, signal);
      select = this.missingForSelection(entityId, select, plan, undefined, revalidate);
      if (!select.size) {
        return;
      }
    }
    await this.fetchByIdAndNormalize(type, [id], select, plan, null, signal);
  }

  private async fetchByIdAndNormalize(
    type: string,
    ids: Array<string | number>,
    select: ReadonlySet<string>,
    plan?: SelectionPlan,
    prefix: string | null = null,
    signal?: AbortSignal,
    batch?: { generation: number; normalization: NormalizationContext },
    fetchAll = false,
  ) {
    if (this.clientState.localTypes.has(type)) {
      for (const id of ids) {
        if (!this.store.read(toEntityId(type, id))) {
          throw new FateRequestError('NOT_FOUND', `fate: Missing client record '${type}:${id}'.`);
        }
      }
      await this.loadClientEdges(
        ids.map((id) => toEntityId(type, id)),
        select,
        plan,
        signal,
        fetchAll,
      );
      return;
    }
    const fetch = async (
      sharedSignal?: AbortSignal,
      generation = batch?.generation ?? ++this.writeGeneration,
    ) => {
      await this.trackPendingRequest(async () => {
        const records = await this.fetchEntities(type, ids, select, generation, sharedSignal, plan);
        throwIfAborted(sharedSignal);
        this.assertPersistenceActive();
        const normalization = batch?.normalization ?? createNormalizationContext();
        // Expose the confirmed base once for the entire response. Rebasing each
        // root separately replays every pending mutation for every returned ID.
        const entityIds = this.store.update(() =>
          records.map(({ generation, record }) =>
            this.withResponseWrite(generation, () =>
              this.writeEntity(
                type,
                record as AnyRecord,
                select,
                plan,
                prefix,
                undefined,
                normalization,
              ),
            ),
          ),
        );
        await this.loadClientEdges(entityIds, select, plan, sharedSignal, fetchAll);
        if (entityIds.length < ids.length) {
          throwIfAborted(sharedSignal);
          // Check the normalized base only for short responses. An optimistic
          // deletion must not turn a partially loaded record into a miss.
          for (const raw of ids) {
            const id = toEntityId(type, raw);
            if (!this.store.confirmedRecord(id) && this.acceptWrite(`record:${id}`, generation)) {
              this.markMissingById(id, raw);
            }
          }
          this.requestRevision++;
        }
      });
    };
    const read = plan && !prefix ? this.getScalarRead(type, ids, select, plan) : undefined;
    if (!plan || !read) {
      return fetch(signal);
    }

    const firstId = toEntityId(type, ids[0]);
    for (const candidate of this.scalarEntityReadsById.get(firstId) ?? []) {
      if (
        read.ids.isSubsetOf(candidate.ids) &&
        read.fields.isSubsetOf(candidate.fields) &&
        ids.every((id) => {
          const entityId = toEntityId(type, id);
          if ((this.writeVersions.get(`record:${entityId}`) ?? 0) > candidate.generation) {
            return false;
          }
          const versions = this.fieldWriteVersions.get(entityId);
          return (
            !versions ||
            [...read.fields].every((field) => (versions.get(field) ?? 0) <= candidate.generation)
          );
        })
      ) {
        const pending = this.scalarEntityReads.join(candidate, signal);
        if (pending) {
          const work = plan.boundaries
            ? this.shareBoundaries(pending, candidate.plan, plan)
            : pending;
          const completed = await work.then(
            () => true,
            () => false,
          );
          throwIfAborted(signal);
          if (
            completed &&
            [...read.ids].every((raw) => {
              const id = toEntityId(type, raw);
              // A narrower selection still gets its own attempt after joining a wider read.
              return (
                !this.missingForSelection(id, select, plan, undefined, true).size ||
                (read.fields.size === candidate.fields.size && this.isMissingById(id, raw))
              );
            })
          ) {
            return;
          }
          break;
        }
      }
    }

    const pendingRead = { ...read, generation: ++this.writeGeneration, plan };
    const entityIds = ids.map((id) => toEntityId(type, id));
    return this.scalarEntityReads.run(
      pendingRead,
      async (sharedSignal) => {
        for (const id of entityIds) {
          let reads = this.scalarEntityReadsById.get(id);
          if (!reads) {
            reads = new Set();
            this.scalarEntityReadsById.set(id, reads);
          }
          reads.add(pendingRead);
        }
        try {
          await fetch(sharedSignal, pendingRead.generation);
        } finally {
          for (const id of entityIds) {
            const reads = this.scalarEntityReadsById.get(id);
            reads?.delete(pendingRead);
            if (reads?.size === 0) {
              this.scalarEntityReadsById.delete(id);
            }
          }
        }
      },
      signal,
    );
  }

  private async fetchQueryAndNormalize(
    item: QueryRequestDescriptor,
    signal?: AbortSignal,
    fetchAll = false,
  ) {
    const localRoot = this.clientState.roots.get(item.procedure);
    if (localRoot) {
      if (!('id' in localRoot)) {
        const result = this.resolveClientQuery(item)!;
        if (result.error) {
          throw result.error.value;
        }
        if (result.id) {
          await this.loadClientEdges([result.id], item.plan.paths, item.plan, signal, fetchAll);
        }
        return;
      }
      this.rootRequests.set(item.queryKey, toEntityId(localRoot.type, localRoot.id));
      this.restoredRoots.delete(`request:${item.queryKey}`);
      await this.fetchByIdAndNormalize(
        item.type,
        [localRoot.id],
        item.plan.paths,
        item.plan,
        null,
        signal,
        undefined,
        fetchAll,
      );
      return;
    }
    if (!this.transport.fetchQuery) {
      throw new Error(
        `fate: transport does not support queries. Please add support for 'fetchQuery' in your transport for '${item.name}'.`,
      );
    }

    const generation = ++this.writeGeneration;
    const { context, selection } = this.prepareRead(item.type, item.plan, signal);
    await this.trackPendingRequest(async () => {
      let record: unknown;
      try {
        record = await abortable(
          this.dispatch.fetchQuery!(
            item.procedure,
            selection,
            item.argsPayload,
            ...(context ? [context] : []),
          ),
          signal,
        );
      } catch (error) {
        record = this.recoverResponse(error, item.plan, item.type);
      }
      throwIfAborted(signal);
      this.assertPersistenceActive();
      const acceptRoot = () => {
        const previous = this.rootRequests.get(item.queryKey);
        return (
          (!previous ||
            (this.writeVersions.get(`invalidate:entity:${previous}`) ?? 0) <= generation) &&
          this.acceptWrite(`root:${item.queryKey}`, generation)
        );
      };
      if (!record || typeof record !== 'object') {
        if (acceptRoot()) {
          this.rootRequests.set(item.queryKey, null);
          this.restoredRoots.delete(`request:${item.queryKey}`);
        }
        return;
      }

      const entityId = this.withResponseWrite(generation, () =>
        this.writeEntity(item.type, record as AnyRecord, item.plan.paths, item.plan),
      );
      if (acceptRoot()) {
        this.rootRequests.set(item.queryKey, entityId);
        this.restoredRoots.delete(`request:${item.queryKey}`);
      }
      await this.loadClientEdges([entityId], item.plan.paths, item.plan, signal, fetchAll);
    });
  }

  private async fetchValue(item: ValueRequestDescriptor, signal?: AbortSignal) {
    if (!this.transport.fetchQuery) {
      throw new Error(`fate: transport does not support value queries for '${item.name}'.`);
    }
    const generation = ++this.writeGeneration;
    await this.trackPendingRequest(async () => {
      const { context, selection } = this.prepareRead(item.type, item.plan, signal, true);
      let value: unknown;
      try {
        value = await abortable(
          this.dispatch.fetchQuery!(
            item.procedure,
            selection,
            item.argsPayload,
            ...(context ? [context] : []),
          ),
          signal,
        );
      } catch (error) {
        value = this.recoverResponse(error, item.plan, item.type);
      }
      throwIfAborted(signal);
      this.assertPersistenceActive();
      if (this.acceptWrite(`root:${item.queryKey}`, generation)) {
        this.rootValues.set(item.queryKey, value);
        this.restoredRoots.delete(`value:${item.queryKey}`);
      }
    });
  }

  private async fetchListAndNormalize(
    item: ListRequestDescriptor,
    signal?: AbortSignal,
    fetchAll = false,
  ) {
    if (!this.transport.fetchList) {
      throw new Error(
        `fate: 'transport.fetchList' is not configured but request includes a list for key '${item.name}'.`,
      );
    }

    const generation = ++this.writeGeneration;
    const { context, selection } = this.prepareRead(item.type, item.plan, signal);
    await this.trackPendingRequest(async () => {
      let connection: Awaited<ReturnType<NonNullable<Transport['fetchList']>>>;
      try {
        connection = await abortable(
          this.dispatch.fetchList!(
            item.procedure,
            selection,
            item.argsPayload,
            ...(context ? [context] : []),
          ),
          signal,
        );
      } catch (error) {
        connection = this.recoverResponse(error, item.plan, item.type);
      }
      throwIfAborted(signal);
      this.assertPersistenceActive();
      const acceptList = this.acceptWrite(`list:${item.listKey}`, generation);
      if (connection === null) {
        const stale = this.store.getListState(item.listKey)?.stale;
        if (acceptList && !(stale && getPaginationArgsInfo(item.argsPayload).hasCursorArg)) {
          this.rootValues.set(`list:${item.listKey}`, null);
          this.restoredRoots.delete(`value:list:${item.listKey}`);
          if (stale) {
            this.withWriteGeneration(generation, () =>
              this.store.restoreList(item.listKey, undefined),
            );
          }
        }
        return;
      }
      if (acceptList) {
        this.rootValues.delete(`list:${item.listKey}`);
      }
      const { items, pagination } = connection;
      const input = normalizationInput(connection);
      const ids: Array<EntityId> = [];
      this.withResponseWrite(generation, () =>
        this.store.update(() => {
          const normalization = createNormalizationContext();
          const cursors: Array<string | undefined> = [];
          for (const entry of items) {
            const id = this.writeEntity(
              item.type,
              entry.node as AnyRecord,
              item.plan.paths,
              item.plan,
              null,
              undefined,
              normalization,
              input,
            );
            if (!this.store.read(id) || !this.canReferenceEntity(id, entry.node as AnyRecord)) {
              continue;
            }
            ids.push(id);
            cursors.push(entry.cursor);
          }
          if (!acceptList) {
            return;
          }
          if (!filterConnectionArgs(item.argsPayload)) {
            this.registerRootList(item.type, item.listKey);
          }

          const previous = this.store.getListState(item.listKey);
          this.store.setList(
            item.listKey,
            this.mergeListState(previous, ids, cursors, pagination, {
              ...getPaginationMergeInfo(item.argsPayload),
              refreshStale: true,
              replace: true,
            }),
          );
        }),
      );
      await this.loadClientEdges(ids, item.plan.paths, item.plan, signal, fetchAll);
    });
  }

  private normalizeEmbedded(
    value: unknown,
    previous: unknown,
    selection: SelectionTree,
    plan: SelectionPlan | undefined,
    prefix: string,
    storagePrefix: string,
    replacedPaths: Set<string>,
    preserveSiblings = true,
    input?: NormalizationInput,
    acceptPath?: (path: string, replace: boolean, stamp?: boolean) => boolean,
  ): unknown {
    if (input && input.connection(value) !== value) {
      return this.normalizeEmbedded(
        input.materialize(value),
        previous,
        selection,
        plan,
        prefix,
        storagePrefix,
        replacedPaths,
        preserveSiblings,
        undefined,
        acceptPath,
      );
    }
    if (isFieldFailure(value)) {
      this.hasFieldFailures = true;
    }
    if (selection.size === 0 || isFieldFailure(value)) {
      if (acceptPath && !acceptPath(storagePrefix, true)) {
        return previous;
      }
      if (isRecord(previous) || Array.isArray(previous)) {
        replacedPaths.add(storagePrefix);
      }
      return reuseNormalizedField(input ? input.materialize(value) : value, previous);
    }
    if (Array.isArray(value)) {
      if (acceptPath && !acceptPath(storagePrefix, true)) {
        return previous;
      }
      replacedPaths.add(storagePrefix);
      const existing = Array.isArray(previous) ? previous : undefined;
      // An array position is not an identity: replace each element's returned shape.
      const items = value.map((item, index) =>
        this.normalizeEmbedded(
          item,
          existing?.[index],
          selection,
          plan,
          prefix,
          storagePrefix,
          replacedPaths,
          false,
          input,
        ),
      );
      return reuseNormalizedField(items, existing);
    }
    if (!isRecord(value)) {
      if (acceptPath && !acceptPath(storagePrefix, true)) {
        return previous;
      }
      if (isRecord(previous) || Array.isArray(previous)) {
        replacedPaths.add(storagePrefix);
      }
      return reuseNormalizedField(input ? input.materialize(value) : value, previous);
    }
    if (acceptPath && !acceptPath(storagePrefix, false, false)) {
      return previous;
    }
    const existing = isRecord(previous) && !isFieldFailure(previous) ? previous : undefined;
    if (!existing) {
      replacedPaths.add(storagePrefix);
    }
    const result: AnyRecord = preserveSiblings ? { ...existing } : {};
    const keys = input ? input.keys(value) : Object.keys(value);
    const returned = keys.length;
    for (const key of selection.keys()) {
      if (!(input ? input.has(value, key) : Object.hasOwn(value, key))) {
        keys.push(key);
      }
    }
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      const path = `${prefix}.${key}`;
      const storageKey = getFieldKey(path, plan);
      const normalized = this.normalizeEmbedded(
        input
          ? index < returned
            ? input.get(value, key)
            : undefined
          : Object.hasOwn(value, key)
            ? value[key]
            : undefined,
        existing && Object.hasOwn(existing, storageKey) ? existing[storageKey] : undefined,
        selection.get(key) ?? emptySelectionTree,
        plan,
        path,
        `${storagePrefix}.${storageKey}`,
        replacedPaths,
        preserveSiblings,
        input?.child(value, key),
        acceptPath,
      );
      setRecordValue(result, storageKey, normalized);
    }
    return existing &&
      Object.keys(result).length === Object.keys(existing).length &&
      Object.keys(result).every((key) => Object.is(result[key], existing[key]))
      ? existing
      : result;
  }

  private writeEntity(
    type: string,
    record: AnyRecord,
    select: ReadonlySet<string>,
    plan?: SelectionPlan,
    pathPrefix: string | null = null,
    insert?: InsertPosition,
    normalization: NormalizationContext = createNormalizationContext(),
    input = normalizationInput(record),
    knownId?: string | number,
    initializing = false,
  ): EntityId {
    const { optimisticMutationId, selections, windows } = normalization;
    if (this.store.hasOptimisticUpdates && !this.store.isRebasing) {
      return this.store.update(() =>
        this.writeEntity(
          type,
          record,
          select,
          plan,
          pathPrefix,
          insert,
          normalization,
          input,
          knownId,
          initializing,
        ),
      );
    }
    if (this.remoteWriteDepth && this.clientState.definitions.size) {
      if (input) {
        record = input.materialize(record) as AnyRecord;
      }
      input = undefined;
      record = this.clientState.sanitize(type, record);
      select = new Set(this.clientState.expand(type, select, true, plan, pathPrefix ?? ''));
      // The complete response graph is sanitized once. Defaults introduced while
      // normalizing it are trusted client data, including nested local records.
      const depth = this.remoteWriteDepth;
      this.remoteWriteDepth = 0;
      try {
        return this.writeEntity(
          type,
          record,
          select,
          plan,
          pathPrefix,
          insert,
          normalization,
          undefined,
          knownId,
          initializing,
        );
      } finally {
        this.remoteWriteDepth = depth;
      }
    }
    type = this.resolveEntityType(type, record);
    const config = this.types.get(type);
    if (!config) {
      throw new Error(`fate: Found unknown entity type '${type}' in normalization.`);
    }

    if (input && config.getId !== getId) {
      record = input.materialize(record) as AnyRecord;
      input = undefined;
    }
    const id = knownId ?? normalizationId(config, record, input);
    const defaults = this.clientState.defaults(type, id, record);
    if (defaults) {
      if (input) {
        record = input.materialize(record) as AnyRecord;
      }
      input = undefined;
      record = { ...defaults, ...record };
      select = new Set([...select, ...recordPaths(defaults)]);
    }

    const entityId = toEntityId(type, id);
    const snapshot = this.store.isRecordingOptimistic ? undefined : readOptimisticSnapshot(record);
    const reconciliation = (this.hasOptimisticSnapshots ||= snapshot !== undefined);
    const deletion = reconciliation ? this.store.deletionRevision(entityId) : undefined;
    const floor = deletion ?? (snapshot ? this.store.incarnationFloor(entityId) : undefined);
    if (
      (deletion !== undefined && !snapshot) ||
      (snapshot && floor !== undefined && snapshot.revision <= floor)
    ) {
      return entityId;
    }
    const beforeSnapshot = snapshot && this.store.read(entityId);
    const confirmed = optimisticMutationId && this.store.confirmedRecord(entityId);
    const isAcknowledged =
      optimisticMutationId && confirmed
        ? (path: string) =>
            readOptimisticField(confirmed, path)?.appliedMutationIds?.includes(optimisticMutationId)
        : undefined;
    const trackRestored =
      this.restoredFields.has(entityId) &&
      !this.store.isRecordingOptimistic &&
      !this.store.isPreviewing;
    const writtenPaths = snapshot || trackRestored ? new Set<string>() : undefined;
    const embeddedFields = writtenPaths && new Set<string>();
    let writtenEmbeddedPaths = 0;
    const acceptEmbeddedPath =
      Boolean(writtenPaths || optimisticMutationId) &&
      ((path: string, replace: boolean, stamp = true) => {
        if (isAcknowledged?.(path)) {
          return false;
        }
        const previous = readOptimisticField(beforeSnapshot, path);
        if (
          snapshot &&
          ((previous && previous.revision > snapshot.revision) ||
            (replace &&
              beforeSnapshot &&
              hasNewerOptimisticDescendant(beforeSnapshot, path, snapshot.revision)))
        ) {
          return false;
        }
        if (stamp) {
          writtenEmbeddedPaths++;
          writtenPaths?.add(path);
        }
        return true;
      });
    const generation = this.applyingGeneration ?? ++this.writeGeneration;
    if (
      deletion === undefined &&
      !this.store.isRecordingOptimistic &&
      this.writeVersions.size > 0 &&
      (this.writeVersions.get(`record:${entityId}`) ?? 0) > generation
    ) {
      return entityId;
    }
    const result: AnyRecord = {};
    let replacedPaths: Set<string> | undefined;
    let normalized = selections.get(select)?.get(type);
    if (!normalized) {
      const expanded = expandRefetchSelection(this.types, type, select);
      const paths = expanded === select ? select : new Set(expanded);
      normalized = {
        children: groupSelectionByPrefix(paths),
        coverage: new Map(),
        embedded: new Map(),
        fields: new Map(),
        paths,
        refetchPaths: [...paths].filter((path) => !select.has(path) && !path.includes('.')),
        storagePaths: new Map(),
      };
      let byType = selections.get(select);
      if (!byType) {
        byType = new Map();
        selections.set(select, byType);
      }
      byType.set(type, normalized);
    }
    const expandedSelection = normalized.paths;
    if (expandedSelection.size !== select.size) {
      select = normalized.refetchPaths.every((path) =>
        input ? input.has(record, path) : Object.hasOwn(record, path),
      )
        ? expandedSelection
        : new Set(
            [...expandedSelection].filter(
              (path) =>
                select.has(path) ||
                path.includes('.') ||
                (input ? input.has(record, path) : Object.hasOwn(record, path)),
            ),
          );
    }
    const selectionTree = normalized.children;
    const prefix = pathPrefix ?? '';
    let fields = normalized.fields.get(prefix);
    if (!fields) {
      fields = Object.create(null) as Record<string, NormalizationField>;
      normalized.fields.set(prefix, fields);
    }

    // A nested initializer only supplies fields the related record does not have yet.
    const existing = initializing ? this.store.read(entityId) : undefined;
    const recordKeys = input ? input.keys(record) : Object.keys(record);
    const keys =
      reconciliation || existing
        ? recordKeys.filter(
            (key) =>
              (!existing || !Object.hasOwn(existing, key)) &&
              (!reconciliation || (key !== optimisticSnapshotKey && !isOptimisticFieldKey(key))),
          )
        : recordKeys;
    const acceptReconciled =
      snapshot || isAcknowledged
        ? (storageKey: string) => {
            if (isAcknowledged?.(storageKey)) {
              return false;
            }
            if (!snapshot) {
              return this.acceptFieldWrite(entityId, storageKey, generation);
            }
            const previous = readOptimisticField(beforeSnapshot, storageKey);
            if (previous && previous.revision > snapshot.revision) {
              return false;
            }
            this.acceptFieldWrite(entityId, storageKey, generation);
            return true;
          }
        : undefined;
    for (const key of keys) {
      const field = normalizationField(fields, key, pathPrefix, config, plan);
      const {
        args: fieldArgs,
        descriptor: relationDescriptor,
        path: fieldPath,
        storageKey,
      } = field;
      if (!relationDescriptor) {
        continue;
      }
      const value = input ? input.get(record, key) : record[key];
      const childInput =
        input && value && typeof value === 'object' ? input.child(record, key) : undefined;
      const initializeChild = initializing || Boolean(defaults && Object.hasOwn(defaults, key));
      const acceptField = acceptReconciled
        ? acceptReconciled(storageKey)
        : this.acceptFieldWrite(entityId, storageKey, generation);
      if (isFieldFailure(value)) {
        this.hasFieldFailures = true;
        if (acceptField) {
          setRecordValue(result, storageKey, value);
        }
      } else if (relationDescriptor === 'scalar') {
        if (!acceptField) {
          continue;
        }
        setRecordValue(
          result,
          storageKey,
          reuseNormalizedField(
            childInput ? childInput.materialize(value) : value,
            this.store.read(entityId)?.[storageKey],
          ),
        );
      } else if (
        relationDescriptor &&
        typeof relationDescriptor === 'object' &&
        'type' in relationDescriptor
      ) {
        const childPaths = selectionTree.get(key) ?? emptySet;
        if (value === null) {
          if (acceptField) {
            setRecordValue(result, storageKey, null);
          }
          continue;
        }
        if (isNodeRef(value)) {
          if (acceptField) {
            const previous = this.store.read(entityId)?.[storageKey];
            const related =
              this.store.deletionRevision(getNodeRefId(value)) === undefined
                ? value
                : (previous ?? null);
            setRecordValue(result, storageKey, reuseNormalizedField(related, previous));
          }
          continue;
        }
        if (value && typeof value === 'object') {
          const childType = this.relatedEntityType(
            relationDescriptor.type,
            relationDescriptor.possibleTypes,
            value as AnyRecord,
          );
          const childConfig = this.types.get(childType);
          if (!childConfig) {
            throw new Error(`fate: Unknown related type '${childType}' (field '${type}.${key}').`);
          }
          const childReader = childConfig.getId === getId ? childInput : undefined;
          const childRecord = (
            childInput && !childReader ? childInput.materialize(value) : value
          ) as AnyRecord;
          const childId = this.writeEntity(
            childType,
            childRecord,
            childPaths,
            plan,
            fieldPath,
            undefined,
            normalization,
            childReader,
            undefined,
            initializeChild,
          );
          if (acceptField) {
            const previous = this.store.read(entityId)?.[storageKey];
            const related = this.canReferenceEntity(childId, childRecord)
              ? createNodeRef(childId)
              : (previous ?? null);
            setRecordValue(result, storageKey, reuseNormalizedField(related, previous));
          }
        }
      } else if (
        relationDescriptor &&
        typeof relationDescriptor === 'object' &&
        'listOf' in relationDescriptor
      ) {
        const childPaths = selectionTree.get(key) ?? emptySet;
        const listKey = (field.listKey ??= compileListKey(field.name, fieldArgs?.hash))(entityId);
        const previousList = this.store.getListState(listKey);
        const acceptList =
          acceptField &&
          (this.store.isRecordingOptimistic ||
            ((this.writeVersions.get(`invalidate:list:${listKey}`) ?? 0) <= generation &&
              (!previousList?.stale ||
                (this.writeVersions.get(`list:${listKey}`) ?? 0) <= generation)));
        const refreshStale =
          previousList?.stale &&
          !this.mutationWrite &&
          !this.store.isRecordingOptimistic &&
          this.applyingGeneration !== undefined;
        if (value === null) {
          if (
            acceptList &&
            !(refreshStale && getPaginationArgsInfo(fieldArgs?.value).hasCursorArg)
          ) {
            setRecordValue(result, storageKey, null);
            if (refreshStale) {
              this.store.restoreList(listKey, undefined);
            }
          }
          continue;
        }
        const childType = relationDescriptor.listOf;
        if (!this.types.has(childType)) {
          throw new Error(`fate: Unknown related type '${childType}' (field '${type}.${key}').`);
        }

        const connection = childInput ? childInput.connection(value) : value;
        const array = Array.isArray(connection);
        const items = array
          ? connection
          : connection &&
              typeof connection === 'object' &&
              Array.isArray((connection as AnyRecord).items)
            ? ((connection as AnyRecord).items as Array<unknown>)
            : null;

        if (items) {
          const ids: Array<EntityId> = [];
          const cursors: Array<string | undefined> = [];

          let nodeSelection = field.nodeSelection;
          if (!nodeSelection) {
            nodeSelection = [...childPaths].some(
              (path) => path.startsWith('items.') || path.startsWith('node.'),
            )
              ? new Set<string>()
              : childPaths;

            if (nodeSelection !== childPaths) {
              for (const path of childPaths) {
                if (path.startsWith('items.node.')) {
                  nodeSelection.add(path.slice('items.node.'.length));
                  continue;
                }

                if (path.startsWith('node.')) {
                  nodeSelection.add(path.slice('node.'.length));
                  continue;
                }

                if (path === 'items.node' || path.startsWith('items.')) {
                  continue;
                }

                nodeSelection.add(path);
              }
            }

            field.nodeSelection = nodeSelection;
          }

          for (const entry of items) {
            const item =
              !array && entry && typeof entry === 'object' && 'node' in entry
                ? (entry as AnyRecord)
                : undefined;
            const node = item ? item.node : entry;
            const cursor = item?.cursor as string | undefined;
            if (isNodeRef(node)) {
              const childId = getNodeRefId(node);
              if (this.store.deletionRevision(childId) === undefined) {
                ids.push(childId);
                cursors.push(cursor);
              }
              continue;
            }

            if (node && typeof node === 'object') {
              const concreteType = this.relatedEntityType(
                childType,
                relationDescriptor.possibleTypes,
                node as AnyRecord,
              );
              const childConfig = this.types.get(concreteType);
              if (!childConfig) {
                throw new Error(
                  `fate: Unknown related type '${concreteType}' (field '${type}.${key}').`,
                );
              }
              const childId = this.writeEntity(
                concreteType,
                node as AnyRecord,
                nodeSelection,
                plan,
                fieldPath,
                undefined,
                normalization,
                childInput,
                undefined,
                initializeChild,
              );

              if (this.store.read(childId) && this.canReferenceEntity(childId, node as AnyRecord)) {
                ids.push(childId);
                cursors.push(cursor);
              }
              continue;
            }

            continue;
          }

          if (!acceptList) {
            continue;
          }
          const argsValue = fieldArgs?.value as AnyRecord | undefined;

          const mergeInfo = getPaginationMergeInfo(argsValue);
          const pagination = (
            array ? undefined : (connection as AnyRecord).pagination
          ) as List['pagination'];
          const complete =
            Array.isArray(value) ||
            (mergeInfo.direction === 'forward'
              ? pagination?.hasNext === false && pagination.hasPrevious !== true
              : pagination?.hasPrevious === false && pagination.hasNext !== true);
          // Queries are authoritative windows. Mutations can return only a
          // partial page or extra unselected relations; retain loaded pages
          // unless the selected relation is a complete snapshot.
          const replace =
            !this.mutationWrite ||
            ((!this.mutationWrite.fields || this.mutationWrite.fields.has(fieldPath)) && complete);
          // A preview must not truncate a compatible full page returned by another alias.
          // These windows belong to one response; a later snapshot still replaces them.
          const responseWindow = windows.get(listKey);
          const preserveWindow =
            responseWindow?.generation === generation &&
            !mergeInfo.hasCursorArg &&
            responseWindow.direction === mergeInfo.direction &&
            (responseWindow.pageLimit ?? Infinity) >= (mergeInfo.pageLimit ?? Infinity) &&
            ids.length <= responseWindow.ids.length &&
            ids.every(
              (id, index) =>
                id ===
                responseWindow.ids[
                  mergeInfo.direction === 'forward'
                    ? index
                    : responseWindow.ids.length - ids.length + index
                ],
            );
          // Equal windows can contribute complementary cursors and pagination.
          const mergeWindowMetadata =
            preserveWindow &&
            previousList &&
            ids.length === previousList.ids.length &&
            (pagination !== undefined || cursors.some((cursor) => cursor !== undefined));
          const nextListState =
            preserveWindow && previousList && !mergeWindowMetadata
              ? previousList
              : this.mergeListState(previousList, ids, cursors, pagination, {
                  ...mergeInfo,
                  refreshStale,
                  replace: mergeWindowMetadata ? false : replace,
                  resetInsertions: Boolean(this.mutationWrite && replace),
                });
          if (replace && !mergeInfo.hasCursorArg && !preserveWindow) {
            windows.set(listKey, {
              direction: mergeInfo.direction,
              generation,
              ids,
              pageLimit: mergeInfo.pageLimit,
            });
          }

          const listChanged = !areListStatesEqual(previousList, nextListState);
          setRecordValue(
            result,
            storageKey,
            createNodeRefsForIds(
              nextListState.pendingBeforeIds?.length || nextListState.pendingAfterIds?.length
                ? getListEntries(nextListState).map(({ id }) => id)
                : nextListState.ids,
              this.store.read(entityId)?.[storageKey],
              {
                reuseCurrentArray: !listChanged,
              },
            ),
          );

          // An identical refresh can keep live list readers stable. A confirmed
          // disk list still needs a new identity to win over a later page snapshot.
          const list =
            previousList &&
            !listChanged &&
            previousList !== this.restoredLists.get(listKey) &&
            previousList.windows === nextListState.windows &&
            previousList.afterCursor === nextListState.afterCursor &&
            previousList.beforeCursor === nextListState.beforeCursor
              ? previousList
              : nextListState;
          this.store.setList(listKey, list, {
            field: field.name,
            hash: fieldArgs?.hash === 'default' ? undefined : fieldArgs?.hash,
            ownerId: entityId,
          });
        }
      } else {
        if (acceptField) {
          let embedded = normalized.embedded.get(key);
          if (!embedded) {
            embedded = compileSelectionTree(selectionTree.get(key) ?? emptySet);
            normalized.embedded.set(key, embedded);
          }
          const previousSize = writtenEmbeddedPaths;
          const embeddedValue = this.normalizeEmbedded(
            value,
            this.store.read(entityId)?.[storageKey],
            embedded,
            plan,
            fieldPath,
            storageKey,
            (replacedPaths ??= new Set()),
            true,
            childInput,
            acceptEmbeddedPath || undefined,
          );
          if (!acceptEmbeddedPath || writtenEmbeddedPaths !== previousSize) {
            embeddedFields?.add(storageKey);
            setRecordValue(result, storageKey, embeddedValue);
          }
        }
      }
    }

    for (const key of keys) {
      const { descriptor, storageKey } = normalizationField(fields, key, pathPrefix, config, plan);
      if (descriptor) {
        continue;
      }
      if (
        acceptReconciled
          ? acceptReconciled(storageKey)
          : this.acceptFieldWrite(entityId, storageKey, generation)
      ) {
        const value = input ? input.get(record, key) : record[key];
        setRecordValue(
          result,
          storageKey,
          reuseNormalizedField(
            input && value && typeof value === 'object'
              ? input.child(record, key).materialize(value)
              : value,
            this.store.read(entityId)?.[storageKey],
          ),
        );
      }
    }

    const selectedPaths: Array<string> = [];
    let storagePaths = normalized.storagePaths.get(prefix);
    if (!storagePaths) {
      storagePaths = [];
      for (const path of expandedSelection) {
        const recordKey = path.split('.')[0];
        if (!fieldAppliesTo(recordKey, type)) {
          continue;
        }
        const storagePath = getStoragePath(path, plan, prefix);
        storagePaths.push({
          path,
          recordKey,
          storageKey: storagePath.split('.')[0],
          storagePath,
        });
      }
      normalized.storagePaths.set(prefix, storagePaths);
    }
    for (const { path, recordKey, storageKey, storagePath } of storagePaths) {
      if (!select.has(path)) {
        continue;
      }
      if (Object.hasOwn(result, storageKey)) {
        selectedPaths.push(storagePath);
      } else if (
        !initializing &&
        !(input ? input.has(record, recordKey) : Object.hasOwn(record, recordKey)) &&
        (acceptReconciled
          ? acceptReconciled(storageKey)
          : this.acceptFieldWrite(entityId, storageKey, generation)) &&
        (!acceptEmbeddedPath || acceptEmbeddedPath(storageKey, true))
      ) {
        // JSON omits selected undefined fields. Clear any previous value.
        const previous = this.store.read(entityId);
        if (
          snapshot ||
          (previous && Object.hasOwn(previous, storageKey) && previous[storageKey] !== undefined)
        ) {
          setRecordValue(result, storageKey, undefined);
          (replacedPaths ??= new Set()).add(storageKey);
        }
        selectedPaths.push(storagePath);
      }
    }

    if (writtenPaths) {
      for (const field of Object.keys(result)) {
        if (!embeddedFields?.has(field)) {
          writtenPaths.add(field);
        }
      }
      if (trackRestored) {
        this.confirmRestoredFields(entityId, writtenPaths);
      }
    }
    if (snapshot && writtenPaths) {
      for (const path of writtenPaths) {
        const key = optimisticFieldKey(path);
        const previous = beforeSnapshot?.[key] as typeof snapshot | undefined;
        const next = mergeOptimisticAcknowledgements(previous, snapshot);
        setRecordValue(result, key, reuseNormalizedField(next, previous));
      }
    }

    let coverage = normalized.coverage.get(prefix);
    if (
      !coverage ||
      coverage.paths.length !== selectedPaths.length ||
      !selectedPaths.every((path, index) => path === coverage?.paths[index])
    ) {
      coverage = new CoverageSelection(selectedPaths);
      normalized.coverage.set(prefix, coverage);
    }
    if (this.applyingGeneration === generation) {
      this.store.merge(entityId, result, coverage, replacedPaths, !this.mutationWrite);
    } else {
      this.withWriteGeneration(generation, () =>
        this.store.merge(entityId, result, coverage, replacedPaths),
      );
    }
    this.linkParentLists(type, entityId, result, insert ?? 'none');
    if (!pathPrefix && insert) {
      this.insertIntoRootLists(type, entityId, insert);
    }
    return entityId;
  }

  private linkParentLists(
    type: string,
    entityId: EntityId,
    record: AnyRecord,
    insert: InsertPosition,
  ) {
    if (insert === 'none') {
      return;
    }

    const parents = this.parentLists.get(type);
    if (!parents) {
      return;
    }

    for (const parent of parents) {
      if (!parent.via) {
        continue;
      }

      const parentRef = record[parent.via];
      const parentId = isNodeRef(parentRef) ? getNodeRefId(parentRef) : null;
      if (!parentId) {
        continue;
      }
      const existing = this.store.read(parentId);
      if (!existing) {
        continue;
      }

      const current = Array.isArray(existing[parent.field])
        ? (existing[parent.field] as Array<unknown>)
        : [];

      if (current.some((item) => isNodeRef(item) && getNodeRefId(item) === entityId)) {
        continue;
      }

      this.viewDataCache.invalidate(parentId);

      const defaultListKey = getListKey(parentId, parent.field);
      const defaultListState = this.store.getListState(defaultListKey);
      let nextField: typeof current;
      if (defaultListState) {
        const { list: nextDefaultListState, pending } = this.applyListInsert(
          defaultListState,
          entityId,
          insert,
        );
        if (nextDefaultListState !== defaultListState) {
          this.store.setList(defaultListKey, nextDefaultListState);
        }

        const nextFieldIds = pending
          ? getListEntries(nextDefaultListState).map(({ id }) => id)
          : nextDefaultListState.ids;
        nextField = createNodeRefsForIds(nextFieldIds, current);
      } else {
        const currentIds = current
          .map((item) => (isNodeRef(item) ? getNodeRefId(item) : null))
          .filter((id): id is EntityId => id != null);
        const ids = insert === 'before' ? [entityId, ...currentIds] : [...currentIds, entityId];
        const nextDefaultListState = { ids } satisfies List;

        this.store.setList(defaultListKey, nextDefaultListState);
        nextField = createNodeRefsForIds(nextDefaultListState.ids, current);
      }

      const registeredLists = this.store
        .getListsForField(parentId, parent.field)
        .filter(([key]) => key !== defaultListKey);

      for (const [listKey, listState] of registeredLists) {
        const nextListState = this.applyListInsert(listState, entityId, insert).list;
        if (nextListState === listState) {
          continue;
        }

        this.store.setList(listKey, nextListState);
      }

      this.store.merge(parentId, { [parent.field]: nextField }, [parent.field]);
    }
  }

  private readViewSelection<T extends Entity, S extends Selection<T>>(
    viewComposition: View<T, S>,
    ref: ViewRef<T['__typename']>,
    entityId: EntityId,
    plan: SelectionPlan,
    partial = false,
    windowScope?: string,
  ): ViewSnapshot<T, S> {
    const cached = this.store.read(entityId);
    if (!cached && plan.paths.size > 0) {
      throw new FateRequestError(
        'NOT_FOUND',
        `fate: Could not find '${entityId}'. Refresh its parent query.`,
      );
    }
    const record = cached ?? { id: ref.id };

    const previous = this.viewDataCache.previous(entityId, viewComposition, ref) as
      | AnyRecord
      | undefined;
    const finishNode = (node: ViewResult, before: unknown): ViewResult => {
      const names = node[ViewsTag];
      if (names && Object.keys(node).every((key) => key === 'id' || key === '__typename')) {
        const stable = this.stableRefWithViewNames(
          node.__typename as string,
          node.id as string | number,
          names,
        );
        return (this.cacheOnlyRefs.has(ref) ? this.cacheOnlyResult(stable) : stable) as ViewResult;
      }
      return recycleViewResult(node, before);
    };
    const childObjects = new WeakMap<
      ViewResult,
      Map<string, { before: unknown; entity: boolean; node: ViewResult }>
    >();
    // Multiple payloads can add fields and tags to the same child. Reuse its
    // result only after all selections writing to the parent have finished.
    const finishChildren = (target: ViewResult) => {
      const children = childObjects.get(target);
      if (!children) {
        return;
      }
      for (const [key, { before, entity, node }] of children) {
        if (target[key] === node) {
          finishChildren(node);
          const result = entity ? finishNode(node, before) : recycleViewResult(node, before);
          setRecordValue(target, key, result);
        }
      }
    };
    let coverageById = new ViewCoverageBuilder();
    const getWindowScope = () => (windowScope ??= getViewSignature(viewComposition));
    const boundaryPlan =
      plan.boundaries &&
      this.clientState.fieldErrorPlan(
        ref.__typename,
        getSelectionPlan(viewComposition, ref, { includeNestedViews: true }),
      );

    const getViewTags = (target: ViewResult, parentId: EntityId) => {
      if (!target[ViewsTag]) {
        assignViewTag(target, new Set());
        const ownerRef = parentId === entityId ? ref : this.ownerRef(parentId);
        this.optimisticRefOwners.set(target, this.optimisticRefOwners.get(ownerRef) ?? ownerRef);
      }
      return target[ViewsTag]!;
    };

    let argsKey: string | undefined;
    const previousState = this.viewDataCache.previousState(entityId, viewComposition, ref);
    const previousCoverage = previousState && new Map(previousState.coverage);
    const flatSelections = new WeakMap<object, Map<string, boolean>>();
    const isFlat = (selection: object, type: string) => {
      let types = flatSelections.get(selection);
      let flat = types?.get(type);
      if (flat === undefined) {
        flat = Object.entries(selection).every(([key, value]) => {
          if (isViewTag(key)) {
            return true;
          }
          const raw = resolveConditionalSelection(value);
          const field = isAliasedSelection(raw) ? raw.field : key;
          const selected = isAliasedSelection(raw) ? raw.selection : raw;
          return (
            selected === undefined ||
            (typeof selected === 'boolean' && !this.clientState.isComputed(type, field))
          );
        });
        if (!types) {
          types = new Map();
          flatSelections.set(selection, types);
        }
        types.set(type, flat);
      }
      return flat;
    };
    const readChild = (
      id: EntityId,
      selection: object,
      prefix: string,
      before: AnyRecord | undefined,
      tag: string | undefined,
      localPath: string,
    ): ViewResult | null => {
      const parsed = parseEntityId(id);
      if (isFlat(selection, parsed.type)) {
        // Flat rows only depend on their own entity. Use the enclosing snapshot's
        // revision instead of allocating a dependency graph for every changed row.
        const fields = previousCoverage?.get(id);
        if (
          before &&
          before.id === parsed.id &&
          before.__typename === parsed.type &&
          fields &&
          previousState &&
          this.viewDataCache.unchangedEntity(id, previousState)
        ) {
          coverageById.merge(id, fields);
          return before;
        }
        const record = this.store.read(id);
        if (!coverageById.has(id)) {
          coverageById.set(id, new Set());
        }
        if (!record) {
          return null;
        }
        const node = { __typename: parsed.type, id: parsed.id };
        walk(selection, record, node, id, prefix, before, tag, localPath);
        return finishNode(node, before);
      }
      if (argsKey === undefined) {
        argsKey = '';
        for (const [path, args] of plan.args) {
          argsKey += keyPart(path) + keyPart(args.hash);
        }
      }
      const cached = before && this.subtreeResults.get(before);
      const cacheOnly = this.cacheOnlyRefs.has(ref);
      if (
        cached &&
        cached.id === id &&
        cached.selection === selection &&
        cached.paths === plan.paths &&
        cached.argsKey === argsKey &&
        cached.prefix === prefix &&
        cached.tag === tag &&
        cached.cacheOnly === cacheOnly &&
        this.viewDataCache.isCurrent(cached.dependencies)
      ) {
        mergeViewCoverage(coverageById, cached.coverage);
        return before!;
      }
      const record = this.store.read(id);
      if (!record) {
        if (!coverageById.has(id)) {
          coverageById.set(id, new Set());
        }
        return null;
      }
      const parentCoverage = coverageById;
      coverageById = new ViewCoverageBuilder();
      // Even a masked reference depends on its entity continuing to exist.
      coverageById.set(id, new Set());
      try {
        const node = { __typename: parsed.type, id: parsed.id };
        walk(selection, record, node, id, prefix, before, tag, localPath);
        finishChildren(node);
        const result = finishNode(node, before);
        const dependencies = !partial && this.viewDataCache.capture(coverageById);
        if (dependencies) {
          this.subtreeResults.set(result, {
            argsKey,
            cacheOnly,
            coverage: coverageById,
            dependencies,
            id,
            paths: plan.paths,
            prefix,
            selection,
            tag,
          });
        }
        mergeViewCoverage(parentCoverage, coverageById);
        return result;
      } finally {
        coverageById = parentCoverage;
      }
    };

    const walk = (
      viewPayload: object,
      record: AnyRecord,
      target: ViewResult,
      parentId: EntityId,
      prefix: string | null,
      before?: AnyRecord,
      viewTag?: string,
      viewPath = '',
      embedded = false,
    ) => {
      let entries = selectionEntries.get(viewPayload);
      if (!entries) {
        entries = Object.entries(viewPayload);
        selectionEntries.set(viewPayload, entries);
      }
      const parentType = embedded ? undefined : parseEntityId(parentId).type;
      let parentCoverage: Set<string> | undefined;
      const cover = (storageKey: string) =>
        !embedded && (parentCoverage ??= coverageById.own(parentId)).add(storageKey);
      for (const [key, conditionalSelection] of entries) {
        const previousValue = before?.[key] as AnyRecord | undefined;
        const rawSelection = resolveConditionalSelection(conditionalSelection);
        if (rawSelection === undefined) {
          setRecordValue(target, key, undefined);
          continue;
        }
        if (isTypeBranch(rawSelection)) {
          const { id, type } = parseEntityId(parentId);
          target.id = parentId === entityId ? ref.id : id;
          const names = getViewTags(target, parentId);
          if (rawSelection.type === type) {
            for (const [name, payload] of Object.entries(rawSelection.view)) {
              if (isViewTag(name)) {
                addViewName(names, name, payload);
              }
            }
          }
          continue;
        }
        if (isAliasedView(rawSelection)) {
          aliasedField(key, key);
          const { id, type } = parseEntityId(parentId);
          const namedRef = this.stableRefWithViewNames(
            type,
            parentId === entityId ? ref.id : id,
            getViewNames(rawSelection.view),
          );
          setRecordValue(
            target,
            key,
            this.cacheOnlyRefs.has(ref) ? this.cacheOnlyResult(namedRef) : namedRef,
          );
          continue;
        }
        const selectionKind = isAliasedSelection(rawSelection)
          ? rawSelection.selection
          : rawSelection;
        const field = isAliasedSelection(rawSelection) ? rawSelection.field : key;
        const pathField = isAliasedSelection(rawSelection) ? aliasedField(key, field) : key;
        if (isViewTag(key)) {
          addViewName(getViewTags(target, parentId), key, rawSelection as ViewPayload<any, any>);
          continue;
        }

        const fieldPath = prefix ? `${prefix}.${pathField}` : pathField;
        const storageKey = getFieldKey(fieldPath, plan);
        if (isDeferredSelection(selectionKind)) {
          const { id, type } = parseEntityId(parentId);
          const localPath = viewPath ? `${viewPath}.${key}` : key;
          cover(storageKey);
          const deferred = createDeferred({
            field,
            id,
            owner: parentId,
            retentionKey: viewTag ? deferredRetentionKey(viewTag, localPath, field) : undefined,
            selection: getDeferredSelection(selectionKind),
            type,
          });
          this.deferredTargets.set(deferred, nestedWindowScope(getWindowScope(), fieldPath));
          const ownerRef = parentId === entityId ? ref : this.ownerRef(parentId);
          this.optimisticRefOwners.set(
            deferred,
            this.optimisticRefOwners.get(ownerRef) ?? ownerRef,
          );
          setRecordValue(target, key, deferred);
          continue;
        }

        cover(storageKey);

        const computed = parentType !== undefined && this.clientState.isComputed(parentType, field);
        if (partial && computed) {
          // A missing path in a list may belong to a different row.
          const args = plan.args.get(fieldPath);
          const local = {
            args: new Map(args ? [[pathField, args]] : []),
            live: plan.live,
            paths: new Set([pathField]),
          };
          if (this.missingForSelection(parentId, local.paths, local).size) {
            setRecordValue(target, key, undefined);
            continue;
          }
        }
        if (boundaryPlan && isBoundary(selectionKind)) {
          const mode = boundaryMode(selectionKind);
          let errors: ReadonlyArray<FieldError> | undefined = selectedErrors(
            record,
            boundaryPlan,
            this.store,
            parentId,
            getWindowScope(),
            fieldPath,
            coverageById,
            prefix ?? '',
          );
          let value;
          if (!errors) {
            try {
              const inner: ViewResult = {};
              const selected = selectionKind.selection;
              walk(
                { [key]: field === key ? selected : alias(field, selected) },
                record,
                inner,
                parentId,
                prefix,
                undefined,
                viewTag,
                viewPath,
                embedded,
              );
              finishChildren(inner);
              value = inner[key];
            } catch (error) {
              if (!isFieldFailure(error)) {
                throw error;
              }
              errors = error.errors;
            }
          }
          setRecordValue(
            target,
            key,
            partial && value === undefined && !errors
              ? undefined
              : fieldResult(mode, value, errors),
          );
          continue;
        }
        if (this.hasFieldFailures && isFieldFailure(record[storageKey])) {
          throw record[storageKey];
        }
        if (!selectionKind || (selectionKind !== true && typeof selectionKind !== 'object')) {
          continue;
        }
        const value = computed
          ? this.clientState.readField(parentId, field, plan, fieldPath, coverageById)
          : Object.hasOwn(record, storageKey)
            ? record[storageKey]
            : undefined;
        const metadata =
          !embedded && Array.isArray(value)
            ? this.nestedListMetadata(parentId, field, plan, fieldPath, getWindowScope())
            : undefined;
        const nested =
          selectionKind === true ? undefined : getNestedSelection(selectionKind as AnyRecord);
        if (!nested || nested.hasArgsOnly) {
          setRecordValue(
            target,
            key,
            metadata && Array.isArray(value) ? this.exposeListTarget([...value], metadata) : value,
          );
        } else {
          const { nextSelection } = nested;
          const localPath = viewPath ? `${viewPath}.${key}` : key;
          if (!Object.hasOwn(target, key)) {
            setRecordValue(target, key, {});
          }

          if (value == null) {
            setRecordValue(target, key, partial ? value : null);
            continue;
          }

          if (Array.isArray(value)) {
            if (nextSelection.items && typeof nextSelection.items === 'object') {
              const selection = nextSelection.items as AnyRecord;
              const fieldArgs = plan.args.get(fieldPath);
              const listKey = getListKey(parentId, field, fieldArgs?.hash);
              const listState = getListWindow(
                embedded ? undefined : this.store.getListState(listKey),
                fieldArgs?.value,
                nestedWindowKey(fieldArgs?.value, getWindowScope(), fieldPath),
              );
              const entries = listState
                ? getListEntries(listState)
                : value.map((item) => ({
                    cursor: undefined,
                    id: isNodeRef(item) ? getNodeRefId(item) : (null as EntityId | null),
                  }));
              const items = entries.map((entry, index) => {
                const entityId = entry.id;

                if (!entityId) {
                  const itemResult: AnyRecord = {
                    cursor: listState?.cursors?.[index],
                    node: null,
                  };
                  return itemResult;
                }

                const boundary =
                  boundaryPlan && isBoundary(selection.node) ? selection.node : undefined;
                const child = boundary && this.store.read(entityId);
                const errors =
                  child &&
                  boundaryPlan &&
                  selectedErrors(
                    child,
                    boundaryPlan,
                    this.store,
                    entityId,
                    getWindowScope(),
                    fieldPath + '.*',
                    coverageById,
                    fieldPath,
                  );
                const node = errors
                  ? undefined
                  : readChild(
                      entityId,
                      (boundary ? boundary.selection : selection.node) as object,
                      fieldPath,
                      (previousValue?.items as Array<AnyRecord> | undefined)?.[index]?.node as
                        | AnyRecord
                        | undefined,
                      viewTag,
                      localPath,
                    );
                const itemResult: AnyRecord = {
                  node: boundary ? fieldResult(boundaryMode(boundary), node, errors) : node,
                };

                if (selection.cursor === true) {
                  itemResult.cursor = entry.cursor;
                }
                return recycleViewResult(
                  itemResult,
                  (previousValue?.items as Array<AnyRecord> | undefined)?.[index],
                );
              });
              const connection: AnyRecord = {
                items: recycleViewResult(items, previousValue?.items),
              };
              if ('pagination' in nextSelection && nextSelection.pagination) {
                const paginationSelection = nextSelection.pagination as AnyRecord;
                const storedPagination = listState?.pagination;
                if (storedPagination) {
                  const pagination: AnyRecord = {};
                  if (paginationSelection.nextCursor === true) {
                    if (storedPagination.nextCursor !== undefined) {
                      pagination.nextCursor = storedPagination.nextCursor;
                    }
                  }
                  if (paginationSelection.previousCursor === true) {
                    if (storedPagination.previousCursor !== undefined) {
                      pagination.previousCursor = storedPagination.previousCursor;
                    }
                  }
                  if (paginationSelection.hasNext === true) {
                    pagination.hasNext = storedPagination.hasNext;
                  }
                  if (paginationSelection.hasPrevious === true) {
                    pagination.hasPrevious = storedPagination.hasPrevious;
                  }
                  if (Object.keys(pagination).length > 0) {
                    connection.pagination = recycleViewResult(
                      pagination,
                      previousValue?.pagination,
                    );
                  }
                } else {
                  connection.pagination = undefined;
                }
              }
              setRecordValue(
                target,
                key,
                recycleViewResult(
                  metadata ? this.exposeListTarget(connection, metadata) : connection,
                  previousValue,
                ),
              );
            } else {
              const items = value.map((item, index) => {
                const entityId = isNodeRef(item) ? getNodeRefId(item) : null;

                const before = previousValue?.[index] as AnyRecord | undefined;
                if (!entityId) {
                  if (!isRecord(item)) {
                    return item;
                  }
                  const node: ViewResult = {};
                  walk(
                    nextSelection,
                    item,
                    node,
                    parentId,
                    fieldPath,
                    before,
                    viewTag,
                    localPath,
                    true,
                  );
                  finishChildren(node);
                  return recycleViewResult(node, before);
                }

                return readChild(entityId, nextSelection, fieldPath, before, viewTag, localPath);
              });
              setRecordValue(
                target,
                key,
                recycleViewResult(
                  metadata ? this.exposeListTarget(items, metadata) : items,
                  previousValue,
                ),
              );
            }
          } else {
            const node = target[key] as ViewResult;
            const childId = isNodeRef(value) ? getNodeRefId(value) : undefined;
            const childRecord = childId ? this.store.read(childId) : (value as AnyRecord);
            if (childId) {
              const { id, type } = parseEntityId(childId);
              node.id = id;
              node.__typename = type;
            }
            if (!childRecord) {
              continue;
            }
            walk(
              nextSelection,
              childRecord,
              node,
              childId ?? parentId,
              fieldPath,
              previousValue,
              viewTag,
              localPath,
              childId === undefined,
            );
            let children = childObjects.get(target);
            if (!children) {
              children = new Map();
              childObjects.set(target, children);
            }
            children.set(key, { before: previousValue, entity: childId !== undefined, node });
          }
        }
      }
    };

    const data: ViewResult = {
      __typename: parseEntityId(entityId).type,
    };

    let matched = false;
    for (const [tag, payload] of getViewPayloadEntries(resolveView(viewComposition, ref))) {
      if (ref[ViewsTag]?.has(tag)) {
        matched = true;
        walk(payload.select, record, data, entityId, null, previous, tag);
      }
    }
    if (!matched && isRecord(viewComposition)) {
      walk(viewComposition, record, data, entityId, null, previous);
    }
    finishChildren(data);

    return {
      coverage: [...coverageById.entries()],
      data: recycleViewResult(data, previous) as ViewData<T, S>,
    };
  }

  private clearStalledRequestsForEntity(entityId: EntityId) {
    const prefix = this.pendingPrefix(entityId);

    for (const key of this.stalledRequests) {
      if (key.startsWith(prefix)) {
        this.stalledRequests.delete(key);
      }
    }
  }

  private pendingPrefix(entityId: string) {
    return `__fate__|${entityId}|`;
  }

  private pendingKey(entityId: string, missingFields: Set<string>) {
    return `${this.pendingPrefix(entityId)}${[...missingFields].sort().join('|')}`;
  }

  private deferredPendingKey(
    entityId: EntityId,
    fields: ReadonlySet<string>,
    plan: SelectionPlan,
    selectionSignature: string,
  ) {
    const args = [...plan.args.entries()]
      .map(([path, entry]) => `${path}:${entry.hash}`)
      .sort()
      .join('|');
    return `${this.pendingKey(entityId, new Set(fields))}|${args}|${selectionSignature}`;
  }

  private deferredSelectionSignature(selection: unknown) {
    const seen = new Set<object>();

    const serialize = (value: unknown): string => {
      if (value === null || typeof value !== 'object') {
        return `${typeof value}:${String(value)}`;
      }

      if (isBoundary(value)) {
        return `boundary:${boundaryMode(value)}:${serialize(value.selection)}`;
      }
      if (seen.has(value)) {
        return '[Circular]';
      }

      seen.add(value);

      if (Array.isArray(value)) {
        return `[${value.map((item) => serialize(item)).join(',')}]`;
      }

      const entries = Object.entries(value as AnyRecord)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => (isViewTag(key) ? `view:${key}` : `${key}:${serialize(entry)}`));

      return `{${entries.join(',')}}`;
    };

    return serialize(selection);
  }

  private hasMissingDeferredList(
    owner: EntityId,
    type: string,
    field: string,
    plan: SelectionPlan,
  ) {
    const descriptor = this.types.get(type)?.fields?.[field];
    if (!descriptor || descriptor === 'scalar' || !('listOf' in descriptor)) {
      return false;
    }

    const fieldArgs = plan.args.get(field);
    // A confirmed null relation has no list state and needs no page fetch.
    const stored = this.store.read(owner)?.[argumentFieldKey(field, fieldArgs?.hash)];
    if (stored === null || isFieldFailure(stored)) {
      return false;
    }
    const listState = this.store.getListState(getListKey(owner, field, fieldArgs?.hash));
    return !listState || !hasConnectionPageCoverage(listState, fieldArgs?.value);
  }

  private liveSelectionKey(plan: SelectionPlan) {
    const paths = [...plan.paths].sort().join('|');
    const args = [...plan.args.entries()]
      .map(([path, entry]) => `${path}:${entry.hash}`)
      .sort()
      .join('|');
    // Subscriptions recover the same paths for either fallback mode.
    const boundaries = plan.boundaries ? [...plan.boundaries.keys()].sort().join('|') : '';
    return `${paths}|${args}|${boundaries}`;
  }

  private liveConnectionSubscriptionKey(
    connection: ConnectionMetadata,
    plan: SelectionPlan,
    args: Record<string, unknown> | undefined,
  ) {
    const { append = 'edge', prepend = 'edge' } = connection.live ?? {};
    return `connection|${connection.procedure}|${connection.type}|${append}|${prepend}|${hashArgs(args ?? {})}|${this.liveSelectionKey(plan)}`;
  }

  private releaseLiveSubscription(key: string) {
    const subscription = this.liveSubscriptions.get(key);
    if (!subscription) {
      return;
    }

    if (subscription.count <= 0) {
      return;
    }

    subscription.count -= 1;
    if (subscription.count > 0) {
      return;
    }

    subscription.releaseScheduled = true;
    queueMicrotask(() => {
      const current = this.liveSubscriptions.get(key);
      if (current !== subscription || !current.releaseScheduled || current.count > 0) {
        return;
      }

      this.liveSubscriptions.delete(key);
      current.unsubscribe();
    });
  }

  private reportLiveError(error: unknown) {
    const onLiveError = this.onLiveError;
    if (!onLiveError) {
      return;
    }

    queueMicrotask(() => {
      onLiveError(error);
    });
  }
}

export function createClient(): FateClient<Record<never, never>, Record<never, never>>;
export function createClient<
  T extends [FateRoots, FateMutations] = [
    Record<never, RootDefinition<any, any>>,
    Record<never, MutationDefinition<any, any, any>>,
  ],
  HydrationScope extends string = string,
>(options: FateClientOptions<T[0], T[1], HydrationScope>): FateClient<T[0], T[1], HydrationScope>;
export function createClient<
  T extends [FateRoots, FateMutations] = [
    Record<never, RootDefinition<any, any>>,
    Record<never, MutationDefinition<any, any, any>>,
  ],
  HydrationScope extends string = string,
>(options: FateClientOptions<T[0], T[1], HydrationScope> = {}) {
  return new FateClient<T[0], T[1], HydrationScope>(options);
}
