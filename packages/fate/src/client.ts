import { hasAliases, withAliasSupport } from './alias-transport.ts';
import { alias } from './alias.ts';
import {
  aliasedField,
  fragmentField,
  fieldAppliesTo,
  isAliasedSelection,
  isAliasedView,
  schemaField,
  typeBranchField,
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
import ClientState, { memoScope, recordPaths, type ClientStateWrite } from './client-state.ts';
import {
  recoverConnection,
  restoreWindows,
  type ConnectionPage,
  type LiveRecovery,
} from './connection-recovery.ts';
import {
  applyEdit,
  editMemberRefs,
  getConnectionPageLimit,
  memberIds,
  reconcilePage,
  type ListEdit,
  type PagePolicy,
} from './connection-state.ts';
import {
  childMask,
  coverageTree,
  coversField,
  embeddedFields,
  type CoverageField,
  type EmbeddedField,
} from './coverage-tree.ts';
import {
  createDeferred,
  getDeferredMetadata,
  getDeferredSelection,
  isDeferred,
  isDeferredSelection,
} from './defer.ts';
import {
  embeddedEntity,
  embeddedLinkPath,
  embeddedOwner,
  embeddedRelation,
  mapEmbeddedEntities,
  mixedEntity,
  type EmbeddedSchema,
} from './embedded.ts';
import {
  boundaryMode,
  isBoundary,
  type FieldError,
  type FieldResult,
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
import { inlineRows, isMaskedNode, type RowConnection } from './inline-rows.ts';
import { keyPart, keyParts } from './key.ts';
import { compactPage, indexPage } from './list-page.ts';
import {
  extendListWindow,
  getListEntries,
  getListPageSize,
  getListWindow,
  getListWindowKey,
  nestedWindowKey,
  nestedWindowScope,
} from './list.ts';
import type { FieldMask } from './mask.ts';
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
  embeddedSchema,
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
import { waitForRestore } from './persistence-restore.ts';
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
import { CoverageSelection } from './record-coverage.ts';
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
  hasCursorArgs,
  getRootListWindowKey,
  getViewSignature,
  resolveSelectionPlan,
  type ListRequestDescriptor,
  type QueryRequestDescriptor,
  type ValueRequestDescriptor,
  type RequestDescriptor,
  type RequestItemDescriptor,
  type RequestKeys,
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
  isCachedSelection,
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
import {
  IsolatedRead,
  LiveAliasPaths,
  LiveSince,
  ReadTime,
  TracksReadTime,
  type ReadContext,
  ReconcilesLiveUpdates,
  type ResolvedArgsPayload,
  type Transport,
} from './transport.ts';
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
import { createViewObserver, type ViewObserver } from './view-observer.ts';
import {
  addViewName,
  viewNamesForType,
  getViewNames,
  getViewPayloadEntries,
  hasMismatchedViewParameters,
  InvalidViewError,
  resolveView,
} from './view.ts';
import { isTypeBranch } from './viewFor.ts';
import { resolveConditionalSelection } from './when.ts';
import { WriteOrder, type EmbeddedWrite } from './write-order.ts';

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

/** Controls when a read uses cached data, fetches from the network or revalidates stale data. */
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
type RetainOptions = Pick<RequestStateOptions, 'deferred' | 'retention'>;
type ReadExecutionOptions = {
  fetchAll: boolean;
  persist?: RequestPersistenceOptions;
  retention?: RetainOptions['retention'];
  signal?: AbortSignal;
};

/** The data and field coverage captured for a deferred read. */
export type DeferredSnapshot<T> = Readonly<{
  coverage: ReadonlyArray<readonly [id: EntityId, paths: ReadonlySet<string>]>;
  data: T;
}>;

type ListNode = BoundaryValue<ViewResult | null, BoundaryMode>;

const rowResult = (
  mode: BoundaryMode,
  value: ViewResult | null,
  errors?: ReadonlyArray<FieldError>,
  before?: ListNode,
) => {
  const result =
    mode === 'result' ? (before as FieldResult<ViewResult | null> | undefined) : undefined;
  if (
    result &&
    (result.ok
      ? !errors && value === result.value
      : recycleViewResult(errors, result.errors) === result.errors)
  ) {
    return result;
  }
  return fieldResult(mode, value, errors);
};

type ConnectionRows = {
  coverage: ViewCoverage;
  dependencies?: ViewDependencies;
  list: List;
  snapshot:
    | (List & {
        rowErrors?: ReadonlyArray<FieldError>;
        rows: ReadonlyArray<{ cursor?: string; node: ListNode }>;
      })
    | Error;
};

type EntityFetchResult = Readonly<{
  generation: number;
  readAt?: number | undefined;
  record: unknown;
}>;
type ScalarEntityRead = Readonly<{
  fields: ReadonlySet<string>;
  generation: number;
  ids: ReadonlySet<string | number>;
  plan: SelectionPlan;
}>;
type EntityResolution = { id: EntityId; next?: EntityResolution };

const isAccessRefusal = (error: FateRequestError) =>
  error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND';

const maxPendingListEdits = 1000;

type ConnectionPageOptions = {
  direction?: 'forward' | 'backward';
  invalidation?: number;
  recovery?: LiveRecovery;
};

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
  /** @internal Generated clients keep the storage format independent of hydration. */
  persistenceScope?: string | undefined;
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
  left?.initialPageSize === right.initialPageSize &&
  left?.repeats === right.repeats &&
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

const hasConnectionCursorCoverage = (
  listState: List,
  selected: List | undefined,
  direction: 'forward' | 'backward',
) => {
  const pagination = listState.pagination;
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
  cursorPage?: List,
) => {
  const limit = getConnectionPageLimit(args, direction);
  if (limit == null) {
    return true;
  }
  const forward = direction === 'forward';
  const fetchedLimit = forward ? listState.forwardPageLimit : listState.backwardPageLimit;
  let required = limit;
  if (fetchedLimit != null && fetchedLimit >= limit) {
    if (!cursorPage && listState.initialPageSize === undefined) {
      return true;
    }
    required = Math.min(limit, listState.initialPageSize ?? limit);
  }
  // Rows loaded on the other side of a cursor cannot fill a depleted page.
  const page = cursorPage ?? listState;
  const hasMore = forward ? page.pagination?.hasNext : page.pagination?.hasPrevious;
  return hasMore === false || getListPageSize(page) >= required;
};

const hasConnectionPageCoverage = (list: List, args?: AnyRecord) => {
  if (list.unloaded) {
    return false;
  }
  const { direction, hasCursorArg } = getPaginationArgsInfo(args);
  const selected = getListWindow(list, args);
  if (hasCursorArg) {
    const cursor = args?.after ?? args?.before;
    const origin = args?.after != null ? list.afterCursor : list.beforeCursor;
    return (
      (cursor === origin ||
        list.cursors?.includes(cursor as string) ||
        !!list.repeats?.some((edge) => edge.cursor === cursor)) &&
      hasConnectionCursorCoverage(list, selected, direction) &&
      hasConnectionPageSize(list, args, direction, selected)
    );
  }
  return (
    list.afterCursor === undefined &&
    list.beforeCursor === undefined &&
    !(direction === 'forward' ? list.pagination?.hasPrevious : list.pagination?.hasNext) &&
    hasConnectionCursorCoverage(list, selected, direction) &&
    hasConnectionPageSize(list, args, direction)
  );
};

const getPaginationMergeInfo = (args: AnyRecord | undefined, continuation = false) => {
  const paginationArgs = getPaginationArgsInfo(args);
  return {
    ...paginationArgs,
    after: typeof args?.after === 'string' ? args.after : undefined,
    before: typeof args?.before === 'string' ? args.before : undefined,
    // Only origin reads establish coverage. A null limit asks the server
    // for its default, whereas a continuation leaves that coverage alone.
    pageLimit: continuation ? undefined : getConnectionPageLimit(args, paginationArgs.direction),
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

const reuseNodeRef = (id: EntityId, previous: unknown) =>
  isNodeRef(previous) && getNodeRefId(previous) === id ? previous : createNodeRef(id);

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

const groupSelectionByPrefix = (
  select: ReadonlySet<string>,
  leaves = false,
): ReadonlyMap<string, Set<string>> => {
  if (select.size === 0) {
    return new Map();
  }

  const result = new Map<string, Set<string>>();

  for (const path of select) {
    const separatorIndex = path.indexOf('.');
    if (separatorIndex === -1) {
      if (leaves && !result.has(path)) {
        result.set(path, emptySet);
      }
      continue;
    }

    const prefix = path.slice(0, separatorIndex);
    const remainder = path.slice(separatorIndex + 1);

    let bucket = result.get(prefix);
    if (!bucket || bucket === emptySet) {
      bucket = new Set();
      result.set(prefix, bucket);
    }

    bucket.add(remainder);
  }

  return result;
};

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

type NormalizationPath = {
  children?: Array<string>;
  path: string;
  recordKey: string;
  storageKey: string;
  storagePath: string;
};
type NormalizationPaths = {
  complete?: CoverageSelection;
  keys: Array<string>;
  paths: Array<NormalizationPath>;
};
type NormalizationStorage = {
  compiled?: NormalizationPaths;
  fields: Record<string, NormalizationField>;
  links?: ReadonlyArray<string>;
  missingKey?: string;
  partial?: CoverageSelection;
};
type SelectionShape = {
  children: ReadonlyMap<string, Set<string>>;
  compiled?: {
    coverage: NormalizationPaths;
    links: ReadonlyArray<string>;
    type: string;
  };
};

// Each child set belongs to one prefix of one cached plan. Only share
// immutable path metadata, never fields, records or response windows.
const selectionShapes = new WeakMap<ReadonlySet<string>, SelectionShape>();
const embeddedShapes = new WeakMap<ReadonlySet<string>, ReadonlyMap<string, Set<string>>>();
const nodeSelections = new WeakMap<ReadonlySet<string>, Set<string>>();

function coverageLinks(shape: SelectionShape, config: TypeConfig, embedded: boolean) {
  const links: Array<string> = [];
  for (const [key, paths] of shape.children) {
    const field = config.fields?.[schemaField(key)];
    if (!field || field === 'scalar') {
      continue;
    }
    if (!('embedded' in field)) {
      links.push(key);
    } else if (embedded) {
      // Deeper links depend on the transport's output types and aliases.
      for (const path of paths) {
        if (path.includes('.')) {
          return;
        }
      }
    }
  }
  return links;
}

type NormalizationSelection = {
  children: ReadonlyMap<string, Set<string>>;
  paths: ReadonlySet<string>;
  refetchPaths: ReadonlyArray<string>;
  shape?: SelectionShape;
  storage: Map<string, NormalizationStorage>;
};
type NormalizationSelections = Map<ReadonlySet<string>, Map<string, NormalizationSelection>>;
type NormalizationContext = {
  embedded?: Map<ReadonlySet<string>, ReadonlyMap<string, Set<string>>>;
  optimisticMutationId?: string;
  selections: NormalizationSelections;
  shared?: boolean;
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
function hasSelectedFields(record: AnyRecord, keys: Array<string>, storage: NormalizationStorage) {
  // Siblings often omit the same field. Keep that hint local to this response.
  if (storage.missingKey && !Object.hasOwn(record, storage.missingKey)) {
    return false;
  }
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!Object.hasOwn(record, key)) {
      storage.missingKey = key;
      return false;
    }
  }
  return true;
}

function embeddedSelection(context: NormalizationContext, select: ReadonlySet<string>) {
  const cache = context.shared ? embeddedShapes : (context.embedded ??= new Map());
  let fields = cache.get(select);
  if (!fields) {
    fields = groupSelectionByPrefix(select, true);
    cache.set(select, fields);
  }
  return fields;
}
const createNormalizationContext = (optimisticMutationId?: string): NormalizationContext => ({
  optimisticMutationId,
  selections: new Map(),
  windows: new Map(),
});

type CoverageMode = 'read' | 'cache-first' | 'refresh' | 'resume';
type MissingSelection = (id: EntityId, fields: ReadonlySet<string>) => void;

type RequestListenerGroup = {
  dependencies: Set<string>;
  descriptor: RequestDescriptor;
  dirty: boolean;
  dynamic: boolean;
  listeners: Set<() => void>;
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
  private mutationWrite: { fields?: ReadonlySet<string> } | undefined;
  private listEdits?: Map<string, Array<ListEdit>>;
  private listEditCount = 0;

  private recordListEdit(key: string, id: EntityId, action: ListEdit['action']) {
    if (!this.order.networkPending || this.store.isRecordingOptimistic || this.store.isPreviewing) {
      return;
    }
    this.store.afterCommit(() => {
      const edits = (this.listEdits ??= new Map());
      if (this.listEditCount === maxPendingListEdits) {
        // A long-running request cannot retain an unlimited stream of changes.
        // Fall back to invalidation rather than replay an incomplete history.
        const [oldest, changes] = edits.entries().next().value!;
        this.listEditCount -= changes.length;
        edits.delete(oldest);
        const dependency = `list:${oldest}` as const;
        this.order.acceptList(dependency, this.order.invalidate(dependency));
      }
      this.listEditCount++;
      let list = edits.get(key);
      if (!list) {
        edits.set(key, (list = []));
      }
      list.push({ action, generation: this.order.next(), id });
    });
  }

  private newerListEdits(key: string, generation: number) {
    const edits = this.listEdits?.get(key);
    return edits && edits.at(-1)!.generation > generation ? edits : undefined;
  }

  // A null snapshot cannot replay edits. A cursor page cannot replace a stale window.
  private canClearList(key: string, generation: number, staleArgs?: ResolvedArgsPayload) {
    return !this.newerListEdits(key, generation) && !hasCursorArgs(staleArgs);
  }

  private mergeListState(
    key: string,
    generation: number,
    previous: List | undefined,
    page: ReturnType<typeof indexPage>,
    policy: PagePolicy,
  ): List {
    if (this.readAt !== undefined) {
      policy.readAt = this.readAt;
    }
    const next = reconcilePage(
      this.store,
      this.newerListEdits(key, generation),
      generation,
      previous,
      page,
      policy,
    );
    if ('ids' in next) {
      return next;
    }
    void this.invalidateLiveConnection(next.action.view, next.action.connection);
    return this.store.getListState(key) ?? next.list;
  }

  private markNullRoot(versionKey: string) {
    this.rootValues.set(versionKey, null);
    this.restoredRoots.delete(`value:${versionKey}`);
  }

  private undoPreviewResolution?: () => void;

  private readAt?: number | undefined;
  private withResponseWrite<T>(generation: number | 'live', apply: () => T, readAt?: number): T {
    const previous = this.readAt;
    // During a rolling upgrade an older response can fill fields in a newer record.
    if (readAt === undefined && generation !== 'live' && this.store.readTimes) {
      readAt = 0;
    }
    this.readAt = readAt;
    if (readAt !== undefined || this.store.readTimes) {
      this.store.trackReadTime(readAt);
    }
    this.remoteWriteDepth++;
    try {
      return this.order.response(generation, apply);
    } finally {
      this.readAt = previous;
      this.remoteWriteDepth--;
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
  private readonly pendingOptimisticMutations = new Map<
    EntityId,
    Map<Promise<unknown>, 'durable' | 'immediate'>
  >();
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
      since?: number | undefined;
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
  private readonly requestKeys: RequestKeys = new WeakMap();
  private readonly requests = new Map<string, RequestHandles<RequestResult<Roots, Request>>>();
  private readonly requestExecutionOptions = new WeakMap<RequestDescriptor, ReadExecutionOptions>();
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
  // A request stays live through both the render gate and any background read.
  private readonly pendingReads = new Map<RequestDescriptor, number>();
  private readonly persistenceDisposal?: AbortController;
  private readonly persistenceRuntime?: PersistenceRuntime;
  private embedded?: EmbeddedSchema | undefined;
  /** The normalized records and lists shared by this client. */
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
        const generation = this.order.local();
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
              // Removing an entity can update both an owner’s list and its
              // singular relations. Only the list is an incremental edit.
              if (!change.membership || !Array.isArray(this.store.read(change.key)?.[path])) {
                this.order.acceptField(change.key, path.split('.')[0], generation, 'change');
              }
            }
          } else {
            this.order.acceptRecord(change.key, generation);
          }
        } else if (!change.membership) {
          this.order.acceptList(`list:${change.key}`, generation);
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
    () => this.embedded,
  );
  private readonly operationLifetime: OperationLifetime;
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
  private readonly order = new WriteOrder(this.store, this.pendingReads);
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

  /** The attached storage session, if persistence is enabled. */
  readonly persistence?: PersistenceSession;
  /** The cache policy used when a request does not specify a mode. */
  readonly requestMode: RequestMode;
  /** Mutation actions suitable for binding to forms and action hooks. */
  readonly actions: MutationActionsFor<Mutations>;
  /** Calls the mutations registered with this client by name. */
  readonly mutations: MutationFunctionsFor<Mutations>;
  /** @internal */
  hasOptimisticSnapshots = false;
  /** The root definitions used to interpret requests. */
  readonly roots: Roots;

  /** Creates a client with its own cache and subscriptions. */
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
    this.operationLifetime = new OperationLifetime(options.gcReleaseBufferSize ?? 10, () =>
      this.scheduleGarbageCollection(),
    );
    this.hydrationLimits = resolveHydrationLimits(options.hydrationLimits);
    const hydrationScope =
      options.hydrationScope ?? getDefaultHydrationScope(options.roots, options.types ?? []);
    if (typeof hydrationScope !== 'string' || hydrationScope.length === 0) {
      throw new Error(`fate: Hydration scope must be a non-empty string.`);
    }
    this.hydrationScope = hydrationScope as HydrationScope;
    this.persistenceScope = options.persistenceScope ?? hydrationScope;
    this.roots = { ...options.roots } as Roots;
    this.types = new Map(
      (options.types ?? []).map((entity) => [entity.type, { getId, ...entity }]),
    );
    this.transport = options.transport ?? {
      fetchById: async (type) => {
        throw new Error(`fate: No transport configured for '${type}'.`);
      },
    };
    this.embedded = embeddedSchema(this.transport, this.types);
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
          const select = config.kind === 'computed' ? memoScope(config.select) : config.select;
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

  private readContext(context?: ReadContext & { [IsolatedRead]?: boolean }) {
    return normalizationReadContext(
      this.transport,
      this.transport[TracksReadTime] ? { ...context, [ReadTime]: {} } : context,
    );
  }

  private prepareRead(type: string, plan: SelectionPlan, signal?: AbortSignal, value = false) {
    const selection = this.remoteSelection(type, plan.paths, plan);
    const selectionArgs = this.clientState.remoteArgs(type, resolvedArgsFromPlan(plan), plan);
    const context: ReadContext | undefined = selectionArgs
      ? { selectionArgs, signal }
      : signal
        ? { signal }
        : undefined;
    return {
      context: value ? context : this.readContext(context),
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
    if (this.order.networkPending) {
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

    const store = this.store.dehydrate();
    const readAt = this.store.readTimes?.snapshot(this.store, store, this);
    return {
      ...(readAt !== undefined && { readAt }),
      data: encodeHydrationValue(
        {
          ...(missingIds && { missingIds }),
          rootLists: [...this.rootLists].map(([type, keys]) => [type, [...keys]]),
          rootRequests: [...this.rootRequests],
          rootValues: [...this.rootValues],
          store,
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
    if (mode === 'replace' && this.order.networkPending) {
      throw new Error(`fate: Cannot hydrate with 'replace' while requests are pending.`);
    }
    this.store.assertCanHydrate();
    const snapshots = this.refSource?.hydrationData ?? this.hydrationData;
    let decoded = snapshots.get(state);
    if (!decoded) {
      decoded = decodeClientHydrationState(state.data, this.hydrationLimits, true, (key) =>
        this.isClientStateList(key),
      );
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
      readAt: Number.isSafeInteger(state.readAt) && state.readAt! >= 0 ? state.readAt : undefined,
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
    reader.embedded = this.embedded;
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
    return this.operationLifetime.retain(
      request,
      this.requestExecutionOptions.get(request)?.retention,
    );
  }

  /** @internal */
  getPersistenceTypes(): ReadonlyMap<string, TypeConfig> {
    return this.types;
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

  // Older tabs can encounter links to types introduced by a newer client.
  private isKnownServerReference(id: EntityId) {
    const { type } = parseEntityId(id);
    return this.types.has(type) && !this.isClientOwnedType(type);
  }

  /** @internal */
  clientReferenceIds(record: AnyRecord) {
    const ids = new Set<EntityId>();
    this.markRecordReferences(record, (id) => {
      if (this.isKnownServerReference(id)) {
        ids.add(id);
      }
    });
    return ids;
  }

  /** @internal */
  hasClientReference(id: EntityId) {
    return (
      this.isKnownServerReference(id) &&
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

  // Earlier clients saved repeated edges in both cached lists and queued mutation bases.
  private restoredList(key: string, list: List): List {
    if (list.ids.length < 2) {
      return list;
    }
    const seen = new Set(list.ids);
    if (seen.size === list.ids.length || this.isClientStateList(key)) {
      return list;
    }
    const next = compactPage(list);
    const owner = parseListKey(key);
    if (owner) {
      const field = argumentFieldKey(owner.field, owner.hash);
      const refs = this.store.read(owner.ownerId)?.[field];
      // A preview can share its field with a different, larger window.
      const members = memberIds(list);
      if (
        Array.isArray(refs) &&
        refs.length === members.length &&
        refs.every((ref, index) => isNodeRef(ref) && getNodeRefId(ref) === members[index])
      ) {
        this.store.merge(owner.ownerId, { [field]: createNodeRefsForIds(memberIds(next), refs) }, [
          field,
        ]);
      }
    }
    return next;
  }

  /** @internal Merge a small disk read beneath optimistic layers. */
  restorePersistenceData(state: ClientHydrationState) {
    // Disk data has no server clock. Verify it on first registration.
    if (this.transport[TracksReadTime]) {
      this.store.trackReadTime(0);
    }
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
        const merged = existing
          ? mergePreservingExisting(
              record,
              existing,
              (key) => this.store.hasCoverage(id, key),
              reconcile,
            )
          : record;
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
          undefined,
          false,
          this.store.readTimes ? 0 : undefined,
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
          this.store.setList(key, this.restoredList(key, list));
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

  private insertIntoRootLists(
    type: string,
    entityId: EntityId,
    insert: ResolvedInsertion['position'],
  ) {
    const listNames = this.rootLists.get(type);
    if (!listNames) {
      return;
    }

    for (const key of listNames) {
      const listState = this.store.getListState(key);
      if (!listState) {
        continue;
      }

      this.recordListEdit(key, entityId, insert);
      const next = applyEdit(listState, entityId, insert);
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

  /** Mark changed records and lists stale without starting a request. */
  invalidate(targets: ReadonlyArray<InvalidationTarget>) {
    this.invalidateMutationTargets(this.resolveMutationInvalidation(targets));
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
  invalidateMutationTargets({
    invalidate,
    invalidateRecords,
  }: Pick<MutationCommand, 'invalidate' | 'invalidateRecords'>) {
    if (!this.store.isPreviewing && (invalidate || invalidateRecords)) {
      this.store.update(() => {
        for (const key of invalidate ?? []) {
          if (this.isClientStateList(key)) {
            continue;
          }
          const list = this.store.getListState(key);
          if (list) {
            const generation = this.order.invalidate(`list:${key}`);
            this.order.apply(generation, () => this.store.setList(key, { ...list, stale: true }));
          }
        }
        for (const id of invalidateRecords ?? []) {
          const entityId = this.resolveEntityId(id);
          const { type } = parseEntityId(entityId);
          if (this.clientState.localTypes.has(type)) {
            continue;
          }
          const generation = this.order.invalidate(`entity:${entityId}`);
          // An absent record has no paths for the store to invalidate.
          if (this.missingIds?.delete(entityId)) {
            this.requestRevision++;
          }
          this.order.acceptRecord(entityId, generation);
          this.order.apply(generation, () =>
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

  private requestInvalidation(request: RequestDescriptor, since = 0) {
    if (this.order.lastInvalidation <= since) {
      return 0;
    }
    let version = 0;
    for (const dependency of this.requestDependencies(request, true)) {
      version = Math.max(version, this.order.invalidatedAt(dependency));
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
  removeMutationTargets(targets: ReadonlyArray<ResolvedRemoval> | undefined) {
    for (const { list, node } of targets ?? []) {
      const owner = list.root ? list.owner : this.resolveEntityId(list.owner);
      const target =
        owner === list.owner
          ? list
          : { ...list, key: getListKey(owner, list.field, list.hash), owner };
      const entityId = this.resolveEntityId(node);
      this.deleteConnectionEdge(target, entityId);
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
      if (this.isNullConnection(metadata)) {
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
      if (this.isNullConnection(list)) {
        continue;
      }
      const previous = this.store.getListState(list.key) ?? { ids: [], unloaded: true };
      this.recordListEdit(list.key, entityId, position);
      const next = applyEdit(previous, entityId, position);
      if (next !== previous) {
        this.store.editList(() => {
          this.publishMembers(list, previous, next, entityId, position);
        });
      }
    }
  }

  /** @internal Follow client field dependencies through schema-backed value objects. */
  selectionField(type: string, field: string) {
    const descriptor = this.types.get(type)?.fields?.[field];
    if (descriptor && (descriptor === 'scalar' || !('embedded' in descriptor))) {
      return descriptor;
    }
    return this.embedded && embeddedRelation(this.embedded, type, field);
  }

  /** Looks up the identity and relation settings for an entity type. */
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
  validatePersistence(key?: string, command?: MutationCommand): void {
    if (command || this.mutationEntities?.size) {
      this.requireDurableMutationTransport(key);
    }
    if (!command) {
      return;
    }
    const { entity, optimistic, plan } = command;
    if (this.aliases && plan && hasAliases(plan.paths)) {
      const paths = optimistic
        ? new Set([...plan.paths, ...collectImplicitSelectedPaths(optimistic)])
        : plan.paths;
      this.aliases.validateMutationSelection?.(
        command.key,
        entity === '__value__' ? paths : this.remoteSelection(entity, paths, plan),
      );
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
    this.validatePersistence(command.key, command);
    return this.persistenceRuntime.mutate(command, onPersisted);
  }

  /** @internal */
  persistClientMutation<T>(
    run: (commit: (apply: () => void) => void | Promise<void>, onRemote?: () => void) => Promise<T>,
    persistence: Pick<PromiseWithResolvers<void>, 'reject' | 'resolve'>,
  ) {
    if (!this.persistenceRuntime?.mutateClient) {
      persistence.reject(new Error('fate: This mutation is not persisted locally.'));
      return run((apply) => apply());
    }
    return this.persistenceRuntime.mutateClient((commit, onRemote) =>
      run(async (apply) => {
        await commit(apply);
        persistence.resolve();
      }, onRemote),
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

  /** Runs a mutation through the transport with the requested selection. */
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

  /** Merges the selected fields of a record into the normalized store. */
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
      const { data, kind, plan, prefix } = operation;
      const remote = kind === 'remote';
      if (data === null) {
        deleted.add(entityId);
        continue;
      }
      // Preserve staged ordering: later replacements may recreate a deleted ID.
      flushDeleted();
      // Another tab can have created or deleted the target during mutateRemote.
      // Check staged operations in order, before persisting any part of the action.
      if (this.store.isPreviewing) {
        if (kind === 'create' && this.store.confirmedRecord(entityId)) {
          throw new Error(`fate: Client record '${entityId}' already exists.`);
        }
        if (kind === 'update' && !this.store.confirmedRecord(entityId)) {
          throw new Error(`fate: Cannot update missing client record '${entityId}'.`);
        }
      }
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
          const generation = this.order.local();
          if (this.restoredFields.has(entityId)) {
            this.confirmRestoredFields(entityId, new Set(keys));
          }
          for (const key of keys) {
            this.order.acceptField(entityId, key, generation);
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

  /** @internal Commit selected entities without storing or altering the payload. */
  writeMutationPayload(key: string, result: unknown, plan: SelectionPlan) {
    const schema = this.embedded;
    const type = schema?.mutationType(key);
    if (!schema || !type || !result || this.isClientMutation(key)) {
      return;
    }
    const context = createNormalizationContext();
    const commit = (entity: string, child: unknown, path: string) => {
      let select: ReadonlySet<string> = plan.paths;
      for (const field of path ? path.split('.') : []) {
        select = embeddedSelection(context, select).get(field) ?? emptySet;
      }
      const write = (value: unknown) => {
        if (isRecord(value) && !isFieldFailure(value)) {
          this.writeEntity(
            entity,
            this.clientState.sanitize(entity, value),
            select,
            plan,
            path,
            undefined,
            context,
          );
        }
      };
      if (Array.isArray(child)) {
        for (const item of child) {
          write(item);
        }
      } else {
        write(child);
      }
      return child;
    };
    this.withMutationWrite(plan, () =>
      this.store.batch(() => mapEmbeddedEntities(schema, type, result, commit, '')),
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

  /** Removes a record by type and ID, respecting the supplied revision. */
  deleteRecord(type: string, id: string | number, revision?: number) {
    this.deleteRecords(new Set([toEntityId(type, id)]), revision);
  }

  /** @internal Only a versioned deletion can be compared to a pending mutation receipt.
   * A by-ID miss has no revision, even if an earlier incarnation was deleted. */
  hasVersionedDeletion(id: EntityId) {
    return (
      !this.missingIds?.has(id) &&
      (this.store.deletionRevision(id) ?? this.store.incarnationFloor(id)) !== undefined
    );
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

  private deleteRecords(ids: Iterable<EntityId>, revision?: number | 'missing') {
    // An omitted ID isn't a deletion event. A later read may see the same
    // revision again, and newer list responses must be able to include it.
    const missing = revision === 'missing';
    const versionedDeletion = isSnapshotRevision(revision) ? revision : undefined;
    this.hasOptimisticSnapshots ||= versionedDeletion !== undefined;
    return this.store.update(() => {
      const deleted = new Set<EntityId>();
      for (const entityId of ids) {
        const previousDeletion = this.store.deletionRevision(entityId);
        const current =
          missing || !this.hasOptimisticSnapshots || this.store.isRecordingOptimistic
            ? undefined
            : latestOptimisticRevision(this.store.read(entityId));
        const next = missing
          ? this.store.incarnationFloor(entityId)
          : (versionedDeletion ?? current);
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
      if (!missing && this.order.networkPending && !this.store.isRecordingOptimistic) {
        for (const id of deleted) {
          for (const key of this.store.getListKeysForEntity(id)) {
            this.recordListEdit(key, id, 'delete');
          }
        }
      }
      this.store.editList(() => this.store.removeReferencesToMany(deleted, this.viewDataCache));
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

  /** Creates a reference to an entity for a particular view. */
  ref<T extends Entity>(
    type: T['__typename'],
    id: string | number,
    view: View<T, Selection<T>>,
  ): ViewRef<T['__typename']> {
    return this.stableRefWithViewNames(type, id, getViewNames(view));
  }

  /** Creates a reference for a root connection and its selection. */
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
    const selection = isRecord(node) ? (node as View<any, any>) : rootView;
    return this.stableRefWithViewNames(type, id, getRootViewNames(selection));
  }

  /** @internal Distinguish a known null connection from a cache miss. */
  isNullConnection(connection: ConnectionMetadata) {
    return connection.root
      ? this.rootValues.get(`list:${connection.key}`) === null
      : this.store.read(connection.owner)?.[argumentFieldKey(connection.field, connection.hash)] ===
          null;
  }

  /** @internal Project list rows with the same field and window semantics as their parent view. */
  readConnectionRows(
    list: List,
    metadata: RowConnection,
    view: View<any, any>,
    previous?: ConnectionRows,
  ) {
    const coverage = new ViewCoverageBuilder();
    const context = metadata[inlineRows];
    let readNode: (id: EntityId, before?: ListNode) => ListNode;
    const finish = (snapshot: ConnectionRows['snapshot']) => {
      const dependencies = this.viewDataCache.capture(coverage, previous?.dependencies);
      return {
        coverage,
        dependencies,
        isCurrent: () => this.viewDataCache.isCurrent(dependencies),
        list,
        snapshot,
      };
    };
    const failed = (errors: ReadonlyArray<FieldError>) =>
      finish({
        ids: [],
        pagination: { hasNext: false, hasPrevious: false },
        rowErrors: context?.plan.boundaries?.has(context.path) ? errors : undefined,
        rows: [],
      });
    let local: ViewDependencies | undefined;
    if (context) {
      const { entityId, localPath, node, partial, path, plan, ref, scope, tag } = context;
      const reader = this.createViewReader(context.view, ref, entityId, plan, partial, scope, {
        coverage,
        previous,
      });
      // A boundary around the whole connection also owns failures in masked children.
      if (reader.boundaryPlan?.boundaries?.has(path)) {
        const owner = this.store.read(metadata.owner);
        if (owner) {
          const errors = selectedErrors(
            owner,
            reader.boundaryPlan,
            this.store,
            metadata.owner,
            scope,
            path,
            coverage,
            context.prefix,
          );
          if (errors) {
            return failed(errors);
          }
        }
      }
      readNode = (id, before) => reader.readRow(id, node, path, before, tag, localPath);
    } else {
      const plan = this.clientState.fieldErrorPlan(metadata.type, getSelectionPlan(view, null));
      const scope = getViewSignature(view);
      const { items } = view as { items: { node: ErrorBoundary<View<any, any>> } };
      const names = getRootViewNames(items.node.selection);
      readNode = (id, before) => {
        const entity = parseEntityId(id);
        const ref = this.stableRefWithViewNames(entity.type, entity.id, names);
        return this.listNodeResult(id, ref, plan, scope, coverage, before);
      };
      if (previous && ![...plan.paths].some((path) => path.includes('.'))) {
        local = previous.dependencies;
      }
    }
    const prior =
      previous?.snapshot instanceof Error || previous?.snapshot.rowErrors
        ? undefined
        : previous?.snapshot;
    const sameList = list === previous?.list;
    try {
      const rows = getListEntries(list).map(({ cursor, id }, index) => {
        // Appending a page preserves existing rows. Pending insertions can offset the ids.
        const before =
          sameList ||
          (prior &&
            !prior.pendingBeforeIds?.length &&
            prior.ids[index] === id &&
            prior.rows[index]?.cursor === cursor)
            ? prior?.rows[index]
            : undefined;
        if (local && before && this.viewDataCache.unchangedEntity(id, local)) {
          const fields = previous?.coverage.get(id);
          if (fields) {
            coverage.merge(id, fields);
            return before;
          }
        }
        const node = readNode(id, before?.node);
        if (context?.cacheOnly) {
          this.markCacheOnly(node);
        }
        return before && node === before.node ? before : { cursor, node };
      });
      return finish(
        sameList && prior && recycleViewResult(rows, prior.rows) === prior.rows
          ? prior
          : { ...list, rows },
      );
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      // Keep the fields visited before a failure subscribed so a later write can recover.
      return context && metadata.boundary && isFieldFailure(error)
        ? failed(error.errors)
        : finish(error);
    }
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
    return rowResult(mode, ref, errors, previous);
  }

  /** @internal A retained reader can still hold a ref to a deleted record. */
  isViewRefDeleted(ref: ViewRef<string> | Deferred<unknown>) {
    const id = isDeferred(ref)
      ? getDeferredMetadata(ref).owner
      : toEntityId(ref.__typename, ref.id);
    return this.store.isRecordDeleted(this.resolveEntityId(id, ref));
  }

  /** Reads the fields a view selects from a reference. */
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

  /** Watch selected fields in the cache. The parent request owns loading and retention. */
  observeView<V extends View<any, any>>(
    view: V,
    ref: ViewRef<ViewEntityName<V>>,
    options?: { live?: boolean },
  ): ViewObserver<ViewData<ViewEntity<V>, ViewSelection<V>>> {
    return createViewObserver(
      this.store,
      () => this.peekView(view, ref),
      () => {
        const status = this.persistence?.getSnapshot().status;
        return this.store.isRebasing ||
          this.store.isInTransaction ||
          status === 'restoring' ||
          status === 'disposed'
          ? undefined
          : this.requestRevision;
      },
      (notify) => {
        // A missing or failed view has no snapshot coverage yet. Follow the
        // same dependencies as a request until we can subscribe to fields.
        const plan = getSelectionPlan(resolveView(view, ref), ref);
        const dependencies = new Set<string>();
        this.missingForSelection(
          this.resolveEntityId(toEntityId(ref.__typename, ref.id), ref),
          plan.paths,
          plan,
          dependencies,
        );
        const stops: Array<() => void> = [];
        for (const dependency of dependencies) {
          const key = dependency.slice(dependency.indexOf(':') + 1);
          stops.push(
            dependency.startsWith('entity:')
              ? this.store.subscribe(key, notify)
              : this.store.subscribeList(key, notify),
          );
        }
        const stopRestore = this.persistence?.subscribe(notify);
        return () => {
          for (const stop of stops) {
            stop();
          }
          stopRestore?.();
        };
      },
      options?.live ? () => this.subscribeLiveView(view, ref) : undefined,
    );
  }

  /** @internal Check a disconnected reader without resolving or fetching its selection. */
  hasCachedView(view: View<any, any>, ref: ViewRef<string>) {
    const id = toEntityId(ref.__typename, ref.id);
    return (
      this.resolveEntityId(id, ref) === id &&
      !!this.viewDataCache.get(id, resolveView(view, ref), ref)
    );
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
    const id = ref.id;
    const type = ref.__typename;
    if (id == null) {
      const received = Object.keys(ref).length > 0 ? `'${JSON.stringify(ref)}'` : 'an empty object';

      throw new InvalidViewError(
        `fate: Invalid view reference. Expected 'id' to be provided as part of the reference, received ${received}. Did you forget to spread the correct view into its parent or pass the wrong ref to 'useView'?`,
      );
    }

    if (type == null) {
      throw new InvalidViewError(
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
        throw new InvalidViewError(
          `fate: View parameters do not match the reference. Expected '${[...viewNames].join("', '")}', received '${received}'. Bind parameters in the parent request or view, then read the existing binding with useView(ViewDefinition, ref) instead of useView(ViewDefinition(parameters), ref). If the reference carries multiple bindings of this view, use named fragment aliases or an explicitly matching binding.`,
        );
      }

      throw new InvalidViewError(
        `fate: Invalid view reference. Expected the provided ref to include the view(s) '${[...viewNames].join("', '")}', received '${received}'. You can fix this issue by spreading the correct view into its parent so fate can create the correct view refs for you.`,
      );
    }

    const status = this.persistence?.getSnapshot().status;
    const persistence = status === 'error' ? undefined : this.persistence;
    if (cacheOnly && persistence && status !== 'ready') {
      return undefined;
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
          () => waitForRestore(persistence),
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

  /** Resolves deferred data and records which fields the snapshot covers. */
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

        // Release the wait before re-reading. A client-assigned ID can keep the same key.
        const promise = Promise.all(pendingOptimistic)
          .finally(() => this.pendingDeferred.delete(key))
          .then(() => this.readDeferred(deferred));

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

  /** Throws if the transport cannot subscribe to individual entities. */
  assertLiveViewSupport() {
    if (!this.transport.subscribeById) {
      throw new Error(
        `fate: transport does not support live views. Please provide a 'subscribeById' implementation in your transport.`,
      );
    }
  }

  /** Throws if the transport cannot subscribe to connection changes. */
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

  /** Listens for updates to the entity selected by a live view. */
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
    const paths = this.clientState.definitions.size
      ? this.clientState.expand(type, plan.paths, true, plan)
      : plan.paths;
    if (this.clientState.localTypes.has(type) || !paths.size) {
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
        expandRefetchSelection(this.types, type, paths),
        this.clientState.remoteArgs(type, args, plan),
        {
          [LiveAliasPaths]: paths,
          [LiveSince]: this.store.readTimes?.since(this.store, entityId, paths, plan),
          [ReconcilesLiveUpdates]: true,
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
            const select = liveSelect ? new Set(liveSelect) : plan.paths;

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
              const generation = this.order.next();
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
                this.withResponseWrite(
                  result.generation,
                  () => this.write(type, result.record as AnyRecord, plan.paths, plan, 'none'),
                  result.readAt,
                );
                return;
              }
              // A miss deletes the whole record, so any newer field wins.
              if (!this.order.allowsFields(entityId, generation)) {
                return;
              }
              if (this.order.acceptRecord(entityId, generation)) {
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

  private liveListPaths(connection: ConnectionMetadata, plan: SelectionPlan) {
    return this.clientState.definitions.size
      ? new Set(this.clientState.remoteSelection(connection.type, plan.paths, plan))
      : plan.paths;
  }

  /** Listens for changes to a connection and its selected rows. */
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
      // Different starting cursors share a topic. The first registration
      // couldn't check changes before its own window was read.
      if (existing.since !== undefined) {
        for (const reader of connections) {
          if (reader !== target && reader.connection.key === connection.key) {
            return dispose;
          }
        }
        const list = this.store.readConfirmedList(connection.key);
        const since =
          list &&
          this.store.readTimes?.since(this.store, list, this.liveListPaths(connection, plan), plan);
        if (since !== undefined && since < existing.since) {
          void this.refreshLiveConnection(view, connection, {
            readers: [target],
            signal: this.persistenceDisposal?.signal,
          }).catch((error) => this.reportLiveError(error));
        }
      }
      return dispose;
    }

    // Page sizes share a cache entry. Only compare explicit sizes since
    // the server determines the size when no limit is provided.
    const wider = (a: LiveConnectionTarget, b: LiveConnectionTarget) =>
      a.pageLimit !== null && b.pageLimit !== null && b.pageLimit > a.pageLimit ? b : a;
    const getTargets = () => {
      if (connections.size <= 1) {
        return connections;
      }
      const widest = new Map<string, LiveConnectionTarget>();
      for (const target of connections) {
        const { key } = target.connection;
        const current = widest.get(key);
        widest.set(key, current ? wider(current, target) : target);
      }
      return widest.values();
    };

    // A burst needs one trailing read. Recompute the mounted windows before
    // each pass, and let reconnect recovery supersede a stalled refresh.
    let pending: { dirty: boolean } | undefined;
    const invalidate = () => {
      if (pending) {
        pending.dirty = true;
        return;
      }
      const pass = { dirty: false };
      pending = pass;
      void Promise.all(
        Array.from(getTargets(), ({ connection, view }) =>
          this.invalidateLiveConnection(view, connection),
        ),
      ).then(() => {
        if (pending !== pass) {
          return;
        }
        pending = undefined;
        if (pass.dirty && connections.size && !this.persistenceDisposal?.signal.aborted) {
          invalidate();
        }
      });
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
    let since: number | undefined;
    let unsubscribe: () => void;
    try {
      const paths = this.liveListPaths(connection, plan);
      const list = this.store.readConfirmedList(connection.key);
      since = list && this.store.readTimes?.since(this.store, list, paths, plan);
      unsubscribe = this.dispatch.subscribeConnection!(
        connection.procedure,
        connection.type,
        connectionArgs,
        expandRefetchSelection(this.types, connection.type, paths),
        this.clientState.remoteArgs(connection.type, resolvedArgsFromPlan(plan), plan),
        {
          [LiveAliasPaths]: paths,
          [LiveSince]: since,
          onClose: close,
          onError: (error) => {
            if (!this.persistenceDisposal?.signal.aborted) {
              this.reportLiveError(error);
              if (error instanceof FateLiveListError && isAccessRefusal(error)) {
                close();
              }
            }
          },
          [ReconcilesLiveUpdates]: true,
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
            if (event.type === 'invalidate') {
              invalidate();
              return;
            }
            if (event.type === 'updateNode') {
              const { cursor, node } = event.edge;
              if (
                !cursor ||
                !isRecord(node) ||
                (typeof node.id !== 'string' && typeof node.id !== 'number') ||
                pending ||
                !connections.size
              ) {
                invalidate();
                return;
              }
              const id = toEntityId(event.nodeType, node.id);
              for (const { connection } of getTargets()) {
                const list = this.store.getListState(connection.key);
                if (!list || list.cursors?.[list.ids.indexOf(id)] !== cursor) {
                  invalidate();
                  return;
                }
              }
              this.store.update(() =>
                this.withResponseWrite('live', () =>
                  this.write(event.nodeType, node, plan.paths, plan, 'none'),
                ),
              );
              return;
            }
            for (const { connection, view } of getTargets()) {
              this.applyLiveConnectionEvent(view, connection, plan, event);
            }
          },
          onRecover: async (signal) => {
            pending = undefined;
            const groups = Map.groupBy(connections, ({ connection }) => connection.key);
            await Promise.all(
              Array.from(groups.values(), (readers) => {
                const { connection, view } = readers.reduce(wider);
                return this.refreshLiveConnection(view, connection, { readers, signal });
              }),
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
    this.liveSubscriptions.set(key, { connections, count: 1, since, unsubscribe });
    return dispose;
  }

  private applyLiveConnectionEvent<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    plan: SelectionPlan,
    event: Exclude<FateLiveConnectionEvent, { type: 'invalidate' }> & {
      [LiveAliasPaths]?: ReadonlySet<string>;
    },
  ) {
    return this.store.update(() => {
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
        this.write(nodeType, nodeRecord, event[LiveAliasPaths] ?? plan.paths, plan, 'none'),
      );
      if (!this.canReferenceEntity(entityId, nodeRecord)) {
        return;
      }
      const previous = this.store.getListState(connection.key);
      const action = {
        connection,
        cursor: event.edge.cursor,
        targetCursor: event.targetCursor,
        type: event.type,
        view,
      };
      // A late edge cannot reopen a null connection. A pending read may
      // return a page, so keep the edge for that read's reconciliation.
      if (!previous && this.isNullConnection(connection)) {
        this.recordListEdit(connection.key, entityId, action);
        return;
      }
      const list = previous ?? { ids: [] };
      const next = applyEdit(list, entityId, action);
      if (!next) {
        void this.invalidateLiveConnection(view, connection);
        return;
      }
      this.recordListEdit(connection.key, entityId, action);
      this.store.editList(() => {
        this.publishMembers(connection, list, next, entityId, action);
      });
    });
  }

  private invalidateLiveConnection<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
  ) {
    return this.refreshLiveConnection(view, connection).catch((error) =>
      this.reportLiveError(error),
    );
  }

  private async refreshLiveConnection<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    recovery?: LiveRecovery,
  ) {
    const args = connection.args ?? {};
    const { direction } = getPaginationArgsInfo(args);
    const token = ++this.liveConnectionInvalidationToken;
    this.liveConnectionInvalidations.set(connection.key, token);
    try {
      await this.loadConnectionPage(view, connection, args, {
        direction,
        invalidation: token,
        recovery,
      });
    } finally {
      if (this.liveConnectionInvalidations.get(connection.key) === token) {
        this.liveConnectionInvalidations.delete(connection.key);
      }
    }
  }

  private deleteConnectionEdge(connection: ConnectionMetadata, entityId: EntityId) {
    this.recordListEdit(connection.key, entityId, 'delete');
    this.store.editList(() => {
      const listState = this.store.getListState(connection.key);
      const next = listState && applyEdit(listState, entityId, 'delete');
      this.publishMembers(
        connection,
        listState,
        next && areListStatesEqual(listState, next) ? listState : next,
        entityId,
        'delete',
      );
    });
  }

  private publishMembers(
    connection: ConnectionMetadata,
    previous: List | undefined,
    next: List | undefined,
    id: EntityId,
    action: ListEdit['action'],
  ) {
    if (next && next !== previous) {
      this.store.setList(connection.key, next);
    }
    if (connection.root || next?.unloaded) {
      return;
    }
    const key = argumentFieldKey(connection.field, connection.hash);
    const current = this.store.read(connection.owner)?.[key];
    // A retained list can outlive its owner or a failed field refresh.
    if (!Array.isArray(current)) {
      return;
    }
    // A pending preview insertion may already belong to the plain list.
    // Only relocate the owner's reference if the preview introduced it.
    const movePending =
      typeof action !== 'string' &&
      previous !== next &&
      !!(previous?.pendingBeforeIds?.includes(id) || previous?.pendingAfterIds?.includes(id)) &&
      !(
        connection.hash &&
        key === connection.field &&
        this.store.getListState(getListKey(connection.owner, key))?.ids.includes(id)
      );
    const refs = editMemberRefs(current, next, id, action, movePending);
    if (refs === current) {
      return;
    }
    this.viewDataCache.invalidate(connection.owner);
    this.store.merge(connection.owner, { [key]: refs }, [key]);
  }

  /** Tracks an in-flight write against the entity it updates optimistically. */
  registerPendingOptimisticMutation(
    entityId: EntityId,
    promise: Promise<unknown>,
    delivery: 'durable' | 'immediate' = 'immediate',
  ) {
    let entries = this.pendingOptimisticMutations.get(entityId);
    if (!entries) {
      entries = new Map();
      this.pendingOptimisticMutations.set(entityId, entries);
    }

    const trackedPromise = promise.catch(() => undefined);
    entries.set(trackedPromise, delivery);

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

  /** Associates an optimistic entity with the ID returned by the server. */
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
    if (!pending) {
      return null;
    }
    const waits = [];
    const confirmed = this.store.confirmedRecord(entityId);
    for (const [promise, delivery] of pending) {
      if (delivery === 'immediate') {
        waits.push(promise);
      } else if (!confirmed) {
        // Durable writes are ordered. Recheck identity after the first one
        // settles so a later edit cannot block a read after creation.
        return [promise];
      }
    }
    return waits.length ? waits : null;
  }

  /** Loads a page of a connection using the supplied view. */
  async loadConnection<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    args: Record<string, unknown>,
    options: { direction?: 'forward' | 'backward' } = {},
  ) {
    const key = connection.windowKey ?? getListWindowKey(connection.args);
    // Extend the confirmed list so pending optimistic changes can still be rolled back.
    const initial = this.store.readConfirmedList(connection.key);
    const previous = getListWindow(initial, connection.args, key);
    const initialWindow = initial?.windows?.[key];
    const response = await this.loadConnectionPage(view, connection, args, options);
    const current = this.store.readConfirmedList(connection.key);
    if (
      !current ||
      !response.page ||
      (connection.args?.first === undefined && connection.args?.last === undefined)
    ) {
      return this.store.getListState(connection.key);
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
    this.order.paginate(
      connection.key,
      this.order.listVersion(connection.key) ?? this.order.current,
      () => this.store.setListWindow(connection, current, key, window),
    );
    return this.store.getListState(connection.key);
  }

  /** @internal */
  async loadConnectionPage<V extends View<any, any>>(
    view: V,
    connection: ConnectionMetadata,
    args: Record<string, unknown>,
    options: ConnectionPageOptions = {},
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
      refresh: this.order.refreshVersion(connection.key),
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

  private prepareConnectionRead(
    connection: ConnectionMetadata,
    plan: SelectionPlan,
    signal?: AbortSignal,
  ) {
    if (connection.root) {
      if (!this.transport.fetchList) {
        throw new Error(
          `fate: transport does not support list fetching. Please add support for 'fetchList' in your transport.`,
        );
      }
      return { ...this.prepareRead(connection.type, plan, signal), nodeSelection: plan.paths };
    }
    const owner = parseEntityId(connection.owner);
    const nodeSelection = this.clientState.expand(connection.type, plan.paths, false, plan);
    const parentSelection = new Set<string>();
    for (const path of nodeSelection) {
      parentSelection.add(connection.field + '.' + path);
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
    const parentPlan = boundaries
      ? { ...plan, args: new Map(), boundaries, paths: parentSelection }
      : undefined;
    return { nodeSelection, owner, parentPlan, parentSelection };
  }

  private async loadConnectionInternal(
    connection: ConnectionMetadata,
    requestArgs: Record<string, unknown>,
    { argsPayload, plan }: ReturnType<typeof resolveSelectionPlan>,
    options: ConnectionPageOptions = {},
  ) {
    let receivedPage: List | undefined;
    let readAt: number | undefined;
    let unstamped = false;
    let generation = this.order.next();
    const direction = options.direction ?? 'forward';
    const { invalidation, recovery } = options;
    const recoverySignal = recovery?.signal;
    throwIfAborted(recoverySignal);
    const replacing = invalidation !== undefined;
    const isPage = !replacing && getPaginationArgsInfo(requestArgs).hasCursorArg;
    const listVersionKey = `list:${connection.key}`;
    const refreshVersion = this.order.refreshVersion(connection.key);
    const acceptsList = () =>
      (!replacing || this.liveConnectionInvalidations.get(connection.key) === invalidation) &&
      this.order.allowsPage(connection.key, generation, isPage, refreshVersion);
    const applyResponse = <T>(apply: () => T) =>
      this.withResponseWrite(
        generation,
        () => (isPage ? this.order.paginate(connection.key, generation, apply) : apply()),
        readAt,
      );
    const target = this.prepareConnectionRead(connection, plan, recoverySignal);
    const { nodeSelection, owner } = target;
    const current = () => ({ list: this.store.getListState(connection.key), page: receivedPage });
    const recovering = recovery && this.store.getListState(connection.key);
    const backward = direction === 'backward';
    let args = argsPayload;
    // A zero-row preview can share a connection with a paginated reader.
    if (recovering?.ids.length && getConnectionPageLimit(args, direction) === 0) {
      const limit = backward ? recovering.backwardPageLimit : recovering.forwardPageLimit;
      args = { ...args, [backward ? 'last' : 'first']: limit || 1 };
    }
    const initialArgs = args;
    const applyPages = (pages: Array<ConnectionPage>) => {
      let pagination = pages[0].pagination;
      if (pages.length > 1) {
        const first = pages[0].pagination;
        const last = pages.at(-1)!.pagination;
        pagination = {
          hasNext: !!last?.hasNext,
          hasPrevious: !!first?.hasPrevious,
          nextCursor: last?.nextCursor,
          previousCursor: first?.previousCursor,
        };
      }
      applyResponse(() =>
        this.store.update(() => {
          const incomingIds: Array<EntityId> = [];
          const incomingCursors: Array<string | undefined> = [];
          const nodeType = owner
            ? this.getListNodeType(owner.type, connection.field)
            : connection.type;
          for (const { input, items, pagination: info } of pages) {
            for (let index = 0; index < items.length; index++) {
              const { cursor, node } = items[index];
              const id = this.writeEntity(
                nodeType,
                node as AnyRecord,
                nodeSelection,
                plan,
                null,
                'none',
                undefined,
                input,
              );
              if (!this.store.read(id) || !this.canReferenceEntity(id, node as AnyRecord)) {
                continue;
              }
              incomingIds.push(id);
              incomingCursors.push(
                cursor ??
                  (index === 0 ? info?.previousCursor : undefined) ??
                  (index === items.length - 1 ? info?.nextCursor : undefined),
              );
            }
          }
          if (!acceptsList() || (owner && !this.order.allowsRecord(connection.owner, generation))) {
            return;
          }
          const page = indexPage(incomingIds, incomingCursors, pagination);
          receivedPage = {
            cursors: page.cursors,
            ids: page.ids,
            pagination,
            repeats: page.repeats,
          };
          const previous = replacing ? undefined : this.store.getListState(connection.key);
          const nextListState = this.mergeListState(
            connection.key,
            generation,
            previous,
            page,
            owner
              ? {
                  ...getPaginationMergeInfo(initialArgs, isPage),
                  direction,
                  hasCursorArg: true,
                  replace: true,
                }
              : {
                  ...getPaginationMergeInfo(recovery ? initialArgs : requestArgs, isPage),
                  refreshStale: true,
                  replace: true,
                },
          );
          if (!owner) {
            this.rootValues.delete(listVersionKey);
            if (!filterConnectionArgs(connection.args)) {
              this.registerRootList(connection.type, connection.key);
            }
          }
          const next = recovering
            ? restoreWindows(recovering, nextListState, initialArgs, backward, pages.length)
            : nextListState;
          if (next !== nextListState) {
            this.store.readTimes?.copy(nextListState, next);
          }
          this.store.setList(connection.key, next);
          if (owner) {
            const key = argumentFieldKey(connection.field, connection.hash);
            const nextField = createNodeRefsForIds(
              memberIds(nextListState),
              this.store.read(connection.owner)?.[key],
            );
            this.viewDataCache.invalidate(connection.owner);
            this.store.merge(connection.owner, { [key]: nextField }, [key]);
          }
        }),
      );
    };
    const readPage = async (
      args: typeof argsPayload,
      isolated = false,
    ): Promise<ConnectionPage | undefined> => {
      let page: ConnectionPage;
      if (!owner) {
        const { selection } = target;
        const context = isolated
          ? normalizationReadContext(this.transport, {
              ...target.context,
              [IsolatedRead]: true,
              signal: recoverySignal,
            })
          : target.context;
        let result;
        try {
          result = await this.dispatch.fetchList!(
            connection.field,
            selection,
            args,
            ...(context ? [context] : []),
          );
        } catch (error) {
          result = this.recoverResponse<Awaited<ReturnType<NonNullable<Transport['fetchList']>>>>(
            error,
            plan,
            connection.type,
          );
        }
        throwIfAborted(recoverySignal);
        this.assertPersistenceActive();
        readAt = context?.[ReadTime]?.at;
        if (!result?.items) {
          if (
            result === null &&
            replacing &&
            acceptsList() &&
            this.canClearList(connection.key, generation)
          ) {
            this.markNullRoot(listVersionKey);
            applyResponse(() => this.store.restoreList(connection.key));
          }
          return;
        }
        page = {
          input: normalizationInput(result),
          items: result.items,
          pagination: result.pagination,
        };
      } else {
        const [response] = await this.fetchEntities(
          owner.type,
          [owner.id],
          target.parentSelection,
          generation,
          recoverySignal,
          target.parentPlan,
          scopeArgsPayload(args, connection.field, plan),
          isolated,
        );
        throwIfAborted(recoverySignal);
        this.assertPersistenceActive();
        generation = response?.generation ?? generation;
        if (response?.readAt === undefined) {
          unstamped = true;
        } else {
          readAt = Math.min(readAt ?? Infinity, response.readAt);
        }
        if (unstamped && readAt !== undefined) {
          readAt = 0;
        }
        const record = response?.record;
        if (!record || typeof record !== 'object') {
          return;
        }
        const parentInput = normalizationInput(record);
        const value = parentInput
          ? parentInput.get(record as AnyRecord, connection.field)
          : (record as AnyRecord)[connection.field];
        if (
          isFieldFailure(value) ||
          (value === null && replacing && this.canClearList(connection.key, generation))
        ) {
          const key = argumentFieldKey(connection.field, connection.hash);
          if (
            acceptsList() &&
            this.order.allowsRecord(connection.owner, generation) &&
            this.order.acceptField(connection.owner, key, generation)
          ) {
            applyResponse(() =>
              this.store.update(() => {
                if (value === null) {
                  this.store.restoreList(connection.key);
                }
                this.store.merge(connection.owner, { [key]: value }, [key]);
              }),
            );
          }
          return;
        }
        const input = parentInput?.child(record as AnyRecord, connection.field);
        const list = (input ? input.connection(value) : value) as Pick<
          ConnectionPage,
          'items' | 'pagination'
        >;
        if (!list) {
          return;
        }
        page = Array.isArray(list)
          ? {
              input,
              items: list.map((node) => ({ cursor: undefined, node })),
              pagination: undefined,
            }
          : { input, items: list.items, pagination: list.pagination };
      }
      if (recovering) {
        return page;
      }
      applyPages([page]);
    };
    if (recovering) {
      const result = await recoverConnection(recovering, initialArgs, backward, readPage, recovery);
      throwIfAborted(recoverySignal);
      this.assertPersistenceActive();
      // Different live selections share list membership. Normalize every
      // projection under its field generations before testing list ownership.
      if (result) {
        applyPages(result);
      }
    } else {
      await readPage(args);
    }
    return current();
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
    const persistence = this.persistenceRuntime;
    return createRequestObserver({
      enabled: options.enabled !== false,
      mode,
      read: (requireFresh) => {
        if (!this.hasRequestData(descriptor, requireFresh ? 'refresh' : 'read')) {
          return undefined;
        }
        const data = this.requestValue(descriptor) as RequestResult<Roots, R>;
        return mode === 'cache-only' ? this.cacheOnlyRequestResult(descriptor, data) : data;
      },
      restore: persistence
        ? async () => {
            validateTimeout(options.timeout);
            const control = readControl(options);
            try {
              await this.withPersistenceLifecycle(async () => {
                await abortable(waitForRestore(persistence), control?.signal);
                throwIfAborted(control?.signal);
                await abortable(persistence.restoreRequest(descriptor), control?.signal);
              });
            } finally {
              control?.dispose();
            }
          }
        : undefined,
      retain: () => this.operationLifetime.retain(descriptor, options.retention),
      start: (refresh) => {
        const promise = this.requestWithDescriptor<R>(
          descriptor,
          refresh || mode === 'stale-while-revalidate'
            ? 'network-only'
            : mode === 'cache-only'
              ? 'cache-first'
              : mode,
          'request',
          options,
        );
        return typeof mode === 'object'
          ? promise.then(async () => {
              await promise.revalidation;
              return this.requestValue(descriptor) as RequestResult<Roots, R>;
            })
          : promise;
      },
      subscribe: (listener) => this.subscribeRequestDescriptor(descriptor, listener),
    });
  }

  private subscribeRequestDescriptor(descriptor: RequestDescriptor, callback: () => void) {
    // Only the dependency graph is shared. Each reader keeps its own snapshot,
    // request options and lifetime, including repeated subscriptions of one callback.
    const listener = () => callback();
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
    group.listeners.add(listener);
    this.requestListeners.set(listener, group);
    this.updateRequestListenerDependencies(group);
    return () => {
      if (!this.requestListeners.delete(listener)) {
        return;
      }
      this.pendingRequestListeners.delete(listener);
      group.listeners.delete(listener);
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
    options?: RetainOptions & Pick<RequestOptions, 'signal' | 'timeout'>,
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
    const getSnapshot = (checkErrors = false) => {
      if (checkErrors && this.hasFieldFailures) {
        this.checkFieldErrors(descriptor);
      }
      return read(this);
    };
    return {
      getServerSnapshot: reader ? () => read(reader) : getSnapshot,
      getSnapshot,
      isComplete: (mode?: CoverageMode) => this.hasRequestData(descriptor, mode),
      prepare: (
        options: (RequestOptions & RetainOptions) | undefined,
        revalidated = false,
        source: 'render' | 'resume' = 'render',
      ) => this.prepareRenderRequest<R>(descriptor, options, revalidated, source),
      subscribe: cacheOnly
        ? this.observeRequest(request, {
            deferred: options?.deferred,
            mode: 'cache-only',
            retention: options?.retention,
            signal: options?.signal,
            timeout: options?.timeout,
          }).subscribe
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

  /** Resolves a request using the configured cache policy and fetches missing data as needed. */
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
      'request',
      options,
    );
  }

  /** Returns the promise a rendering adapter can read to suspend until data is ready. */
  requestForRender<R extends Request>(
    request: R,
    options?: RequestOptions,
  ): Promise<RequestResult<Roots, R>> {
    return this.prepareRequestForRender(request, options).promise;
  }

  /** Prepares a read for rendering and exposes its cache mode and pending work. */
  prepareRequestForRender<R extends Request>(
    request: R,
    options: (RequestOptions & Pick<RequestStateOptions, 'retention'>) | undefined,
    revalidated = false,
  ) {
    return this.prepareRenderRequest<R>(
      this.createRequestDescriptor(request, options),
      options,
      revalidated,
      'render',
    );
  }

  private prepareRenderRequest<R extends Request>(
    descriptor: RequestDescriptor,
    options: (RequestOptions & RetainOptions) | undefined,
    revalidated: boolean,
    source: 'render' | 'resume',
  ) {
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
      promise: this.requestWithDescriptor<R>(descriptor, mode, source, options),
      requestKey,
    } as const;
  }

  private readonly readRequests = new SharedReads<
    string | { invalidatedAt: number } | undefined,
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
    source: 'request' | 'render' | 'resume',
    options?: Omit<RequestStateOptions, 'mode' | 'enabled'>,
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
    // Only a new render needs a shared Suspense gate. A resumed reader already
    // owns its gate and can share the transport without caching another handle.
    const cacheHandle =
      source === 'render' || (source === 'request' && !controlled && typeof mode !== 'object');
    const requestKey = this.requestCacheKey(descriptor, options);
    const existingRequest = cacheHandle
      ? this.requests.get(requestKey)?.get(modeKey(mode))
      : undefined;
    // The response may reveal different dependencies. Later readers need their
    // own completion check, but can still share the pending transport.
    const superseded =
      existingRequest?.status === 'pending' &&
      this.order.lastInvalidation > existingRequest.generation;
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
          (source === 'request' &&
            (mode !== 'cache-first' || existingRequest.status === 'rejected')))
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

  /** Forget failed reads across this client so the next render can retry them. */
  clearFailedReads(): void {
    this.renderReadErrors.reset();
    for (const key of this.requests.keys()) {
      this.dropRejectedRequests(key);
    }
  }

  private dropRejectedRequests(key: string) {
    const requests = this.requests.get(key);
    if (requests) {
      for (const [mode, handle] of requests) {
        if (handle.status === 'rejected') {
          this.dropRequest(key, mode);
        }
      }
    }
  }

  /** Releases a reader's interest in the result of a request. */
  releaseRequest(request: Request, mode: RequestMode, options?: RequestSelection): void {
    const key = this.createRequestDescriptor(request, options).key;
    this.releaseRequestKey(key, mode);
    for (const controlledKey of this.controlledRequestKeys.get(key) ?? []) {
      this.releaseRequestKey(controlledKey, mode);
    }
  }

  /** Releases a retained result using its previously computed request key. */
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

  /** Keeps a request result available while a reader depends on it. */
  retainRequestKey(
    requestKey: string,
    mode?: RequestMode,
    retention?: RetainOptions['retention'],
  ): RetainHandle {
    const requests = this.requests.get(requestKey);
    const descriptor =
      (mode ? requests?.get(modeKey(mode))?.descriptor : undefined) ??
      requests?.values().next().value?.descriptor;

    return descriptor
      ? this.operationLifetime.retain(descriptor, retention)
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
  retain(request: Request, options?: RetainOptions): RetainHandle {
    return this.operationLifetime.retain(
      this.createRequestDescriptor(request, options),
      options?.retention,
    );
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
      this.order.idle &&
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
        if (this.isClientOwnedType(parseEntityId(id).type)) {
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

    for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
      const entityId = queue[queueIndex];
      if (!entityId) {
        continue;
      }

      const record = this.store.read(entityId);
      if (!record) {
        continue;
      }

      const { type } = parseEntityId(entityId);
      const config = this.types.get(type);
      const selected = selectedFields.get(entityId);
      const keepField = (field: string) =>
        pinnedRecords.has(entityId) ||
        selected?.has(field) ||
        this.clientState.isLocalField(type, field.split('(', 1)[0]) ||
        this.store.hasFieldSubscribers(entityId, field);
      const listFields = new Set<string>();

      for (const [field, descriptor] of Object.entries(config?.fields ?? {})) {
        if (!descriptor || descriptor === 'scalar' || !('listOf' in descriptor)) {
          continue;
        }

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
      for (const field of this.store.recordFields(entityId, record)) {
        if (field.includes('(') && !listFields.has(field) && !keepField(field)) {
          released.add(field);
        }
      }
      if (released.size) {
        this.store.collectRecordFields(entityId, released);
        this.clientState.collect(entityId);
        this.viewDataCache.collectFields(entityId, released);
        this.clearStalledRequestsForEntity(entityId);
      }
      this.markRecordReferences(this.store.read(entityId)!, markRecord);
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
    options?: Omit<RequestStateOptions, 'mode' | 'enabled'>,
  ) {
    handle.generation = this.order.current;
    const persistence = this.persistenceRuntime;
    const control = readControl(options);
    if (handle.revalidation) {
      handle.revalidation = undefined;
    }
    const executionOptions: ReadExecutionOptions = {
      fetchAll: mode !== 'cache-first',
      persist: options?.persist ? { ...options.persist } : undefined,
      signal: control?.signal,
    };
    if (persistence) {
      executionOptions.retention = options?.retention;
      this.requestExecutionOptions.set(handle.descriptor, executionOptions);
    }
    // A complete selection can render immediately. Only the refresh waits
    // for persistence startup, and it never needs a second copy from disk.
    const swr = mode === 'stale-while-revalidate' || typeof mode === 'object';
    const cached = swr && !control?.signal.aborted && this.hasUsableRequestData(handle.descriptor);
    const read = () => {
      this.assertPersistenceActive();
      throwIfAborted(control?.signal);
      const joinedAt = this.order.lastInvalidation;
      const work = this.executeRequest(handle.descriptor, executionOptions);
      if (!joinedAt) {
        return work;
      }
      // Retry only if the shared response revealed a dependency that was
      // already invalidated when this reader joined.
      return work.then((result) =>
        typeof result === 'object' && result.invalidatedAt <= joinedAt
          ? this.executeRequest(handle.descriptor, executionOptions)
          : result,
      );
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
          this.order.releaseIfIdle();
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
                abortable(waitForRestore(persistence), control?.signal),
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
            waitForRestore(persistence)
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
          this.dropRejectedRequests(key);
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

  /** Coordinates a pending read with storage restoration and session disposal. */
  async trackPendingRequest<T>(request: () => Promise<T>): Promise<T> {
    return this.withPersistenceLifecycle(async () => {
      if (this.persistence) {
        await waitForRestore(this.persistence);
      }
      this.assertPersistenceActive();
      this.order.beginRequest();
      try {
        return await this.withPersistenceLifecycle(request);
      } finally {
        this.order.endRequest();
        if (!this.order.networkPending && this.listEdits) {
          this.listEdits = undefined;
          this.listEditCount = 0;
        }
        this.persistenceRuntime?.changed();
      }
    });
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
    const descriptor = createRequestDescriptor(
      request,
      (name) => this.getRootType(name),
      options,
      this.requestKeys,
    );
    if (!this.transport.supportsFieldErrors) {
      for (const item of descriptor.items) {
        this.assertBoundaries(item.plan);
      }
    }
    return descriptor;
  }

  /** Computes the cache key for a request and its selection options. */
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
    const root = this.store.read(entityId);
    if (!root) {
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
    const { store } = this;
    const schema = this.embedded;
    // A later row may be the first to miss an earlier field. Collect misses
    // by selection order so no second pass over the records is needed.
    const absent: Array<string> = [];
    const miss = (field: CoverageField) => {
      if (field.order >= 0) {
        absent[field.order] = field.path;
      }
    };
    const missAll = (field: CoverageField) => {
      miss(field);
      field.children?.fields.forEach(missAll);
    };
    // One missing row settles a path, unless we still need to subscribe to
    // every row. A covered sibling must not keep a missing subtree alive.
    const settled = (field: CoverageField): boolean =>
      (field.order < 0 || absent[field.order] !== undefined) &&
      (!field.children || (!field.children.pending && field.children.fields.every(settled)));

    // Invalidation can stop at individual paths below a relationship. Only
    // follow the remaining fields, keeping the shared selection immutable.
    const freshFields = (
      id: EntityId,
      field: CoverageField,
      path: string,
    ): CoverageField | undefined => {
      if (!store.hasStalePath(id, path)) {
        return field;
      }
      miss(field);
      if (!field.children) {
        return;
      }
      const children: Array<CoverageField> = [];
      for (const child of field.children.fields) {
        const fresh = freshFields(id, child, path + '.' + child.key);
        if (fresh) {
          children.push(fresh);
        }
      }
      return children.length ? { ...field, children: { fields: children }, order: -1 } : undefined;
    };
    const checkMask = (field: CoverageField, mask: FieldMask | undefined) => {
      if (!mask) {
        missAll(field);
      } else if (!mask.all) {
        if (mask.children.size) {
          miss(field);
        }
        if (field.children) {
          for (const child of field.children.fields) {
            checkMask(child, mask.children.get(child.key));
          }
        }
      }
    };

    const missEmbedded = (entry: EmbeddedField) => {
      if (entry.entity || entry.inline) {
        missAll(entry.field);
      } else {
        entry.children?.forEach(missEmbedded);
      }
    };
    const settledEmbedded = (entry: EmbeddedField): boolean =>
      entry.entity || entry.inline
        ? settled(entry.field)
        : !!entry.children?.every(settledEmbedded);
    const follow = (value: unknown, entry: EmbeddedField): void => {
      if (Array.isArray(value)) {
        for (const row of value) {
          if (absent.length && !dependencies && settledEmbedded(entry)) {
            break;
          }
          follow(row, entry);
        }
        return;
      }
      if (value === null || isFieldFailure(value)) {
        return;
      }
      if (isNodeRef(value)) {
        if (entry.field.children) {
          visit(getNodeRefId(value), entry.field.children.fields);
        }
        return;
      }
      // Old snapshots with inline entities must refetch their selection.
      if (entry.entity || (entry.target && schema && mixedEntity(schema, entry.target, value))) {
        missEmbedded(entry);
        return;
      }
      if (entry.inline && !coversField(entry.mask)) {
        miss(entry.field);
      }
      if (entry.children) {
        if (!isRecord(value)) {
          entry.children.forEach(missEmbedded);
          return;
        }
        for (const child of entry.children) {
          if (absent.length && !dependencies && settledEmbedded(child)) {
            continue;
          }
          const { condition, key } = child.field;
          if (
            condition !== undefined &&
            typeof value.__typename === 'string' &&
            condition !== value.__typename
          ) {
            continue;
          }
          // Coverage strips type conditions. A different member may have
          // supplied this key without the current one receiving the field.
          if (!Object.hasOwn(value, key)) {
            missEmbedded(child);
          } else {
            follow(value[key], child);
          }
        }
      }
    };
    const visit = (id: EntityId, nodes: ReadonlyArray<CoverageField>): void => {
      if (dependencies && id !== entityId) {
        dependencies.add(`entity:${id}`);
      }
      const record = id === entityId ? root : store.read(id);
      if (!record) {
        nodes.forEach(missAll);
        return;
      }
      const type = id === entityId ? rootType : parseEntityId(id).type;
      const relations = this.types.get(type)?.fields;
      const mask = store.coverageMask(id);
      const stale = revalidate && store.hasStaleRecord(id);
      for (const node of nodes) {
        if (plan.hasTypeBranches && node.condition !== undefined && node.condition !== type) {
          continue;
        }
        if (absent.length && !dependencies && settled(node)) {
          continue;
        }
        const field = stale ? freshFields(id, node, node.key) : node;
        if (!field) {
          continue;
        }
        const { key, name, path } = field;
        const relation = relations?.[name];
        const linked = relation && typeof relation === 'object';
        if (!linked && !this.hasFieldFailures) {
          checkMask(field, childMask(mask, key));
          continue;
        }
        const value = Object.hasOwn(record, key) ? record[key] : undefined;
        if (this.hasFieldFailures && isFieldFailure(value)) {
          continue;
        }
        if (linked && ('type' in relation || 'listOf' in relation)) {
          if (value === null) {
            continue;
          }
          if (isNodeRef(value)) {
            const children = field.children?.fields;
            if (children) {
              visit(getNodeRefId(value), children);
            }
            continue;
          }
          if (Array.isArray(value) && 'listOf' in relation) {
            const args = plan.args.get(path);
            const listKey = getListKey(id, name, args?.hash);
            dependencies?.add(`list:${listKey}`);
            const list = store.getListState(listKey);
            if (revalidate && list?.stale) {
              missAll(field);
              continue;
            }
            const selected = list && getListWindow(list, args?.value);
            if (list) {
              const { direction, hasCursorArg } = getPaginationArgsInfo(args?.value);
              if (
                !hasConnectionCursorCoverage(list, selected, direction) ||
                (args?.ignoreKeys &&
                  !hasConnectionPageSize(
                    list,
                    args.value,
                    direction,
                    hasCursorArg ? selected : undefined,
                  ))
              ) {
                missAll(field);
                if (!dependencies) {
                  continue;
                }
              }
            }
            const children = field.children?.fields;
            if (children) {
              if (selected) {
                for (const child of memberIds(selected)) {
                  if (absent.length && !dependencies && children.every(settled)) {
                    break;
                  }
                  visit(child, children);
                }
              } else {
                for (const row of value) {
                  if (absent.length && !dependencies && children.every(settled)) {
                    break;
                  }
                  if (isNodeRef(row)) {
                    visit(getNodeRefId(row), children);
                  }
                }
              }
            }
            continue;
          }
        }
        const own = childMask(mask, key);
        if (
          field.children &&
          schema &&
          linked &&
          'embedded' in relation &&
          !schema.aliases?.[type]?.[name]
        ) {
          if (!coversField(own)) {
            miss(field);
          }
          const target = relation.embedded;
          const union = schema.types.get(target)?.possibleTypes?.length;
          const links = embeddedFields(
            schema,
            target,
            field.children.fields,
            own,
            !!union,
            checkMask,
            miss,
          );
          if (links) {
            follow(value, { children: links, field, target: union ? target : undefined });
          }
        } else {
          checkMask(field, own);
        }
      }
    };
    visit(entityId, coverageTree(selection, plan));
    const missing = new Set<string>();
    absent.forEach((path) => missing.add(path));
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

  private executeRequest(request: RequestDescriptor, options: ReadExecutionOptions) {
    const key = this.readRequestKey(request, options.persist?.maxAge);
    const fullKey = key + ':full';
    const run = (readKey: string) => {
      const owner = this.readRequests.metadata(readKey);
      const sources =
        owner ??
        (request.items.length === 1 ? request.items[0].plan : new Map<string, SelectionPlan>());
      let pending = this.readRequests.run(
        readKey,
        (signal) =>
          this.executeRequestWork(request, options, signal, 'get' in sources ? sources : undefined),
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
          if (typeof fetchedKey === 'string' && fetchedKey !== request.key) {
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
    options: ReadExecutionOptions,
    signal?: AbortSignal,
    sources?: Map<string, SelectionPlan>,
  ) {
    const generation = this.order.current;
    const { fetchAll } = options;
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
        ? { generation: this.order.next(), normalization: createNormalizationContext() }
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
              'root',
              signal,
              group.plan.args.size ? batch : undefined,
              fetchAll,
            )
          : Promise.resolve(),
      ),
    ]);
    const invalidatedAt = this.requestInvalidation(request, generation);
    if (invalidatedAt > generation) {
      return { invalidatedAt };
    }
    const complete = fetchedAll && fetchedItems.length > 0;
    if (complete) {
      this.requestHandles(request.key).fetchedAt = Date.now();
    }
    const persistence = this.persistenceRuntime;
    if (persistence) {
      if (fetchedItems.length) {
        // Only a successful fetch can renew the data it actually requested.
        const fetched = fetchedAll
          ? request
          : {
              items: fetchedItems,
              key: `partial:${JSON.stringify([
                request.key,
                fetchedItems.map((item) => [item.name, 'ids' in item ? item.ids : null]),
              ])}`,
            };
        if (!fetchedAll && options.retention) {
          this.requestExecutionOptions.set(fetched, options);
        }
        persistence.fetched(fetched, options.persist);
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
    // Resuming an existing reader accepts both stale data and known by-id misses.
    const revalidate = mode === 'cache-first' || mode === 'refresh';
    const acceptMiss = mode === 'cache-first' || mode === 'resume' || this.isHydrationReader;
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

  /** Looks up the result of a request without starting a network read. */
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
      // Keep the mounted view's ref through deletion. A recreated record
      // gets a fresh ref so live readers can subscribe again.
      if (
        previous &&
        item.kind === 'node' &&
        this.isViewRefDeleted(previous[item.name] as ViewRef<string>)
      ) {
        continue;
      }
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
      if (local?.error && this.persistence?.getSnapshot().status !== 'restoring') {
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
    isolated = false,
  ): Promise<Array<EntityFetchResult>> {
    const config = this.getTypeConfig(type);
    const selection = this.remoteSelection(type, select, plan);
    const fieldArgs = this.clientState.remoteArgs(
      type,
      scopedArgs ?? resolvedArgsFromPlan(plan),
      plan,
    );
    if (!config.refetch) {
      const context = this.readContext(
        isolated ? { [IsolatedRead]: true, signal } : signal ? { signal } : undefined,
      );
      let records: Array<unknown>;
      try {
        records = await abortable(
          this.dispatch.fetchById(type, ids, selection, fieldArgs, ...(context ? [context] : [])),
          signal,
        );
      } catch (error) {
        records = this.recoverResponse(error, plan, type);
      }
      const readAt = context?.[ReadTime]?.at;
      return records.map((record) => ({ generation, readAt, record }));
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
            const context = this.readContext({
              ...(isolated && { [IsolatedRead]: true }),
              refetch: type,
              selectionArgs: fieldArgs,
              signal,
            });
            try {
              record = await abortable(
                this.dispatch.fetchQuery!(recipe.root, selection, locator, context),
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
            return { generation, readAt: context?.[ReadTime]?.at, record };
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
                    'fields',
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
    await this.fetchByIdAndNormalize(type, [id], select, plan, 'fields', signal);
  }

  private async fetchByIdAndNormalize(
    type: string,
    ids: Array<string | number>,
    select: ReadonlySet<string>,
    plan?: SelectionPlan,
    purpose: 'fields' | 'root' = 'fields',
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
      generation = batch?.generation ?? this.order.next(),
    ) => {
      await this.trackPendingRequest(async () => {
        const records = await this.fetchEntities(type, ids, select, generation, sharedSignal, plan);
        throwIfAborted(sharedSignal);
        this.assertPersistenceActive();
        const normalization = batch?.normalization ?? createNormalizationContext();
        // Expose the confirmed base once for the entire response. Rebasing each
        // root separately replays every pending mutation for every returned ID.
        const entityIds = this.store.update(() =>
          records.map(({ generation, readAt, record }) =>
            this.withResponseWrite(
              generation,
              () =>
                this.writeEntity(
                  type,
                  record as AnyRecord,
                  select,
                  plan,
                  null,
                  undefined,
                  normalization,
                ),
              readAt,
            ),
          ),
        );
        await this.loadClientEdges(entityIds, select, plan, sharedSignal, fetchAll);
        if (entityIds.length < ids.length) {
          throwIfAborted(sharedSignal);
          const received = new Set(entityIds);
          let omitted: Map<EntityId, string | number> | undefined;
          for (const raw of ids) {
            const id = toEntityId(type, raw);
            if (received.has(id)) {
              continue;
            }
            // An explicit root lookup answers whether the record exists. A
            // missing-field read may leave a partially loaded record intact.
            const record = this.store.confirmedRecord(id);
            if (
              record &&
              (purpose !== 'root' ||
                this.getTypeConfig(type).getId(record) !== raw ||
                !this.order.allowsFields(id, generation))
            ) {
              continue;
            }
            if (!this.order.acceptRecord(id, generation)) {
              continue;
            }
            if (record) {
              (omitted ??= new Map()).set(id, raw);
            } else {
              this.markMissingById(id, raw);
            }
          }
          if (omitted) {
            // Deleting records clears prior misses and removes references in one pass.
            const deleted = this.withResponseWrite(generation, () =>
              this.deleteRecords(omitted.keys(), 'missing'),
            );
            for (const id of deleted) {
              this.markMissingById(id, omitted.get(id)!);
            }
          }
          this.requestRevision++;
        }
      });
    };
    const read = plan ? this.getScalarRead(type, ids, select, plan) : undefined;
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
          if (!this.order.allowsRecord(entityId, candidate.generation)) {
            return false;
          }
          return this.order.allowsFields(entityId, candidate.generation, read.fields);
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

    const pendingRead = { ...read, generation: this.order.next(), plan };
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
        'root',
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

    const generation = this.order.next();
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
          (!previous || this.order.invalidatedAt(`entity:${previous}`) <= generation) &&
          this.order.acceptRoot(item.queryKey, generation)
        );
      };
      if (!record || typeof record !== 'object') {
        if (acceptRoot()) {
          this.rootRequests.set(item.queryKey, null);
          this.restoredRoots.delete(`request:${item.queryKey}`);
        }
        return;
      }

      const entityId = this.withResponseWrite(
        generation,
        () => this.writeEntity(item.type, record as AnyRecord, item.plan.paths, item.plan),
        context?.[ReadTime]?.at,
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
    const generation = this.order.next();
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
      if (this.order.acceptRoot(item.queryKey, generation)) {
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

    const generation = this.order.next();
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
      const listKey = `list:${item.listKey}` as const;
      if (connection === null) {
        const acceptList = this.order.acceptList(listKey, generation);
        const previous = this.store.getListState(item.listKey);
        if (
          acceptList &&
          this.canClearList(
            item.listKey,
            generation,
            previous?.stale ? item.argsPayload : undefined,
          )
        ) {
          this.markNullRoot(listKey);
          if (previous) {
            this.order.apply(generation, () => this.store.restoreList(item.listKey));
          }
        }
        return;
      }
      const { items, pagination } = connection;
      const input = normalizationInput(connection);
      const ids: Array<EntityId> = [];
      this.withResponseWrite(
        generation,
        () =>
          this.store.update(() => {
            const acceptList = this.order.acceptList(listKey, generation);
            if (acceptList) {
              this.rootValues.delete(listKey);
            }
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
              this.mergeListState(
                item.listKey,
                generation,
                previous,
                indexPage(ids, cursors, pagination),
                {
                  ...getPaginationMergeInfo(item.argsPayload),
                  refreshStale: true,
                  replace: true,
                },
              ),
            );
          }),
        context?.[ReadTime]?.at,
      );
      await this.loadClientEdges(ids, item.plan.paths, item.plan, signal, fetchAll);
    });
  }

  private normalizeEmbedded(
    value: unknown,
    previous: unknown,
    select: ReadonlySet<string>,
    context: NormalizationContext,
    relation: RelationDescriptor | undefined,
    plan: SelectionPlan | undefined,
    prefix: string,
    storagePrefix: string,
    replacedPaths: Set<string>,
    preserveSiblings = true,
    input?: NormalizationInput,
    acceptPath?: (path: string, mode: EmbeddedWrite, previous?: unknown) => boolean | AnyRecord,
    hasPrevious = true,
  ): unknown {
    if (input && input.connection(value) !== value) {
      return this.normalizeEmbedded(
        input.materialize(value),
        previous,
        select,
        context,
        relation,
        plan,
        prefix,
        storagePrefix,
        replacedPaths,
        preserveSiblings,
        undefined,
        acceptPath,
        hasPrevious,
      );
    }
    if (isFieldFailure(value)) {
      this.hasFieldFailures = true;
    }
    const schema = this.embedded;
    const entity =
      embeddedEntity(relation) ??
      (schema && relation && relation !== 'scalar' && 'embedded' in relation
        ? mixedEntity(schema, relation.embedded, value)
        : undefined);
    const leaf = select.size === 0 || isFieldFailure(value);
    if (entity && value && typeof value === 'object' && !isFieldFailure(value)) {
      const write = (record: unknown, old: unknown) => {
        if (!isRecord(record) || isFieldFailure(record) || isNodeRef(record)) {
          return record;
        }
        const id = this.writeEntity(
          entity,
          record,
          select,
          plan,
          prefix,
          undefined,
          context,
          input,
        );
        if (!this.canReferenceEntity(id, record)) {
          return null;
        }
        return reuseNodeRef(id, old);
      };
      const related = Array.isArray(value)
        ? reuseNormalizedField(
            value.map((item, i) => write(item, Array.isArray(previous) ? previous[i] : undefined)),
            previous,
          )
        : write(value, previous);
      // The link and the child fields have independent write ordering.
      const accepted = acceptPath?.(storagePrefix, 'replace', previous) ?? true;
      if (accepted === true && isRecord(previous) && !isNodeRef(previous)) {
        replacedPaths.add(storagePrefix);
      }
      return accepted === true ? related : accepted || previous;
    }
    if (acceptPath && (leaf || !isRecord(value))) {
      const accepted = acceptPath(storagePrefix, leaf ? 'replace' : 'projected', previous);
      if (accepted !== true) {
        return accepted || previous;
      }
    }
    if (leaf || (!isRecord(value) && !Array.isArray(value))) {
      // A new null or omitted projection only covers its selected paths,
      // even when a whole parent previously had no value at this key.
      if (
        isRecord(previous) ||
        Array.isArray(previous) ||
        (!leaf && (!hasPrevious || value !== previous))
      ) {
        replacedPaths.add(storagePrefix);
      }
      return reuseNormalizedField(input ? input.materialize(value) : value, previous);
    }
    if (Array.isArray(value)) {
      replacedPaths.add(storagePrefix);
      const existing = Array.isArray(previous) ? previous : undefined;
      // An array position is not an identity: replace each element's returned shape.
      const items = value.map((item, index) =>
        this.normalizeEmbedded(
          item,
          existing?.[index],
          select,
          context,
          relation,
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
    if (acceptPath && !acceptPath(storagePrefix, 'partial')) {
      return previous;
    }
    const owner =
      schema && relation && relation !== 'scalar' && 'embedded' in relation
        ? embeddedOwner(schema, relation.embedded, value)
        : undefined;
    const existing =
      isRecord(previous) &&
      !isFieldFailure(previous) &&
      !isNodeRef(previous) &&
      (!owner ||
        previous.__typename === undefined ||
        value.__typename === undefined ||
        previous.__typename === value.__typename)
        ? previous
        : undefined;
    if (!existing) {
      replacedPaths.add(storagePrefix);
    }
    const result: AnyRecord = preserveSiblings ? { ...existing } : {};
    const keys = input ? input.keys(value) : Object.keys(value);
    const returned = keys.length;
    const selection = embeddedSelection(context, select);
    for (const key of selection.keys()) {
      if (
        (!owner || !plan?.hasTypeBranches || fieldAppliesTo(key, owner)) &&
        !(input ? input.has(value, key) : Object.hasOwn(value, key))
      ) {
        keys.push(key);
      }
    }
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      const path = `${prefix}.${key}`;
      const storageKey = getFieldKey(path, plan);
      const hadField = !!existing && Object.hasOwn(existing, storageKey);
      const entry = input
        ? index < returned
          ? input.get(value, key)
          : undefined
        : Object.hasOwn(value, key)
          ? value[key]
          : undefined;
      const normalized = this.normalizeEmbedded(
        entry,
        hadField ? existing[storageKey] : undefined,
        selection.get(key) ?? emptySet,
        context,
        schema && owner && entry && typeof entry === 'object'
          ? embeddedRelation(schema, owner, key)
          : undefined,
        plan,
        path,
        `${storagePrefix}.${storageKey}`,
        replacedPaths,
        preserveSiblings,
        input && entry && typeof entry === 'object' ? input.child(value, key) : undefined,
        acceptPath,
        hadField,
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
      ((path: string, mode: EmbeddedWrite) => {
        if (isAcknowledged?.(path)) {
          return false;
        }
        const previous = readOptimisticField(beforeSnapshot, path);
        if (
          snapshot &&
          ((previous && previous.revision > snapshot.revision) ||
            (mode !== 'partial' &&
              beforeSnapshot &&
              hasNewerOptimisticDescendant(beforeSnapshot, path, snapshot.revision)))
        ) {
          return false;
        }
        if (mode !== 'partial') {
          writtenEmbeddedPaths++;
          writtenPaths?.add(path);
        }
        return true;
      });
    const generation = this.order.local();
    if (
      (deletion === undefined || this.missingIds?.has(entityId)) &&
      !this.store.isRecordingOptimistic &&
      !this.order.allowsRecord(entityId, generation)
    ) {
      return entityId;
    }
    const result: AnyRecord = {};
    let projected = false;
    let omittedEmbedded = false;
    let replacedPaths: Set<string> | undefined;
    let rejectedPaths: Set<string> | undefined;
    let normalized = selections.get(select)?.get(type);
    if (!normalized) {
      const paths = expandRefetchSelection(this.types, type, select);
      if (pathPrefix === null) {
        normalization.shared =
          !!this.remoteWriteDepth && plan?.paths === select && isCachedSelection(plan);
      }
      let shape: SelectionShape | undefined;
      if (normalization.shared && select.size) {
        shape = selectionShapes.get(select);
        if (!shape) {
          shape = { children: groupSelectionByPrefix(select) };
          selectionShapes.set(select, shape);
        }
      }
      normalized = {
        // Each child adds its own implicit locators when present in the response.
        children: shape?.children ?? groupSelectionByPrefix(select),
        paths,
        refetchPaths:
          paths.size === select.size
            ? []
            : [...paths].filter((path) => !select.has(path) && !path.includes('.')),
        // Additional locator fields depend on the current refetch schema.
        shape: paths.size === select.size ? shape : undefined,
        storage: new Map(),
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
    let storage = normalized.storage.get(prefix);
    if (!storage) {
      const shape = normalized.shape;
      const links = shape && coverageLinks(shape, config, !!this.embedded);
      const cached = shape?.compiled;
      const compiled =
        links &&
        cached?.type === type &&
        cached.links.length === links.length &&
        links.every((key, i) => cached.links[i] === key)
          ? cached.coverage
          : undefined;
      storage = {
        compiled,
        fields: Object.create(null) as Record<string, NormalizationField>,
        links,
      };
      normalized.storage.set(prefix, storage);
    }
    const { fields } = storage;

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
              return this.order.acceptField(entityId, storageKey, generation);
            }
            const previous = readOptimisticField(beforeSnapshot, storageKey);
            if (previous && previous.revision > snapshot.revision) {
              return false;
            }
            this.order.acceptField(entityId, storageKey, generation);
            return true;
          }
        : undefined;
    // Contended responses merge embedded projections at the paths they
    // actually return. Local edits and revisions still own the whole field.
    const contended = this.order.contended(generation) && !this.mutationWrite && !acceptReconciled;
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
      const split =
        contended &&
        relationDescriptor !== 'scalar' &&
        'embedded' in relationDescriptor &&
        !isFieldFailure(value);
      const acceptField =
        split ||
        (acceptReconciled
          ? acceptReconciled(storageKey)
          : this.order.acceptField(entityId, storageKey, generation));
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
          value && typeof value === 'object'
            ? reuseNormalizedField(
                childInput ? childInput.materialize(value) : value,
                this.store.read(entityId)?.[storageKey],
              )
            : value,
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
              ? reuseNodeRef(childId, previous)
              : (previous ?? null);
            setRecordValue(result, storageKey, related);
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
          acceptField && this.order.allowsNested(listKey, generation, previousList?.stale);
        const refreshStale =
          previousList?.stale &&
          !this.mutationWrite &&
          !this.store.isRecordingOptimistic &&
          this.order.applying !== undefined;
        if (value === null) {
          if (
            acceptList &&
            this.canClearList(listKey, generation, refreshStale ? fieldArgs?.value : undefined)
          ) {
            setRecordValue(result, storageKey, null);
            if (previousList) {
              this.store.restoreList(listKey);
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

          let nodeSelection =
            field.nodeSelection ??
            (normalization.shared ? nodeSelections.get(childPaths) : undefined);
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

            if (normalization.shared && nodeSelection !== childPaths) {
              nodeSelections.set(childPaths, nodeSelection);
            }
          }
          field.nodeSelection = nodeSelection;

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
          const page = indexPage(
            ids,
            cursors,
            pagination,
            this.hasClientState() && this.clientState.isLocalField(type, key),
          );
          // A preview must not truncate a compatible full page returned by another alias.
          // These windows belong to one response; a later snapshot still replaces them.
          const responseWindow = windows.get(listKey);
          const preserveWindow =
            responseWindow?.generation === generation &&
            !mergeInfo.hasCursorArg &&
            responseWindow.direction === mergeInfo.direction &&
            (responseWindow.pageLimit ?? Infinity) >= (mergeInfo.pageLimit ?? Infinity) &&
            page.ids.length <= responseWindow.ids.length &&
            page.ids.every(
              (id, index) =>
                id ===
                responseWindow.ids[
                  mergeInfo.direction === 'forward'
                    ? index
                    : responseWindow.ids.length - page.ids.length + index
                ],
            );
          // Equal windows can contribute complementary cursors and pagination.
          const mergeWindowMetadata =
            preserveWindow &&
            previousList &&
            page.ids.length === previousList.ids.length &&
            (pagination !== undefined || page.cursors !== undefined);
          const nextListState =
            preserveWindow && previousList && !mergeWindowMetadata
              ? previousList
              : this.mergeListState(listKey, generation, previousList, page, {
                  ...mergeInfo,
                  // A versioned owner can supply the whole array without pagination flags.
                  completeSnapshot: snapshot !== undefined && array && mergeInfo.pageLimit == null,
                  refreshStale,
                  replace: mergeWindowMetadata ? false : replace,
                  resetInsertions: Boolean(this.mutationWrite && replace),
                });
          if (replace && !mergeInfo.hasCursorArg && !preserveWindow) {
            windows.set(listKey, {
              direction: mergeInfo.direction,
              generation,
              ids: page.ids,
              pageLimit: mergeInfo.pageLimit,
            });
          }

          const listChanged = !areListStatesEqual(previousList, nextListState);
          setRecordValue(
            result,
            storageKey,
            createNodeRefsForIds(
              memberIds(nextListState),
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
          if (list !== nextListState) {
            this.store.readTimes?.copy(nextListState, list);
          }
          this.store.setList(listKey, list, {
            field: field.name,
            hash: fieldArgs?.hash === 'default' ? undefined : fieldArgs?.hash,
            ownerId: entityId,
          });
        }
      } else {
        if (acceptField) {
          const previousSize = writtenEmbeddedPaths;
          const acceptPath = split
            ? (path: string, mode: EmbeddedWrite, previous?: unknown) => {
                if (!this.order.acceptField(entityId, path, generation, mode)) {
                  (rejectedPaths ??= new Set()).add(path);
                  const retained =
                    mode !== 'partial' &&
                    this.order.keepNewerFields(
                      entityId,
                      path,
                      previous,
                      generation,
                      (replacedPaths ??= new Set()),
                    );
                  if (retained) {
                    writtenEmbeddedPaths++;
                  }
                  return retained;
                }
                if (mode === 'projected') {
                  projected = true;
                }
                if (acceptEmbeddedPath) {
                  return acceptEmbeddedPath(path, mode);
                }
                if (mode !== 'partial') {
                  writtenEmbeddedPaths++;
                }
                return true;
              }
            : acceptEmbeddedPath;
          const embeddedValue = this.normalizeEmbedded(
            value,
            this.store.read(entityId)?.[storageKey],
            selectionTree.get(key) ?? emptySet,
            normalization,
            this.embedded?.aliases?.[type]?.[field.name] ? undefined : relationDescriptor,
            plan,
            fieldPath,
            storageKey,
            (replacedPaths ??= new Set()),
            true,
            childInput,
            acceptPath || undefined,
          );
          if (!acceptPath || writtenEmbeddedPaths !== previousSize) {
            omittedEmbedded ||= embeddedValue === undefined;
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
          : this.order.acceptField(entityId, storageKey, generation)
      ) {
        const value = input ? input.get(record, key) : record[key];
        setRecordValue(
          result,
          storageKey,
          value && typeof value === 'object'
            ? reuseNormalizedField(
                input ? input.child(record, key).materialize(value) : value,
                this.store.read(entityId)?.[storageKey],
              )
            : value,
        );
      }
    }

    let compiled = storage.compiled;
    if (!compiled) {
      const storagePaths: Array<NormalizationPath> = [];
      const keys: Array<string> = [];
      const links = new Map<string, Array<string>>();
      // Paths below one field are usually adjacent, so resolve that field once.
      let below: string | undefined;
      let siblings: Array<string> | undefined;
      for (const path of expandedSelection) {
        if (below !== undefined && path.startsWith(below)) {
          siblings?.push(path);
          continue;
        }
        below = undefined;
        const end = path.indexOf('.');
        const recordKey = end === -1 ? path : path.slice(0, end);
        if (!fieldAppliesTo(recordKey, type)) {
          below = `${recordKey}.`;
          siblings = undefined;
          continue;
        }
        const { descriptor, storageKey } = normalizationField(
          fields,
          recordKey,
          pathPrefix,
          config,
          plan,
        );
        if (keys.at(-1) !== storageKey) {
          keys.push(storageKey);
        }
        // Linked records keep their own coverage, so the owner records only the link.
        let link: string | undefined;
        if (recordKey !== path && descriptor && descriptor !== 'scalar') {
          if (!('embedded' in descriptor)) {
            link = recordKey;
          } else if (this.embedded && !this.embedded.aliases?.[type]?.[schemaField(recordKey)]) {
            link = embeddedLinkPath(this.embedded, descriptor.embedded, path, end + 1);
          }
        }
        if (link) {
          let children = links.get(link);
          if (!children) {
            children = [];
            links.set(link, children);
            storagePaths.push({
              children,
              path,
              recordKey,
              storageKey,
              storagePath: link === recordKey ? storageKey : getStoragePath(link, plan, prefix),
            });
          }
          children.push(path);
          below = `${link}.`;
          siblings = children;
          continue;
        }
        storagePaths.push({
          path,
          recordKey,
          storageKey,
          storagePath: getStoragePath(path, plan, prefix),
        });
      }
      compiled = { keys, paths: storagePaths };
      if (normalized.shape && storage.links) {
        normalized.shape.compiled = { coverage: compiled, links: storage.links, type };
      }
      storage.compiled = compiled;
    }
    const storagePaths = compiled.paths;
    let coverage: CoverageSelection;
    // Expanded paths are a superset even if refetch metadata cloned the set.
    if (
      select.size === expandedSelection.size &&
      !rejectedPaths &&
      !contended &&
      !writtenPaths &&
      !omittedEmbedded &&
      hasSelectedFields(result, compiled.keys, storage)
    ) {
      coverage = compiled.complete ??= new CoverageSelection(
        storagePaths.map((entry) => entry.storagePath),
      );
    } else {
      const selectedPaths: Array<string> = [];
      for (const { children, path, recordKey, storageKey, storagePath } of storagePaths) {
        if (!select.has(path) || (rejectedPaths && coversPath(rejectedPaths, storagePath))) {
          continue;
        }
        if (Object.hasOwn(result, storageKey)) {
          // Omitted wrappers and overlapping writes need the exact embedded leaves.
          if (
            children &&
            storageKey !== storagePath &&
            (contended || writtenPaths || result[storageKey] === undefined)
          ) {
            for (const child of children) {
              const exact = getStoragePath(child, plan, prefix);
              if (rejectedPaths && coversPath(rejectedPaths, exact)) {
                continue;
              }
              if (projected) {
                this.order.project(entityId, storageKey, exact, generation);
              }
              selectedPaths.push(exact);
            }
            continue;
          }
          // Arrays and nulls stop normalization before their selection leaves.
          // Record those exact paths so a later mask change can recover them.
          if (projected && storageKey !== storagePath) {
            this.order.project(entityId, storageKey, storagePath, generation);
          }
          selectedPaths.push(storagePath);
        } else if (
          !initializing &&
          !(input ? input.has(record, recordKey) : Object.hasOwn(record, recordKey))
        ) {
          // JSON omits selected undefined fields. Reconcile them as replacements.
          const previous = this.store.read(entityId);
          if (acceptReconciled) {
            if (!acceptReconciled(storageKey)) {
              continue;
            }
          } else if (!this.order.acceptField(entityId, storageKey, generation)) {
            (rejectedPaths ??= new Set()).add(storageKey);
            const retained = this.order.keepNewerFields(
              entityId,
              storageKey,
              previous?.[storageKey],
              generation,
              (replacedPaths ??= new Set()),
            );
            if (retained) {
              setRecordValue(result, storageKey, retained);
            }
            continue;
          }
          if (acceptEmbeddedPath && !acceptEmbeddedPath(storageKey, 'replace')) {
            continue;
          }
          if (
            snapshot ||
            (previous && Object.hasOwn(previous, storageKey) && previous[storageKey] !== undefined)
          ) {
            setRecordValue(result, storageKey, undefined);
            (replacedPaths ??= new Set()).add(storageKey);
          }
          if (children) {
            // An omitted link has no record to follow, so keep the exact paths.
            for (const child of children) {
              selectedPaths.push(getStoragePath(child, plan, prefix));
            }
          } else {
            selectedPaths.push(storagePath);
          }
        }
      }

      if (contended && replacedPaths?.size) {
        this.order.restoreEmbeddedCoverage(entityId, generation, replacedPaths, selectedPaths);
      }

      const previous = storage.partial;
      if (
        previous &&
        previous.paths.length === selectedPaths.length &&
        selectedPaths.every((path, index) => path === previous.paths[index])
      ) {
        coverage = previous;
      } else {
        coverage = storage.partial = new CoverageSelection(selectedPaths);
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

    if (this.order.applying === generation) {
      this.store.merge(entityId, result, coverage, replacedPaths, !this.mutationWrite, this.readAt);
    } else {
      this.order.apply(generation, () =>
        this.store.merge(entityId, result, coverage, replacedPaths),
      );
    }
    if (insert && insert !== 'none') {
      this.store.editList(() => {
        this.linkParentLists(type, entityId, result, insert);
        if (!pathPrefix) {
          this.insertIntoRootLists(type, entityId, insert);
        }
      });
    }
    return entityId;
  }

  private linkParentLists(
    type: string,
    entityId: EntityId,
    record: AnyRecord,
    insert: ResolvedInsertion['position'],
  ) {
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
      this.recordListEdit(defaultListKey, entityId, insert);
      const registeredLists = this.store
        .getListsForField(parentId, parent.field)
        .filter(([key]) => key !== defaultListKey);

      for (const [listKey, listState] of registeredLists) {
        this.recordListEdit(listKey, entityId, insert);
        const nextListState = applyEdit(listState, entityId, insert);
        if (nextListState === listState) {
          continue;
        }

        this.store.setList(listKey, nextListState);
      }

      if (existing[parent.field] === null || isFieldFailure(existing[parent.field])) {
        continue;
      }
      const defaultListState = this.store.getListState(defaultListKey);
      let nextField: typeof current;
      if (defaultListState) {
        const nextDefaultListState = applyEdit(defaultListState, entityId, insert);
        if (nextDefaultListState !== defaultListState) {
          this.store.setList(defaultListKey, nextDefaultListState);
        }

        const nextFieldIds = memberIds(nextDefaultListState);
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
    const { coverageById, finishChildren, walk } = this.createViewReader(
      viewComposition,
      ref,
      entityId,
      plan,
      partial,
      windowScope,
    );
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

  private createViewReader(
    viewComposition: View<any, any>,
    ref: ViewRef<string>,
    entityId: EntityId,
    plan: SelectionPlan,
    partial: boolean,
    windowScope?: string,
    rows?: { coverage: ViewCoverageBuilder; previous?: ConnectionRows },
  ) {
    let coverageById = rows?.coverage ?? new ViewCoverageBuilder();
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
    const parent = !rows && this.viewDataCache.previousState(entityId, viewComposition, ref);
    const previousState = parent || rows?.previous?.dependencies;
    const previousCoverage = parent ? new Map(parent.coverage) : rows?.previous?.coverage;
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
        return result;
      } finally {
        mergeViewCoverage(parentCoverage, coverageById);
        coverageById = parentCoverage;
      }
    };

    const readRow = (
      id: EntityId,
      node: unknown,
      path: string,
      before: ListNode | undefined,
      tag: string | undefined,
      localPath: string,
    ) => {
      const boundary = boundaryPlan && isBoundary(node) ? node : undefined;
      if (!boundary) {
        return readChild(id, node as object, path, before ?? undefined, tag, localPath);
      }
      const child = this.store.read(id);
      const errors =
        child &&
        boundaryPlan &&
        selectedErrors(
          child,
          boundaryPlan,
          this.store,
          id,
          getWindowScope(),
          path + '.*',
          coverageById,
          path,
        );
      const mode = boundaryMode(boundary);
      const previous =
        mode === 'result' ? (before as FieldResult<ViewResult | null> | undefined) : undefined;
      const value = errors
        ? null
        : readChild(
            id,
            boundary.selection as object,
            path,
            (previous ? (previous.ok ? previous.value : undefined) : before) ?? undefined,
            tag,
            localPath,
          );
      return rowResult(mode, value, errors, before);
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
      branch?: string,
      namespace?: ReadonlyArray<string>,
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
          if (embedded) {
            // Members without an ID can't be refs, so expose their fields inline.
            target.__typename = record.__typename;
            if (rawSelection.type === record.__typename) {
              walk(
                rawSelection.view,
                record,
                target,
                parentId,
                prefix,
                before,
                viewTag,
                viewPath,
                true,
                rawSelection.type,
              );
            }
            continue;
          }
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
          if (branch) {
            const child: ViewResult = { __typename: branch };
            walk(
              rawSelection.view,
              record,
              child,
              parentId,
              prefix,
              previousValue,
              viewTag,
              viewPath,
              true,
              branch,
              namespace ? [...namespace, key] : [key],
            );
            finishChildren(child);
            setRecordValue(target, key, recycleViewResult(child, previousValue));
            continue;
          }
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
        if (isViewTag(key)) {
          if (branch) {
            walk(
              (rawSelection as ViewPayload<any, any>).select,
              record,
              target,
              parentId,
              prefix,
              before,
              key,
              viewPath,
              true,
              branch,
              namespace,
            );
            continue;
          }
          addViewName(getViewTags(target, parentId), key, rawSelection as ViewPayload<any, any>);
          continue;
        }

        const resultField = namespace
          ? fragmentField(namespace, key, field)
          : isAliasedSelection(rawSelection)
            ? aliasedField(key, field)
            : key;
        const pathField = branch ? typeBranchField(branch, resultField) : resultField;
        const fieldPath = prefix ? `${prefix}.${pathField}` : pathField;
        const storageKey = getFieldKey(fieldPath, plan);
        if (isDeferredSelection(selectionKind)) {
          if (branch) {
            throw new Error(
              `fate: Cannot defer '${branch}.${field}' because an inline member has no entity ID to refetch.`,
            );
          }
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
                branch,
                namespace,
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
          if (isNodeRef(value)) {
            const { id, type } = parseEntityId(getNodeRefId(value));
            setRecordValue(target, key, recycleViewResult({ __typename: type, id }, previousValue));
            continue;
          }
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
                metadata?.windowKey ??
                  nestedWindowKey(fieldArgs?.value, getWindowScope(), fieldPath),
              );
              const entries = listState
                ? getListEntries(listState)
                : value.map((item) => ({
                    cursor: undefined,
                    id: isNodeRef(item) ? getNodeRefId(item) : (null as EntityId | null),
                  }));
              const node = isBoundary(selection.node) ? selection.node.selection : selection.node;
              if (metadata && node && typeof node === 'object' && !isMaskedNode(node)) {
                (metadata as RowConnection)[inlineRows] = {
                  cacheOnly: this.cacheOnlyRefs.has(ref),
                  entityId,
                  localPath,
                  node: selection.node as AnyRecord,
                  partial,
                  path: fieldPath,
                  plan,
                  prefix: prefix ?? '',
                  ref,
                  scope: getWindowScope(),
                  tag: viewTag,
                  view: viewComposition,
                };
              }
              const items = entries.map((entry, index) => {
                const entityId = entry.id;

                if (!entityId) {
                  const itemResult: AnyRecord = {
                    cursor: listState?.cursors?.[index],
                    node: null,
                  };
                  return itemResult;
                }

                const before = (previousValue?.items as Array<AnyRecord> | undefined)?.[index];
                const itemResult: AnyRecord = {
                  node: readRow(
                    entityId,
                    selection.node,
                    fieldPath,
                    before?.node as ListNode,
                    viewTag,
                    localPath,
                  ),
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

    return { boundaryPlan, coverageById, finishChildren, readRow, walk };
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

/**
 * Creates a client that shares normalized data between requests, views and mutations.
 *
 * @example
 * const client = createClient({ roots, transport, types });
 */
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
