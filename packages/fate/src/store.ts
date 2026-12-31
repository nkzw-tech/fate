import ViewDataCache from './cache.ts';
import { embeddedRelation, mapEmbeddedEntities, type EmbeddedSchema } from './embedded.ts';
import { argumentFieldKey } from './field-key.ts';
import { keyPart } from './key.ts';
import { compactPage, expandPage, type RepeatedEdge } from './list-page.ts';
import type { ListWindow } from './list.ts';
import {
  addPath,
  cloneMask,
  diffPaths,
  emptyMask,
  FieldMask,
  fromPaths,
  intersects,
  isCovered,
  removePath,
  toPaths,
  union,
} from './mask.ts';
import { getNodeRefId, isNodeRef } from './node-ref.ts';
import {
  isOptimisticFieldKey,
  optimisticDeletionRevision,
  optimisticFieldKey,
  optimisticFieldPath,
  optimisticIncarnationFloor,
  type OptimisticSnapshot,
  optimisticTombstone,
  preserveNewerOptimisticFields,
  readOptimisticField,
  reconcileOptimisticDeletion,
  rememberOptimisticDeletion,
  restoreField,
} from './optimistic-snapshot.ts';
import { ReadTimes } from './read-times.ts';
import { cloneCoverage, isCoverageSelection, type RecordCoverage } from './record-coverage.ts';
import { isDate } from './record.ts';
import { parseEntityId } from './ref.ts';
import {
  addIndexValue,
  appendIndexValue,
  copyIndexValues,
  indexValues,
  removeIndexValue,
  type IndexedValues,
  type ReferenceIndex,
} from './reference-index.ts';
import type { AnyRecord, ConnectionMetadata, EntityId, Pagination } from './types.ts';

/** Cached membership and pagination state for a collection of entities. */
export type List = Readonly<{
  acknowledgedInsertions?: ReadonlyArray<EntityId>;
  afterCursor?: string;
  backwardPageLimit?: number;
  beforeCursor?: string;
  cursors?: ReadonlyArray<string | undefined>;
  forwardPageLimit?: number;
  ids: ReadonlyArray<EntityId>;
  /** Size returned at the origin when the server chose or capped the page. */
  initialPageSize?: number;
  insertedAfterIds?: ReadonlyArray<EntityId>;
  insertedBeforeIds?: ReadonlyArray<EntityId>;
  liveAfterIds?: ReadonlyArray<EntityId>;
  liveBeforeIds?: ReadonlyArray<EntityId>;
  pagination?: Pagination;
  pendingAfterIds?: ReadonlyArray<EntityId>;
  pendingBeforeIds?: ReadonlyArray<EntityId>;
  /** Additional server edges, anchored to the preceding distinct member. */
  repeats?: ReadonlyArray<RepeatedEdge>;
  stale?: true;
  /** Membership changes held before any server page has been fetched. */
  unloaded?: true;
  windows?: Readonly<Record<string, ListWindow>>;
}>;

type Snapshot = {
  assigned?: AnyRecord;
  deleted: boolean;
  mask?: RecordCoverage;
  record?: AnyRecord;
};
type OptimisticWrite = { partial: AnyRecord; paths: Set<string>; replacedPaths?: Set<string> };

type OptimisticLayer = {
  apply: (deleted: boolean) => void;
  durable?: boolean;
  recompute?: boolean;
  settled?: boolean;
  // null marks an edit overtaken by a confirmed deletion of its target.
  target?: EntityId | null;
  writes: Map<EntityId, OptimisticWrite>;
};

type Snapshots = {
  lists: Map<string, List | undefined>;
  records: Map<EntityId, Snapshot>;
};

type OptimisticSavepoint = Snapshots & {
  newBaseLists: Set<string>;
  newBaseRecords: Set<EntityId>;
};

export type StorePreview = {
  lists: Map<string, readonly [List | undefined, List | undefined]>;
  records: Map<
    EntityId,
    readonly [AnyRecord | undefined, AnyRecord | undefined, assigned?: AnyRecord]
  >;
};

const viewSelection = Symbol('viewSelection');

// Completed view coverage is immutable. Flat selections already have the index we need.
function viewMask(fields: ReadonlySet<string>) {
  for (const field of fields) {
    if (field.includes('.')) {
      return fromPaths(fields);
    }
  }
  return fields;
}

function matchesFields(fields: ReadonlySet<string>, changes: FieldMask) {
  if (fields.size < changes.children.size) {
    return !fields.isDisjointFrom(changes.children);
  }
  for (const field of changes.children.keys()) {
    if (fields.has(field)) {
      return true;
    }
  }
  return false;
}

function matchesChanges(mask: FieldMask | ReadonlySet<string>, paths: Array<string>) {
  if ('children' in mask) {
    for (const path of paths) {
      if (isCovered(mask, path, true)) {
        return true;
      }
    }
  } else {
    for (const path of paths) {
      const dot = path.indexOf('.');
      if (mask.has(dot < 0 ? path : path.slice(0, dot))) {
        return true;
      }
    }
  }
  return false;
}

type Subscription = Readonly<{ fn: () => void; mask: FieldMask | ReadonlySet<string> | null }>;

export type Subscriptions = Map<EntityId, Set<Subscription>>;

export type StoreHydrationState = Readonly<{
  coverage: ReadonlyArray<readonly [EntityId, ReadonlyArray<string>]>;
  lists: ReadonlyArray<readonly [string, List]>;
  records: ReadonlyArray<readonly [EntityId, AnyRecord]>;
  stale?: ReadonlyArray<readonly [EntityId, ReadonlyArray<string>]>;
}>;

export type StoreChange =
  | Readonly<{ hydrated?: true; key: string; kind: 'list'; previousList?: List }>
  | Readonly<{
      hydrated?: true;
      invalidated?: true;
      key: EntityId;
      kind: 'record';
      patchPaths?: ReadonlySet<string>;
      paths?: Iterable<string>;
      referencesChanged: boolean;
    }>;

type PublishedChange = StoreChange & { membership?: true };

const listKeySeparator = ' __fate__ ';

type ListKeyParts = Readonly<{ field: string; hash?: string; ownerId: EntityId }>;

const decodeListKeyPart = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

const encodeListKeyPart = (part: string): string => encodeURIComponent(part);

const listKeySuffix = (field: string, hash: string): string =>
  `${listKeySeparator}${encodeListKeyPart(field)}${listKeySeparator}${encodeListKeyPart(hash)}`;

export const getListKey = (ownerId: EntityId, field: string, hash = 'default'): string =>
  `${encodeListKeyPart(ownerId)}${listKeySuffix(field, hash)}`;

export const compileListKey = (field: string, hash = 'default') => {
  const suffix = listKeySuffix(field, hash);
  return (ownerId: EntityId): string => `${encodeListKeyPart(ownerId)}${suffix}`;
};

const getOwnerFieldKey = (ownerId: EntityId, field: string): string => keyPart(ownerId) + field;

export const parseListKey = (key: string): ListKeyParts | null => {
  const parts = key.split(listKeySeparator);
  if (parts.length !== 3) {
    return null;
  }

  const [ownerId, field, hash] = parts;

  return {
    field: decodeListKeyPart(field),
    hash: hash === 'default' ? undefined : decodeListKeyPart(hash),
    ownerId: decodeListKeyPart(ownerId),
  };
};

const isPlainRecord = (value: unknown): value is AnyRecord => {
  if (value == null || typeof value !== 'object' || Array.isArray(value) || isNodeRef(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const readRecordPath = (record: AnyRecord, path: string): unknown => {
  let value: unknown = record;
  for (const key of path.split('.')) {
    value = isPlainRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  }
  return value;
};

/** Expand cached objects so a partial refresh can clear just the returned leaves. */
export const expandStalePaths = (record: AnyRecord, paths: Iterable<string>) => {
  const stale = new Set<string>();
  const ancestors = new Set<object>();
  const visit = (path: string, value: unknown) => {
    if (isPlainRecord(value) && !ancestors.has(value)) {
      const entries = Object.entries(value);
      if (entries.length && entries.every(([key]) => key && !key.includes('.'))) {
        ancestors.add(value);
        for (const [key, child] of entries) {
          visit(`${path}.${key}`, child);
        }
        ancestors.delete(value);
        return;
      }
    }
    stale.add(path);
  };
  for (const path of paths) {
    visit(path, readRecordPath(record, path));
  }
  return [...stale];
};

// Confirmed writes can carry a merged embedded object. Record which leaves
// actually changed so persistence can apply the write to another tab's value.
const collectRecordPatchPaths = (
  paths: Set<string>,
  before: unknown,
  after: unknown,
  path: string,
  selected: ReadonlyArray<string>,
  replaced: ReadonlyArray<string>,
) => {
  if (Object.is(before, after)) {
    return;
  }
  if (
    isPlainRecord(before) &&
    isPlainRecord(after) &&
    !replaced.includes(path) &&
    selected.some((entry) => entry.startsWith(`${path}.`))
  ) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      collectRecordPatchPaths(paths, before[key], after[key], `${path}.${key}`, selected, replaced);
    }
  } else {
    paths.add(path);
  }
};

const retainsExistingPath = (record: AnyRecord, path: string) => {
  let value: unknown = record;
  for (const field of path.split('.')) {
    if (!isPlainRecord(value)) {
      // An existing scalar, array, or reference replaces the entire incoming subtree.
      return true;
    }
    if (!Object.hasOwn(value, field)) {
      return false;
    }
    value = value[field];
  }
  return true;
};

const omitRestoredPath = (record: AnyRecord, path: string) => {
  const dot = path.indexOf('.');
  if (dot === -1) {
    delete record[path];
    return;
  }
  const field = path.slice(0, dot);
  const value = record[field];
  if (Object.hasOwn(record, field) && isPlainRecord(value)) {
    const next = { ...value };
    omitRestoredPath(next, path.slice(dot + 1));
    record[field] = next;
  }
};

const mergeHydrationRecords = (
  incoming: AnyRecord,
  existing: AnyRecord,
  whole: (path: string) => boolean,
  disk = false,
  prefix = '',
): AnyRecord => {
  const result: AnyRecord = Object.create(null);
  // Nested objects can keep the winning source's identity when the other
  // side adds no paths. The top-level record remains writable for reconciliation.
  let reuseExisting = !!prefix;
  let overlays: Map<string, { children: Array<string>; replace: boolean }> | undefined;
  for (const [key, value] of Object.entries(incoming)) {
    if (reuseExisting && !Object.hasOwn(existing, key)) {
      reuseExisting = false;
    }
    if (!prefix && isOptimisticFieldKey(key)) {
      const path = optimisticFieldPath(key);
      if (readOptimisticField(existing, path) || retainsExistingPath(existing, path)) {
        continue;
      }
    }
    result[key] = value;
  }
  for (const [key, value] of Object.entries(existing)) {
    if (!prefix && isOptimisticFieldKey(key)) {
      const path = optimisticFieldPath(key);
      // A whole versioned disk value can supersede the base of a page's partial writes.
      if (disk) {
        // Visit ancestors first so restoring a parent never undoes a child's newer write.
        for (let dot = path.indexOf('.'); dot > 0; dot = path.indexOf('.', dot + 1)) {
          const parent = path.slice(0, dot);
          const base = incoming[optimisticFieldKey(parent)] as OptimisticSnapshot | undefined;
          if (!base || base.revision <= (readOptimisticField(existing, parent)?.revision ?? -1)) {
            continue;
          }
          let overlay = overlays?.get(parent);
          if (!overlay) {
            overlay = {
              children: [],
              replace: !!existing[optimisticFieldKey(parent)] || whole(parent),
            };
            (overlays ??= new Map()).set(parent, overlay);
          }
          if ((value as OptimisticSnapshot).revision >= base.revision) {
            overlay.children.push(path);
          } else {
            overlay.replace = true;
          }
        }
      }
      if (!retainsExistingPath(existing, path)) {
        // Older snapshots may have a revision for an omitted field without an own value.
        omitRestoredPath(result, path);
      }
      result[key] = value;
      continue;
    }
    const previous = result[key];
    // A complete selection replaces the value, including keys removed from JSON.
    if (isPlainRecord(previous) && isPlainRecord(value)) {
      const path = prefix + key;
      result[key] = whole(path)
        ? value
        : mergeHydrationRecords(previous, value, whole, false, path + '.');
    } else {
      result[key] = value;
    }
    if (reuseExisting && !Object.is(result[key], value)) {
      reuseExisting = false;
    }
  }
  // Restore each winning base once and replay only its newer page selections.
  if (overlays) {
    for (const [parent, { children, replace }] of overlays) {
      const key = optimisticFieldKey(parent);
      result[key] = incoming[key];
      // When all page children are newer, the normal partial merge already did this.
      if (replace) {
        restoreField(result, incoming, parent);
        for (const path of children) {
          restoreField(result, existing, path);
        }
      }
    }
  }
  return reuseExisting ? existing : result;
};

// Only paths still supplied by disk can take their values from the page.
const mergeRestoredPaths = (
  previous: AnyRecord,
  incoming: AnyRecord,
  replaced: ReadonlySet<string>,
  fresh: ReadonlySet<string>,
  whole: (key: string) => boolean,
): AnyRecord => {
  // Merge in the opposite direction for disk fields, then put back any
  // newer persisted paths together with their mutation acknowledgements.
  const preferred = preserveNewerOptimisticFields(
    previous,
    mergePreservingExisting(previous, incoming, (key) => fresh.has(key), true),
    { preferVersioned: true },
  );
  const retained = { ...previous };
  for (const path of replaced) {
    omitRestoredPath(retained, path);
  }
  for (const key of Object.keys(retained)) {
    if (isOptimisticFieldKey(key) && coversPath(replaced, optimisticFieldPath(key))) {
      delete retained[key];
    }
  }
  // Removing a nested path leaves a partial branch even if it was once complete.
  return mergePreservingExisting(
    preferred,
    retained,
    (path) => whole(path) && readRecordPath(retained, path) === readRecordPath(previous, path),
  );
};

/** Whether `path` or one of its ancestors is in `paths`. */
export const coversPath = (paths: ReadonlySet<string>, path: string) => {
  for (let end = path.length; end > 0; end = path.lastIndexOf('.', end - 1)) {
    if (paths.has(path.slice(0, end))) {
      return true;
    }
  }
  return false;
};

/** Keep each field's snapshot metadata with the value selected by the merge. */
export const mergePreservingExisting = (
  incoming: AnyRecord,
  existing: AnyRecord,
  whole: (path: string) => boolean,
  disk = false,
): AnyRecord =>
  // oxlint-disable-next-line quality/no-known-value-widening -- Only recursively merge plain objects; other record-shaped instances must retain their identity.
  isPlainRecord(incoming) && isPlainRecord(existing)
    ? mergeHydrationRecords(incoming, existing, whole, disk)
    : existing;

export const areHydrationValuesEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) {
    return true;
  }

  if (isNodeRef(left) || isNodeRef(right)) {
    return isNodeRef(left) && isNodeRef(right) && getNodeRefId(left) === getNodeRefId(right);
  }

  if (isDate(left) || isDate(right)) {
    return isDate(left) && isDate(right) && left.getTime() === right.getTime();
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => areHydrationValuesEqual(value, right[index]))
    );
  }

  if (!isPlainRecord(left) || !isPlainRecord(right)) {
    return false;
  }

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) => Object.hasOwn(right, key) && areHydrationValuesEqual(left[key], right[key]),
    )
  );
};

const areMasksEqual = (left: FieldMask | undefined, right: FieldMask | undefined): boolean => {
  if (left === right || (left?.all && right?.all)) {
    return true;
  }
  if (!left || !right || left.all !== right.all || left.children.size !== right.children.size) {
    return false;
  }
  for (const [key, child] of left.children) {
    if (!areMasksEqual(child, right.children.get(key))) {
      return false;
    }
  }
  return true;
};

const emptyFunction = () => {};

const hasReferences = (value: unknown): boolean =>
  isNodeRef(value) || (Array.isArray(value) && value.some(isNodeRef));

// Normalization recreates relation references and arrays when a layer is replayed.
const areNormalizedValuesEqual = (left: unknown, right: unknown): boolean =>
  Object.is(left, right) ||
  (isNodeRef(left) && isNodeRef(right) && getNodeRefId(left) === getNodeRefId(right)) ||
  (Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((value, index) => areNormalizedValuesEqual(value, right[index])));

const areListIdsEqual = (
  left: ReadonlyArray<EntityId> | undefined,
  right: ReadonlyArray<EntityId> | undefined,
): boolean =>
  left === right ||
  (left?.length === right?.length && !!left && left.every((id, index) => id === right?.[index]));

export function withoutListMembers(list: List, targetIds: EntityId | ReadonlySet<EntityId>): List {
  if (list.repeats?.length) {
    return compactPage(withoutListMembers(expandPage(list), targetIds));
  }
  const { ids, pagination } = list;
  const keep = (id: EntityId) =>
    typeof targetIds === 'string' ? id !== targetIds : !targetIds.has(id);
  let removedNext = false;
  let removedPrevious = false;
  // Moving a pending or hidden edge leaves the visible window untouched.
  // Copy both arrays only when the first visible member is removed.
  let entityIds: Array<EntityId> | undefined;
  let cursors: Array<string | undefined> | undefined;
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index];
    if (keep(id)) {
      entityIds?.push(id);
      cursors?.push(list.cursors?.[index]);
      continue;
    }
    if (!entityIds) {
      entityIds = ids.slice(0, index);
      cursors = list.cursors?.slice(0, index);
    }
    // Page tokens can be opaque. Only replace a cursor owned by the removed edge.
    const cursor = list.cursors?.[index];
    if (cursor !== undefined) {
      removedNext ||= cursor === pagination?.nextCursor;
      removedPrevious ||= cursor === pagination?.previousCursor;
    }
  }

  // Keep an explicit cap for shared previews. They check the remaining
  // size against the cap, even after another reader loads more rows.
  const coverage = (limit?: number) =>
    limit !== undefined &&
    list.initialPageSize === undefined &&
    entityIds &&
    entityIds.length < limit
      ? undefined
      : limit;
  return {
    acknowledgedInsertions: list.acknowledgedInsertions?.filter(keep),
    afterCursor: list.afterCursor,
    backwardPageLimit: coverage(list.backwardPageLimit),
    beforeCursor: list.beforeCursor,
    cursors: cursors ?? list.cursors,
    forwardPageLimit: coverage(list.forwardPageLimit),
    ids: entityIds ?? ids,
    initialPageSize: list.initialPageSize,
    insertedAfterIds: list.insertedAfterIds?.filter(keep),
    insertedBeforeIds: list.insertedBeforeIds?.filter(keep),
    liveAfterIds: list.liveAfterIds?.filter(keep),
    liveBeforeIds: list.liveBeforeIds?.filter(keep),
    pagination:
      pagination && (removedNext || removedPrevious)
        ? {
            ...pagination,
            nextCursor: removedNext
              ? (cursors?.findLast((cursor) => cursor !== undefined) ?? list.afterCursor)
              : pagination.nextCursor,
            previousCursor: removedPrevious
              ? (cursors?.find((cursor) => cursor !== undefined) ?? list.beforeCursor)
              : pagination.previousCursor,
          }
        : pagination,
    pendingAfterIds: list.pendingAfterIds?.filter(keep),
    pendingBeforeIds: list.pendingBeforeIds?.filter(keep),
    stale: list.stale,
    unloaded: list.unloaded,
    windows: list.windows,
  };
}

function collectReferences(ids: IndexedValues | undefined, value: unknown) {
  if (isNodeRef(value)) {
    return appendIndexValue(ids, getNodeRefId(value));
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isNodeRef(item)) {
        ids = appendIndexValue(ids, getNodeRefId(item));
      }
    }
  }
  return ids;
}

export function withoutReferences(value: unknown, targetIds: ReadonlySet<EntityId>) {
  if (Array.isArray(value)) {
    const filtered = value.filter(
      (item) => !(isNodeRef(item) && targetIds.has(getNodeRefId(item))),
    );
    return filtered.length === value.length ? value : filtered;
  }
  return isNodeRef(value) && targetIds.has(getNodeRefId(value)) ? null : value;
}

export class Store {
  /** @internal Only allocated for timestamped responses. */
  readTimes?: ReadTimes;

  /** @internal A fresh store can use the snapshot time without walking its rows. */
  trackReadTime(at: number | undefined, replace = false) {
    if (replace || !this.readTimes) {
      if (at !== undefined) {
        this.readTimes = new ReadTimes(
          replace || (!this.records.size && !this.lists.size) ? at : undefined,
        );
      } else if (replace) {
        delete this.readTimes;
      }
    } else if (this.readTimes.common !== at) {
      this.readTimes.common = undefined;
    }
  }

  private collectionRevision = 0;
  private sweeps = 0;

  /** @internal Only an actual sweep can collect data while a reader is disconnected. */
  get collectionCount() {
    return this.sweeps;
  }

  /** @internal Changes on writes and on subscription changes that can pin field variants. */
  get gcRevision() {
    return this.collectionRevision;
  }

  /** @internal GC inside a transaction cannot cache an intermediate state. */
  get isInTransaction() {
    return this.transactionSnapshots !== undefined;
  }

  private coverage = new Map<EntityId, RecordCoverage>();
  private readonly stalePaths = new Map<EntityId, ReadonlyArray<string>>();
  private listKeysByOwnerField: ReferenceIndex = new Map();
  private listKeysByReferencedEntity: ReferenceIndex = new Map();
  private lists = new Map<string, List>();
  private recordReferenceFields = new Map<EntityId, ReferenceIndex>();
  private recordReferencesByTarget = new Map<EntityId, ReferenceIndex>();
  private records = new Map<EntityId, AnyRecord>();
  private hasVersionedDeletions = false;
  private subscriptions: Subscriptions = new Map();
  // Only retain deletion state while there are readers who may still hold a snapshot.
  private readonly deletedRecords = new Set<EntityId>();
  private listSubscriptions = new Map<string, Set<() => void>>();

  private readonly optimisticLayers = new Set<OptimisticLayer>();
  private readonly optimisticBase: Snapshots = { lists: new Map(), records: new Map() };
  private recordingLayer: OptimisticLayer | undefined;
  private rebase: Snapshots | undefined;
  private optimisticSavepoint: OptimisticSavepoint | undefined;

  constructor(
    private readonly onRebase?: (ids: ReadonlySet<EntityId>, lists: ReadonlySet<string>) => void,
    private readonly onChange?: (change: PublishedChange, owner?: ListKeyParts | null) => void,
    private readonly embedded?: () => EmbeddedSchema | undefined,
  ) {}

  private transactionSnapshots: Snapshots | undefined;
  private transactionStale: Map<EntityId, ReadonlyArray<string> | undefined> | undefined;
  private transactionChanges: Array<() => void> | undefined;
  private transactionSubscribers: Set<() => void> | undefined;
  private previewing = false;
  private batchSubscribers: Set<() => void> | undefined;

  get isPreviewing() {
    return this.previewing;
  }

  /** @internal Include explicit assignments even when the store skipped an identical write. */
  capturePreviewAssignment(id: EntityId, assigned: AnyRecord) {
    this.captureTransactionRecord(id);
    this.transactionSnapshots!.records.get(id)!.assigned = assigned;
  }

  /** Run a synchronous update without publishing it or retaining its changes. */
  preview<T>(apply: () => void, read: (changes: StorePreview) => T): T {
    if (this.transactionChanges) {
      throw new Error('fate: Cannot preview changes inside a store transaction.');
    }
    const baseRecords = new Map(this.optimisticBase.records);
    const baseLists = new Map(this.optimisticBase.lists);
    this.previewing = true;
    try {
      return this.transaction(() => {
        apply();
        const changes = this.transactionSnapshots!;
        return read({
          lists: new Map(
            [...changes.lists].map(([key, list]) => [
              key,
              [baseLists.has(key) ? baseLists.get(key) : list, this.readConfirmedList(key)],
            ]),
          ),
          records: new Map(
            [...changes.records].map(([id, { assigned, record }]) => [
              id,
              [
                baseRecords.has(id) ? baseRecords.get(id)?.record : record,
                this.confirmedRecord(id),
                assigned,
              ],
            ]),
          ),
        });
      });
    } finally {
      this.previewing = false;
    }
  }

  /** Publish a synchronous graph update atomically, restoring data if it throws. */
  transaction<T>(apply: () => T): T {
    if (this.transactionChanges) {
      return apply();
    }
    const snapshot: Snapshots = { lists: new Map(), records: new Map() };
    const stale = new Map<EntityId, ReadonlyArray<string> | undefined>();
    this.transactionSnapshots = snapshot;
    this.transactionStale = stale;
    const layers = [...this.optimisticLayers].map((layer) => ({
      apply: layer.apply,
      layer,
      settled: layer.settled,
      target: layer.target,
      writes: new Map(layer.writes),
    }));
    const baseRecords = new Map(this.optimisticBase.records);
    const baseLists = new Map(this.optimisticBase.lists);
    const changes: Array<() => void> = [];
    const subscribers = new Set<() => void>();
    this.transactionChanges = changes;
    this.transactionSubscribers = subscribers;
    let result: T;
    let completed = false;
    try {
      result = apply();
      if (result && typeof result === 'object' && 'then' in result) {
        throw new Error('fate: Store transactions must be synchronous.');
      }
      completed = true;
    } finally {
      this.transactionSnapshots = undefined;
      this.transactionStale = undefined;
      this.transactionChanges = undefined;
      this.transactionSubscribers = undefined;
      if (!completed || this.previewing) {
        for (const [id, { deleted, mask, record }] of snapshot.records) {
          const current = this.records.get(id);
          if (current !== record) {
            if (current) {
              this.removeRecordReferenceIndexes(id, current);
            }
            if (record) {
              this.records.set(id, record);
              this.addRecordReferenceIndexes(id, record);
            } else {
              this.records.delete(id);
            }
          }
          if (mask) {
            this.coverage.set(id, mask);
          } else {
            this.coverage.delete(id);
          }
          this.restoreRecordDeletion(id, deleted);
          const paths = stale.get(id);
          if (paths) {
            this.stalePaths.set(id, paths);
          } else {
            this.stalePaths.delete(id);
          }
        }
        for (const [key, list] of snapshot.lists) {
          const current = this.lists.get(key);
          if (current !== list) {
            if (current) {
              this.removeListIndexes(key, current);
            }
            if (list) {
              this.lists.set(key, list);
              this.addListIndexes(key, list);
            } else {
              this.lists.delete(key);
            }
          }
        }
        this.optimisticLayers.clear();
        for (const { apply, layer, settled, target, writes } of layers) {
          layer.apply = apply;
          layer.settled = settled;
          layer.target = target;
          layer.writes = writes;
          this.optimisticLayers.add(layer);
        }
        this.optimisticBase.records = baseRecords;
        this.optimisticBase.lists = baseLists;
      }
    }
    if (this.previewing) {
      return result;
    }
    for (const change of changes) {
      change();
    }
    for (const subscriber of subscribers) {
      if (this.batchSubscribers) {
        this.batchSubscribers.add(subscriber);
        continue;
      }
      try {
        subscriber();
      } catch {
        /* Subscribers cannot undo a committed update. */
      }
    }
    return result;
  }

  /** @internal Notify each reader once after a synchronous update, including failed partial writes. */
  batch<T>(apply: () => T): T {
    if (
      this.batchSubscribers ||
      this.transactionSubscribers ||
      (!this.subscriptions.size && !this.listSubscriptions.size)
    ) {
      return apply();
    }
    const subscribers = new Set<() => void>();
    this.batchSubscribers = subscribers;
    try {
      return apply();
    } finally {
      this.batchSubscribers = undefined;
      for (const subscriber of subscribers) {
        try {
          subscriber();
        } catch {
          /* Subscribers cannot undo an update. */
        }
      }
    }
  }

  /** @internal Defer bookkeeping until the surrounding transaction commits. */
  afterCommit(apply: () => void) {
    if (this.transactionChanges) {
      this.transactionChanges.push(apply);
    } else {
      apply();
    }
  }

  private editingList = false;

  /** @internal Record incremental edge changes even when a transaction defers notification. */
  editList(apply: () => void) {
    const previous = this.editingList;
    this.editingList = true;
    try {
      apply();
    } finally {
      this.editingList = previous;
    }
  }

  private publishChange(change: PublishedChange, owner?: ListKeyParts | null) {
    if (this.editingList) {
      change.membership = true;
    }
    this.afterCommit(() => this.onChange?.(change, owner));
  }

  get hasOptimisticUpdates(): boolean {
    return this.optimisticLayers.size > 0;
  }

  /** @internal Whether a temporary optimistic layer is being replayed. */
  get isRecordingOptimistic(): boolean {
    return this.recordingLayer !== undefined;
  }

  get isRebasing(): boolean {
    return this.rebase !== undefined;
  }

  /** Apply a synchronous cache update beneath the pending optimistic layers. */
  update<T>(apply: () => T): T {
    return this.batch(() => this.updateOptimistic(apply));
  }

  private updateOptimistic<T>(apply: () => T): T {
    if (this.rebase || this.optimisticLayers.size === 0) {
      return apply();
    }

    const rebase: Snapshots = { lists: new Map(), records: new Map() };
    this.rebase = rebase;
    try {
      // Undo the pending writes once to expose the authoritative state.
      for (const [id, snapshot] of this.optimisticBase.records) {
        this.restore(id, snapshot);
      }
      for (const [key, list] of this.optimisticBase.lists) {
        this.writeList(key, list, undefined, false);
      }
      this.optimisticBase.records.clear();
      this.optimisticBase.lists.clear();
      return apply();
    } finally {
      try {
        for (const layer of this.optimisticLayers) {
          layer.writes.clear();
          this.recordingLayer = layer;
          layer.apply(layer.target === null);
        }
      } finally {
        this.recordingLayer = undefined;
        const records = this.getRebaseChanges(rebase);
        const lists = new Set<string>();
        for (const [key, before] of rebase.lists) {
          if (!areHydrationValuesEqual(before, this.lists.get(key))) {
            lists.add(key);
            // Connection metadata belongs to its owner's view even when IDs match.
            const owner = parseListKey(key);
            if (owner) {
              if (!records.has(owner.ownerId)) {
                records.set(owner.ownerId, new Set([argumentFieldKey(owner.field, owner.hash)]));
              } else {
                records.get(owner.ownerId)?.add(argumentFieldKey(owner.field, owner.hash));
              }
            }
          } else if (before) {
            this.lists.set(key, before);
          }
        }
        this.rebase = undefined;
        if (!this.previewing) {
          this.onRebase?.(new Set(records.keys()), lists);
        }
        for (const [id, paths] of records) {
          this.notify(id, paths, false);
        }
        for (const key of lists) {
          this.notifyListSubscribers(key, false);
        }
      }
    }
  }

  private getRebaseChanges(rebase: Snapshots): Map<EntityId, Set<string> | undefined> {
    const changes = new Map<EntityId, Set<string> | undefined>();
    for (const [id, before] of rebase.records) {
      const after = this.records.get(id);
      const mask = this.coverage.get(id);
      if (
        Boolean(before.record) !== Boolean(after) ||
        before.deleted !== this.deletedRecords.has(id) ||
        before.mask?.all !== mask?.all
      ) {
        changes.set(id, undefined);
        continue;
      }
      const paths = new Set<string>();
      for (const key of new Set([
        ...Object.keys(before.record ?? {}),
        ...Object.keys(after ?? {}),
      ])) {
        if (
          Object.hasOwn(before.record ?? {}, key) !== Object.hasOwn(after ?? {}, key) ||
          !areNormalizedValuesEqual(before.record?.[key], after?.[key])
        ) {
          paths.add(key);
        }
      }
      if (!areMasksEqual(before.mask, mask)) {
        for (const path of before.mask ? toPaths(before.mask) : []) {
          if (!mask || !isCovered(mask, path)) {
            paths.add(path);
          }
        }
        for (const path of mask ? toPaths(mask) : []) {
          if (!before.mask || !isCovered(before.mask, path)) {
            paths.add(path);
          }
        }
      }
      if (paths.size > 0) {
        changes.set(id, paths);
      } else if (before.record) {
        // Keep referential equality as well as suppressing redundant notifications.
        // Relation indexes already describe the same normalized IDs.
        this.records.set(id, before.record);
      }
    }
    return changes;
  }

  /** Returns an idempotent settlement function; omit its update to roll back. */
  optimisticUpdate(
    apply: (deleted: boolean) => void,
    durable = false,
    recompute = false,
    target?: EntityId,
  ): (commit?: (deleted: boolean) => void) => void {
    const layer: OptimisticLayer = { apply, durable, recompute, target, writes: new Map() };
    const settle = (commit?: (deleted: boolean) => void) => {
      if (!this.optimisticLayers.has(layer) || layer.settled) {
        return;
      }
      this.update(() => {
        // A newer completed mutation must not reveal an older pending value.
        // Keep only its overlapping optimistic fields visible until those older
        // operations finish; its complete server response still enters the base.
        const overlays =
          commit && !recompute
            ? this.getPendingOverlap(layer, layer.writes)
            : new Map<EntityId, OptimisticWrite>();
        if (overlays.size > 0) {
          layer.settled = true;
          layer.apply = () => {
            for (const [id, { partial, paths, replacedPaths }] of this.getPendingOverlap(
              layer,
              overlays,
            )) {
              this.merge(id, partial, paths, replacedPaths);
            }
          };
        } else {
          this.optimisticLayers.delete(layer);
        }
        for (const pending of this.optimisticLayers) {
          if (!pending.settled) {
            break;
          }
          this.optimisticLayers.delete(pending);
        }
        commit?.(layer.target === null);
      });
    };
    this.optimisticLayers.add(layer);
    try {
      this.update(() => {});
    } catch (error) {
      settle();
      throw error;
    }
    return settle;
  }

  private getPendingOverlap(
    layer: OptimisticLayer,
    writes: ReadonlyMap<EntityId, OptimisticWrite>,
  ) {
    const earlier: Array<OptimisticLayer> = [];
    for (const pending of this.optimisticLayers) {
      if (pending === layer) {
        break;
      }
      if (!pending.settled && !pending.recompute) {
        earlier.push(pending);
      }
    }
    const overlaps = new Map<EntityId, OptimisticWrite>();
    for (const [id, write] of writes) {
      // Replaying relation references would resurrect resolved temporary IDs.
      const partial = Object.fromEntries(
        Object.entries(write.partial).filter(
          ([key, value]) =>
            !hasReferences(value) &&
            earlier.some(({ writes }) => {
              const previous = writes.get(id)?.partial;
              return previous && Object.hasOwn(previous, key) && !hasReferences(previous[key]);
            }),
        ),
      );
      if (Object.keys(partial).length) {
        overlaps.set(id, {
          partial,
          paths: new Set(
            [...write.paths].filter((path) => Object.hasOwn(partial, path.split('.')[0])),
          ),
          replacedPaths:
            write.replacedPaths &&
            new Set(
              [...write.replacedPaths].filter((path) => Object.hasOwn(partial, path.split('.')[0])),
            ),
        });
      }
    }
    return overlaps;
  }

  /** Apply a computed patch without leaving partial writes if normalization fails. */
  applyOptimisticPatch(apply: () => void, ignoreFailure: boolean) {
    const savepoint: OptimisticSavepoint = {
      lists: new Map(),
      newBaseLists: new Set(),
      newBaseRecords: new Set(),
      records: new Map(),
    };
    this.optimisticSavepoint = savepoint;
    try {
      apply();
    } catch (error) {
      this.optimisticSavepoint = undefined;
      for (const [id, snapshot] of savepoint.records) {
        this.restore(id, snapshot);
      }
      for (const [key, list] of savepoint.lists) {
        this.writeList(key, list, undefined, false);
      }
      for (const id of savepoint.newBaseRecords) {
        this.optimisticBase.records.delete(id);
      }
      for (const key of savepoint.newBaseLists) {
        this.optimisticBase.lists.delete(key);
      }
      this.recordingLayer?.writes.clear();
      if (!ignoreFailure) {
        throw error;
      }
    } finally {
      this.optimisticSavepoint = undefined;
    }
  }

  private captureTransactionRecord(id: EntityId) {
    if (this.transactionSnapshots && !this.transactionSnapshots.records.has(id)) {
      const mask = this.coverage.get(id);
      this.transactionSnapshots.records.set(id, {
        deleted: this.deletedRecords.has(id),
        // Compiled coverage is immutable; mergeInternal copies it before edits.
        mask: mask && (mask.sharedPaths ? mask : cloneCoverage(mask)),
        record: this.records.get(id),
      });
      this.transactionStale?.set(id, this.stalePaths.get(id));
    }
  }

  private captureRecord(id: EntityId) {
    this.collectionRevision++;
    this.captureTransactionRecord(id);

    if (!this.rebase) {
      return;
    }
    const savepoint = this.optimisticSavepoint;
    if (savepoint && !this.optimisticBase.records.has(id)) {
      savepoint.newBaseRecords.add(id);
    }
    for (const target of [this.rebase, this.recordingLayer && this.optimisticBase, savepoint]) {
      if (target && !target.records.has(id)) {
        const mask = this.coverage.get(id);
        target.records.set(id, {
          deleted: this.deletedRecords.has(id),
          mask: mask && (mask.sharedPaths ? mask : cloneCoverage(mask)),
          record: this.records.get(id),
        });
      }
    }
  }

  private captureList(key: string) {
    this.collectionRevision++;
    if (this.transactionSnapshots && !this.transactionSnapshots.lists.has(key)) {
      this.transactionSnapshots.lists.set(key, this.lists.get(key));
    }
    if (!this.rebase) {
      return;
    }
    const savepoint = this.optimisticSavepoint;
    if (savepoint && !this.optimisticBase.lists.has(key)) {
      savepoint.newBaseLists.add(key);
    }
    for (const target of [this.rebase, this.recordingLayer && this.optimisticBase, savepoint]) {
      if (target && !target.lists.has(key)) {
        target.lists.set(key, this.lists.get(key));
      }
    }
  }

  get hasTransientOptimisticUpdates(): boolean {
    return [...this.optimisticLayers].some((layer) => !layer.durable);
  }

  getOptimisticRoots() {
    return {
      baseRecords: [...this.optimisticBase.records.values()].flatMap(({ record }) =>
        record ? [record] : [],
      ),
      lists: [...this.optimisticBase.lists.keys()],
      records: [
        ...this.optimisticBase.records.keys(),
        ...[...this.optimisticBase.lists.values()].flatMap((list) =>
          list
            ? [
                ...list.ids,
                ...(list.pendingBeforeIds ?? []),
                ...(list.pendingAfterIds ?? []),
                ...(list.liveBeforeIds ?? []),
                ...(list.liveAfterIds ?? []),
              ]
            : [],
        ),
      ],
    };
  }

  /** @internal Indexed owners needed for mutation rollback. */
  getPersistenceOwners(id: EntityId, visit?: (owner: EntityId, field: string) => void) {
    if (visit) {
      for (const [owner, fields] of this.recordReferencesByTarget.get(id) ?? []) {
        for (const field of indexValues(fields)) {
          visit(owner, field);
        }
      }
    }
    return {
      lists: copyIndexValues(this.listKeysByReferencedEntity.get(id)),
      records: [...(this.recordReferencesByTarget.get(id)?.keys() ?? [])],
    };
  }

  /** Check incoming references without treating optimistic relationships as confirmed. */
  hasConfirmedRecordReference(
    target: EntityId,
    include: (owner: EntityId, field: string) => boolean,
  ): boolean {
    for (const [owner, fields] of this.recordReferencesByTarget.get(target) ?? []) {
      if (!this.optimisticBase.records.has(owner)) {
        for (const field of indexValues(fields)) {
          if (include(owner, field)) {
            return true;
          }
        }
      }
    }
    for (const [owner, { record }] of this.optimisticBase.records) {
      for (const [field, value] of Object.entries(record ?? {})) {
        if (include(owner, field)) {
          const refs = this.getRecordFieldReferences(owner, field, value);
          if (typeof refs === 'string' ? refs === target : refs?.has(target)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** @internal List keys whose result depends on this entity's coverage. */
  getListKeysForEntity(id: EntityId): ReadonlyArray<string> {
    return copyIndexValues(this.listKeysByReferencedEntity.get(id));
  }

  /** @internal Read one confirmed record without copying the cache. */
  readConfirmed(id: EntityId, includeDeleted = false) {
    const snapshot = this.optimisticBase.records.get(id);
    const record = snapshot ? snapshot.record : this.records.get(id);
    const mask = snapshot ? snapshot.mask : this.coverage.get(id);
    const stale = this.stalePaths.get(id);
    return record &&
      (includeDeleted ||
        !this.hasVersionedDeletions ||
        optimisticDeletionRevision(record) === undefined)
      ? { paths: mask ? toPaths(mask) : [], record, ...(stale && { stale }) }
      : undefined;
  }

  /** @internal Read confirmed data without allocating coverage paths or a snapshot wrapper. */
  confirmedRecord(id: EntityId) {
    const snapshot = this.optimisticBase.records.get(id);
    const record = snapshot ? snapshot.record : this.records.get(id);
    return this.hasVersionedDeletions && optimisticDeletionRevision(record) !== undefined
      ? undefined
      : record;
  }

  /** @internal */
  recordIds() {
    return this.records.keys();
  }

  /** @internal */
  confirmedRelationList(owner: EntityId, field: string, hash?: string) {
    return this.readConfirmedList(getListKey(owner, field, hash));
  }

  /** @internal */
  readConfirmedList(key: string) {
    return this.optimisticBase.lists.has(key)
      ? this.optimisticBase.lists.get(key)
      : this.lists.get(key);
  }

  dehydrateConfirmed(): StoreHydrationState {
    const records = new Map(this.records);
    const coverage = new Map(this.coverage);
    const lists = new Map(this.lists);
    for (const [id, snapshot] of this.optimisticBase.records) {
      if (snapshot.record === undefined) {
        records.delete(id);
      } else {
        records.set(id, snapshot.record);
      }
      if (snapshot.mask === undefined) {
        coverage.delete(id);
      } else {
        coverage.set(id, snapshot.mask);
      }
    }
    for (const [key, list] of this.optimisticBase.lists) {
      if (list === undefined) {
        lists.delete(key);
      } else {
        lists.set(key, list);
      }
    }
    return {
      coverage: [...coverage].map(([id, mask]) => [id, toPaths(mask)]),
      lists: [...lists],
      records: [...records],
      ...(this.stalePaths.size && { stale: [...this.stalePaths] }),
    };
  }

  dehydrate(): StoreHydrationState {
    return {
      coverage: [...this.coverage].map(([id, mask]) => [id, toPaths(mask)]),
      lists: [...this.lists],
      records: [...this.records],
      ...(this.stalePaths.size && { stale: [...this.stalePaths] }),
    };
  }

  /** @internal Check before registering client roots for optimistic replay. */
  assertCanHydrate() {
    if (this.transactionChanges || this.rebase) {
      throw new Error('fate: Cannot hydrate during a store update.');
    }
  }

  hydrate(
    state: StoreHydrationState,
    mode: 'preserve-existing' | 'replace',
    options: {
      deferNotifications?: boolean;
      initialRecords?: WeakSet<AnyRecord>;
      readAt?: number | undefined;
      /** Data restored from disk, which `preserve-existing` lets the snapshot replace. */
      restored?: Readonly<{
        /** Paths in the confirmed record still supplied by disk. */
        fields: (id: EntityId, record: AnyRecord) => ReadonlySet<string> | undefined;
        /** Whether `list`, the list the snapshot would replace, came from disk. */
        list: (key: string, list: List) => boolean;
        /** Disk-only records the server found missing. */
        missing?: ReadonlySet<EntityId>;
      }>;
    } = {},
  ) {
    this.assertCanHydrate();
    this.collectionRevision++;
    const visibleCoverage = this.coverage;
    const visibleLists = this.lists;
    const visibleRecords = this.records;
    let previousCoverage = visibleCoverage;
    let previousLists = visibleLists;
    let previousRecords = visibleRecords;
    const layered = this.optimisticLayers.size > 0;
    if (layered) {
      // Merge the snapshot into the confirmed base, then replay optimistic
      // layers on top so settling them reveals the hydrated data.
      previousCoverage = new Map(visibleCoverage);
      previousLists = new Map(visibleLists);
      previousRecords = new Map(visibleRecords);
      for (const [id, { deleted, mask, record }] of this.optimisticBase.records) {
        this.restoreRecordDeletion(id, deleted);
        if (record === undefined) {
          previousRecords.delete(id);
        } else {
          previousRecords.set(id, record);
        }
        if (mask === undefined) {
          previousCoverage.delete(id);
        } else {
          previousCoverage.set(id, mask);
        }
      }
      for (const [key, list] of this.optimisticBase.lists) {
        if (list === undefined) {
          previousLists.delete(key);
        } else {
          previousLists.set(key, list);
        }
      }
      this.optimisticBase.records.clear();
      this.optimisticBase.lists.clear();
    }
    const coverage = new Map<EntityId, RecordCoverage>();
    if (mode === 'preserve-existing') {
      for (const [id, mask] of previousCoverage) {
        coverage.set(id, mask.sharedPaths ? mask : cloneCoverage(mask));
      }
    }
    const lists = mode === 'replace' ? new Map<string, List>() : new Map(previousLists);
    const records = mode === 'replace' ? new Map<EntityId, AnyRecord>() : new Map(previousRecords);

    if (options.restored?.missing) {
      for (const id of options.restored.missing) {
        records.delete(id);
        coverage.delete(id);
        this.stalePaths.delete(id);
      }
    }

    this.trackReadTime(options.readAt, mode === 'replace');
    const incomingCoverage = new Map(state.coverage);
    for (const [id, incoming] of state.records) {
      this.deletedRecords.delete(id);
      const previous = records.get(id);
      const restored =
        previous && mode === 'preserve-existing'
          ? options.restored?.fields(id, previous)
          : undefined;
      const replaced =
        restored && new Set([...restored].filter((path) => retainsExistingPath(incoming, path)));
      const fresh = replaced?.size ? new Set(incomingCoverage.get(id)) : undefined;
      if (fresh && replaced) {
        // Paths the snapshot now provides are no longer stale.
        const stale = this.stalePaths.get(id)?.filter((path) => {
          const field = path.split('.', 1)[0];
          return (
            !coversPath(replaced, path) ||
            (readOptimisticField(previous, path)?.revision ?? -1) >
              (readOptimisticField(incoming, path)?.revision ?? -1) ||
            (isPlainRecord(previous![field]) &&
              isPlainRecord(incoming[field]) &&
              !coversPath(fresh, path))
          );
        });
        if (stale?.length) {
          this.stalePaths.set(id, stale);
        } else {
          this.stalePaths.delete(id);
        }
      }
      let next = incoming;
      if (previous && mode === 'preserve-existing' && !options.initialRecords?.has(previous)) {
        const mask = coverage.get(id);
        const whole = (key: string) => !!mask && isCovered(mask, key);
        next =
          reconcileOptimisticDeletion(previous, incoming) ??
          (fresh && replaced
            ? mergeRestoredPaths(previous, incoming, replaced, fresh, whole)
            : mergePreservingExisting(incoming, previous, whole));
      }
      // A disk value may equal the snapshot but still have a different identity.
      // Keep the snapshot's winning paths so the hydration reader sees the same inputs.
      records.set(
        id,
        previous && !replaced?.size && areHydrationValuesEqual(previous, next) ? previous : next,
      );
      if (optimisticDeletionRevision(next) !== undefined) {
        this.enableVersionedDeletions();
        coverage.delete(id);
      }
    }

    let last: { mask: RecordCoverage; paths: ReadonlyArray<string> } | undefined;
    for (const [id, paths] of state.coverage) {
      if (this.hasVersionedDeletions && optimisticDeletionRevision(records.get(id)) !== undefined) {
        continue;
      }
      const previous = coverage.get(id);
      if (
        previous &&
        mode === 'preserve-existing' &&
        !options.initialRecords?.has(previousRecords.get(id)!)
      ) {
        const merged = previous.sharedPaths ? cloneCoverage(previous) : previous;
        if (merged !== previous) {
          coverage.set(id, merged);
        }
        union(merged, fromPaths(paths));
        if (previous.readAt !== undefined || options.readAt !== undefined) {
          merged.readAt = Math.min(previous.readAt ?? 0, options.readAt ?? 0);
          merged.latest = undefined;
        }
      } else if (last?.paths === paths) {
        // Opt into the same copy-on-write behavior as shared network selections.
        last.mask.sharedPaths ??= [...paths];
        coverage.set(id, last.mask);
      } else {
        last = { mask: fromPaths(paths), paths };
        if (options.readAt !== undefined) {
          last.mask.readAt = options.readAt;
        }
        coverage.set(id, last.mask);
      }
    }

    let incomingRecords: Map<EntityId, AnyRecord> | undefined;
    for (const [key, list] of state.lists) {
      const previous = lists.get(key);
      const owner = parseListKey(key);
      // Replacing an untouched initializer also replaces its relationship membership.
      const initialOwner =
        owner && options.initialRecords?.has(previousRecords.get(owner.ownerId)!);
      if (
        mode === 'replace' ||
        !previous ||
        initialOwner ||
        options.restored?.list(key, previous)
      ) {
        // Keep list membership in sync with the winning relationship field.
        if (owner && previous && mode === 'preserve-existing' && !initialOwner) {
          const field = argumentFieldKey(owner.field, owner.hash);
          const selected = readOptimisticField(records.get(owner.ownerId), field);
          if (selected) {
            incomingRecords ??= new Map(state.records);
            const incoming = readOptimisticField(incomingRecords.get(owner.ownerId), field);
            if (!incoming || selected.revision > incoming.revision) {
              continue;
            }
          }
        }
        lists.set(key, list);
        if (options.readAt !== undefined) {
          this.readTimes?.page(undefined, list, options.readAt);
        }
      }
    }

    if (mode === 'replace') {
      this.stalePaths.clear();
      this.deletedRecords.clear();
    }
    // Judge staleness against the confirmed base rather than optimistic values,
    // because stale paths are not layered and outlive the optimistic updates.
    this.coverage = previousCoverage;
    this.records = previousRecords;
    for (const [id, paths] of state.stale ?? []) {
      this.restoreRecordStaleness(id, paths, mode === 'replace');
    }
    this.coverage = coverage;
    this.lists = lists;
    this.records = records;
    this.rebuildIndexes();
    if (layered) {
      // Write directly to the confirmed base until the layers are replayed.
      this.rebase = { lists: new Map(), records: new Map() };
    }
    try {
      const deleted = new Set<EntityId>();
      for (const [id, record] of records) {
        if (optimisticDeletionRevision(record) !== undefined) {
          deleted.add(id);
        }
      }
      this.removeReferencesToMany(deleted);
      if (layered) {
        for (const layer of this.optimisticLayers) {
          layer.writes.clear();
          this.recordingLayer = layer;
          layer.apply(layer.target === null);
        }
      }
    } finally {
      this.recordingLayer = undefined;
      this.rebase = undefined;
    }

    // Compare with what readers saw before, including optimistic values.
    const changedRecordIds = new Set<EntityId>();
    const changedRecordReferences = new Set<EntityId>();
    for (const id of new Set([...visibleRecords.keys(), ...this.records.keys()])) {
      const before = visibleRecords.get(id);
      const after = this.records.get(id);
      if (
        !areHydrationValuesEqual(before, after) ||
        !areMasksEqual(visibleCoverage.get(id), this.coverage.get(id))
      ) {
        changedRecordIds.add(id);
        // New records have no previous links. Their index already includes replayed writes.
        if (
          before
            ? this.recordReferencesChanged(id, before, after)
            : this.recordReferenceFields.has(id)
        ) {
          changedRecordReferences.add(id);
        }
      }
    }
    const changedListKeys = new Set<string>();
    for (const key of new Set([...visibleLists.keys(), ...this.lists.keys()])) {
      if (!areHydrationValuesEqual(visibleLists.get(key), this.lists.get(key))) {
        changedListKeys.add(key);
      }
    }

    // Optimistic layers can hide changes to the confirmed base. Readers see
    // nothing new, but persistence and request tracking still need them.
    const hiddenRecordChanges = new Map<EntityId, boolean>();
    const hiddenListChanges = new Map<string, List | undefined>();
    if (layered) {
      for (const id of new Set([
        ...previousRecords.keys(),
        ...this.records.keys(),
        ...this.optimisticBase.records.keys(),
      ])) {
        const snapshot = this.optimisticBase.records.get(id);
        const record = snapshot ? snapshot.record : this.records.get(id);
        const mask = snapshot ? snapshot.mask : this.coverage.get(id);
        if (
          areHydrationValuesEqual(previousRecords.get(id), record) &&
          areMasksEqual(previousCoverage.get(id), mask)
        ) {
          continue;
        }
        const referencesChanged = this.recordReferencesChanged(id, previousRecords.get(id), record);
        if (changedRecordIds.has(id)) {
          if (referencesChanged) {
            changedRecordReferences.add(id);
          }
        } else {
          hiddenRecordChanges.set(id, referencesChanged);
        }
      }
      for (const key of new Set([
        ...previousLists.keys(),
        ...this.lists.keys(),
        ...this.optimisticBase.lists.keys(),
      ])) {
        if (
          !changedListKeys.has(key) &&
          !areHydrationValuesEqual(previousLists.get(key), this.readConfirmedList(key))
        ) {
          hiddenListChanges.set(key, previousLists.get(key));
        }
      }
    }

    const notify = () => {
      for (const id of changedRecordIds) {
        this.publishChange({
          hydrated: true,
          key: id,
          kind: 'record',
          referencesChanged: changedRecordReferences.has(id),
        });
        this.notify(id, undefined, false);
      }
      for (const key of changedListKeys) {
        this.publishChange({ hydrated: true, key, kind: 'list' }, parseListKey(key));
        this.notifyListSubscribers(key, false);
      }
      for (const [key, referencesChanged] of hiddenRecordChanges) {
        this.publishChange({ hydrated: true, key, kind: 'record', referencesChanged });
      }
      for (const [key, previousList] of hiddenListChanges) {
        this.publishChange({ hydrated: true, key, kind: 'list', previousList }, parseListKey(key));
      }
    };

    if (!options.deferNotifications) {
      notify();
    }
    return notify;
  }

  private rebuildIndexes() {
    this.listKeysByOwnerField.clear();
    this.listKeysByReferencedEntity.clear();
    this.recordReferenceFields.clear();
    this.recordReferencesByTarget.clear();

    for (const [id, record] of this.records) {
      this.addRecordReferenceIndexes(id, record);
    }
    for (const [key, list] of this.lists) {
      this.addListIndexes(key, list);
    }
  }

  read(id: EntityId) {
    return this.records.get(id);
  }

  private readWithoutVersionedDeletions(id: EntityId) {
    const record = this.records.get(id);
    return optimisticDeletionRevision(record) === undefined ? record : undefined;
  }

  private enableVersionedDeletions() {
    if (!this.hasVersionedDeletions) {
      this.hasVersionedDeletions = true;
      this.read = this.readWithoutVersionedDeletions;
    }
  }

  /** @internal The last known revision of a deleted incarnation. */
  deletionRevision(id: EntityId, confirmed = false) {
    if (!this.hasVersionedDeletions) {
      return undefined;
    }
    const snapshot = confirmed && this.optimisticBase.records.get(id);
    return optimisticDeletionRevision(snapshot ? snapshot.record : this.records.get(id));
  }

  /** @internal Retain the previous deletion's revision after an ID is recreated. */
  incarnationFloor(id: EntityId) {
    return optimisticIncarnationFloor(this.records.get(id));
  }

  /** @internal Distinguish a deleted record from an ordinary cache miss for active readers. */
  isRecordDeleted(id: EntityId) {
    return this.deletedRecords.has(id) || this.deletionRevision(id) !== undefined;
  }

  private restoreRecordDeletion(id: EntityId, deleted: boolean) {
    if (deleted && this.subscriptions.has(id)) {
      this.deletedRecords.add(id);
    } else {
      this.deletedRecords.delete(id);
    }
  }

  merge(
    id: EntityId,
    partial: AnyRecord,
    paths: Iterable<string>,
    replacedPaths: Iterable<string> = [],
    refresh = false,
    readAt?: number,
  ): void {
    if (!this.rebase && this.optimisticLayers.size) {
      return this.update(() => this.merge(id, partial, paths, replacedPaths, refresh, readAt));
    }
    this.captureTransactionRecord(id);
    const stale = refresh && !this.recordingLayer ? this.stalePaths.get(id) : undefined;
    const refreshed = stale ? new Set([...paths, ...replacedPaths]) : undefined;
    const change = this.mergeInternal(id, partial, paths, replacedPaths, readAt);
    if (stale && refreshed) {
      const mask = fromPaths(refreshed);
      const remaining = stale.filter((path) => {
        // A child selection refreshes its link, list or field error as a unit.
        // Embedded objects can still have stale siblings.
        const value = path.includes('.') ? readRecordPath(partial, path) : partial[path];
        return !isCovered(mask, path, value !== undefined && !isPlainRecord(value));
      });
      if (remaining.length !== stale.length) {
        if (remaining.length) {
          this.stalePaths.set(id, remaining);
        } else {
          this.stalePaths.delete(id);
        }
        this.notify(
          id,
          new Set([...refreshed, ...(change?.paths ?? [])]),
          true,
          change?.referencesChanged,
          new Set([...refreshed, ...(change?.patchPaths ?? change?.paths ?? [])]),
        );
        return;
      }
    }
    if (change) {
      this.notify(id, change.paths, true, change.referencesChanged, change.patchPaths);
    }
  }

  private mergeInternal(
    id: EntityId,
    partial: AnyRecord,
    paths: Iterable<string>,
    replacedPaths: Iterable<string> = [],
    readAt?: number,
  ): {
    patchPaths?: ReadonlySet<string>;
    paths: ReadonlySet<string>;
    referencesChanged: boolean;
  } | null {
    this.captureRecord(id);
    this.deletedRecords.delete(id);
    const stored = this.records.get(id);
    const deletion = this.hasVersionedDeletions ? optimisticDeletionRevision(stored) : undefined;
    if (deletion !== undefined) {
      partial = rememberOptimisticDeletion(partial, deletion);
    }
    const selectedPaths = this.recordingLayer ? new Set(paths) : paths;
    const selection = isCoverageSelection(selectedPaths) ? selectedPaths : undefined;
    if (this.recordingLayer) {
      const write = this.recordingLayer.writes.get(id) ?? {
        partial: Object.create(null) as AnyRecord,
        paths: new Set<string>(),
      };
      Object.assign(write.partial, partial);
      for (const path of selectedPaths) {
        write.paths.add(path);
      }
      for (const path of replacedPaths) {
        (write.replacedPaths ??= new Set()).add(path);
      }
      this.recordingLayer.writes.set(id, write);
    }
    const previous = deletion === undefined ? stored : undefined;
    const changedPaths = new Set<string>();

    let mask = this.coverage.get(id);
    const selectedMask = readAt === undefined ? selection?.mask : selection?.at(readAt);
    if (!mask) {
      mask = !previous && selectedMask ? selectedMask : emptyMask();
      this.coverage.set(id, mask);
    }

    const coveragePaths = selection ? selection.paths : [...selectedPaths];
    const replacements = previous ? [...replacedPaths] : [];
    const previousMask = replacements.length ? cloneMask(mask) : undefined;
    const sharedPaths = mask.sharedPaths;
    const sameCoverage =
      mask === selectedMask ||
      (sharedPaths?.length === coveragePaths.length &&
        coveragePaths.every((path, index) => path === sharedPaths?.[index]));
    let shared = sharedPaths !== undefined;
    if (shared && replacements.length) {
      mask = cloneCoverage(mask);
      this.coverage.set(id, mask);
      shared = false;
    }
    for (const path of replacements) {
      removePath(mask, path, previous);
    }
    if (replacements.length || !sameCoverage) {
      for (const path of coveragePaths) {
        if (shared) {
          if (isCovered(mask, path)) {
            continue;
          }
          mask = cloneCoverage(mask);
          this.coverage.set(id, mask);
          shared = false;
        }
        if (addPath(mask, path) && previous) {
          changedPaths.add(path);
        }
      }
    }
    if (previousMask && !areMasksEqual(previousMask, mask)) {
      for (const path of replacements) {
        changedPaths.add(path);
      }
    } else if (previousMask) {
      changedPaths.clear();
    }

    if (previous) {
      let hasChanges = changedPaths.size > 0;
      const patchPaths = coveragePaths.some((path) => path.includes('.'))
        ? new Set(changedPaths)
        : undefined;
      for (const key of Object.keys(partial)) {
        const value = partial[key];
        if (previous[key] !== value) {
          hasChanges = true;
          changedPaths.add(key);
          if (patchPaths) {
            collectRecordPatchPaths(
              patchPaths,
              previous[key],
              value,
              key,
              coveragePaths,
              replacements,
            );
          }
        }
      }

      if (readAt !== undefined && (selection || hasChanges)) {
        if (selection && selectedMask && sameCoverage && !replacements.length) {
          this.coverage.set(id, selectedMask);
        } else {
          // A partial response cannot certify fields left over from an older read.
          if (shared) {
            mask = { ...mask };
            this.coverage.set(id, mask);
          }
          mask.readAt = Math.min(mask.readAt ?? 0, readAt);
          mask.latest = selectedMask;
        }
      }
      if (!hasChanges) {
        return null;
      }

      const nextRecord = { ...previous, ...partial };
      const referencesChanged = this.recordReferencesChanged(
        id,
        previous,
        nextRecord,
        changedPaths,
      );
      this.records.set(id, nextRecord);
      this.updateRecordReferenceIndexes(id, previous, nextRecord, changedPaths);
      return { patchPaths, paths: changedPaths, referencesChanged };
    } else {
      const nextRecord = { ...partial };
      this.records.set(id, nextRecord);
      this.updateRecordReferenceIndexes(id, undefined, nextRecord, Object.keys(nextRecord));
      return {
        paths: changedPaths,
        referencesChanged: this.recordReferenceFields.has(id),
      };
    }
  }

  deleteRecord(id: EntityId, revision?: number) {
    return this.update(() => {
      this.captureRecord(id);
      const record = this.records.get(id);
      if (record) {
        this.removeRecordReferenceIndexes(id, record);
      }
      if (revision === undefined) {
        this.records.delete(id);
      } else {
        this.enableVersionedDeletions();
        this.records.set(id, optimisticTombstone(revision));
      }
      this.coverage.delete(id);
      this.restoreRecordDeletion(id, true);
      if (!this.recordingLayer) {
        for (const layer of this.optimisticLayers) {
          if (layer.target === id) {
            layer.target = null;
          }
        }
        this.stalePaths.delete(id);
        this.publishChange({ key: id, kind: 'record', referencesChanged: true });
        if (record && !this.rebase && !this.previewing && this.subscriptions.has(id)) {
          // Let synchronous reference removal or replacement finish before readers refetch.
          queueMicrotask(() => this.notify(id, undefined, false));
        }
      }
    });
  }

  invalidateRecord(id: EntityId, includePath?: (path: string) => boolean) {
    this.captureTransactionRecord(id);
    const mask = this.coverage.get(id);
    const record = this.records.get(id);
    const covered = mask && record && expandStalePaths(record, toPaths(mask));
    const paths = includePath ? covered?.filter(includePath) : covered;
    if (paths?.length) {
      this.stalePaths.set(id, paths);
    }
    // Persistence can have coverage even when the record isn't in memory.
    this.publishChange({ invalidated: true, key: id, kind: 'record', referencesChanged: false });
  }

  /** @internal Only restore staleness for fields supplied by the incoming cache. */
  restoreRecordStaleness(id: EntityId, paths?: ReadonlyArray<string>, replace = false) {
    this.captureTransactionRecord(id);
    const incoming = paths?.filter((path) => replace || !this.hasCoverage(id, path));
    if (incoming?.length) {
      this.stalePaths.set(id, [...new Set([...(this.stalePaths.get(id) ?? []), ...incoming])]);
    }
  }

  hasStaleRecord(id: EntityId) {
    return this.stalePaths.has(id);
  }

  hasStalePath(id: EntityId, path: string) {
    return this.stalePaths
      .get(id)
      ?.some(
        (stale) => stale === path || stale.startsWith(`${path}.`) || path.startsWith(`${stale}.`),
      );
  }

  missingForSelection(id: EntityId, paths: Iterable<string>): Set<string> {
    const requested = new Set(paths);
    if (!this.records.has(id)) {
      return requested;
    }
    const mask = this.coverage.get(id);
    if (!mask) {
      return requested;
    }
    return diffPaths(requested, mask);
  }

  /** @internal */
  confirmedMask(id: EntityId) {
    const snapshot = this.optimisticBase.records.get(id);
    return snapshot ? snapshot.mask : this.coverage.get(id);
  }

  /** @internal Walk a selection alongside the record's coverage. */
  coverageMask(id: EntityId): RecordCoverage | undefined {
    return this.coverage.get(id);
  }

  hasCoverage(id: EntityId, path: string): boolean {
    const mask = this.coverage.get(id);
    return this.records.has(id) && !!mask && isCovered(mask, path);
  }

  hasFieldSubscribers(id: EntityId, field: string) {
    for (const { mask } of this.subscriptions.get(id) ?? []) {
      if (!mask || ('children' in mask ? mask.all || mask.children.has(field) : mask.has(field))) {
        return true;
      }
    }
    return false;
  }

  /** @internal Follow a snapshot's selected fields as its dependencies change. */
  observeFields(notify: () => void, batch: boolean) {
    const subscriptions = new Map<
      EntityId,
      { fields: ReadonlySet<string>; seen: number; stop: () => void }
    >();
    let revision = 0;
    let scheduled = false;
    let disposed = false;
    const changed = () => {
      if (!batch) {
        if (!disposed) {
          notify();
        }
      } else if (!scheduled) {
        // A single response can update many selected records in the same turn.
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (!disposed) {
            notify();
          }
        });
      }
    };
    return {
      changed,
      dispose() {
        disposed = true;
        for (const subscription of subscriptions.values()) {
          subscription.stop();
        }
        subscriptions.clear();
      },
      update: (coverage: Iterable<readonly [EntityId, ReadonlySet<string>]>) => {
        revision++;
        for (const [id, fields] of coverage) {
          const previous = subscriptions.get(id);
          if (
            previous &&
            (fields === previous.fields ||
              (fields.size === previous.fields.size && fields.isSubsetOf(previous.fields)))
          ) {
            previous.seen = revision;
          } else {
            previous?.stop();
            subscriptions.set(id, {
              fields,
              seen: revision,
              stop: this.subscribe(id, fields, changed, viewSelection),
            });
          }
        }
        for (const [id, subscription] of subscriptions) {
          if (subscription.seen !== revision) {
            subscription.stop();
            subscriptions.delete(id);
          }
        }
      },
    };
  }

  /** @internal */
  subscribe(
    id: EntityId,
    selection: ReadonlySet<string>,
    fn: () => void,
    source: typeof viewSelection,
  ): () => void;

  subscribe(id: EntityId, selection: ReadonlySet<string> | null, fn: () => void): () => void;

  subscribe(id: EntityId, fn: () => void): () => void;

  subscribe(
    id: EntityId,
    selectionOrFn: ReadonlySet<string> | (() => void) | null,
    callback?: () => void,
    source?: typeof viewSelection,
  ): () => void {
    let mask: Subscription['mask'] = null;
    let fn = emptyFunction;

    if (typeof selectionOrFn === 'function') {
      fn = selectionOrFn;
    } else if (callback) {
      if (selectionOrFn) {
        mask = source === viewSelection ? viewMask(selectionOrFn) : fromPaths(selectionOrFn);
      }
      fn = callback;
    }

    let subscribers = this.subscriptions.get(id);
    if (!subscribers) {
      subscribers = new Set();
      this.subscriptions.set(id, subscribers);
    }

    const subscription: Subscription = { fn, mask };
    subscribers.add(subscription);
    this.collectionRevision++;

    return () => {
      const set = this.subscriptions.get(id);
      if (!set) {
        return;
      }

      set.delete(subscription);
      this.collectionRevision++;
      if (set.size === 0) {
        this.subscriptions.delete(id);
        this.deletedRecords.delete(id);
      }
    };
  }

  private notify(
    id: EntityId,
    paths?: Iterable<string>,
    confirmed = true,
    referencesChanged = false,
    patchPaths?: ReadonlySet<string>,
  ) {
    if (confirmed && !this.recordingLayer) {
      this.publishChange({ key: id, kind: 'record', patchPaths, paths, referencesChanged });
    }
    if (this.rebase) {
      return;
    }
    const set = this.subscriptions.get(id);
    if (!set) {
      return;
    }

    const changedPaths = paths ? [...paths] : [];
    // Only build an index of changes when multiple subscribers can share it.
    const changes = set.size > 1 && changedPaths.length ? fromPaths(changedPaths) : null;
    for (const { fn, mask } of set) {
      if (mask && changedPaths.length) {
        if (changes) {
          if ('children' in mask ? !intersects(changes, mask) : !matchesFields(mask, changes)) {
            continue;
          }
        } else if (!matchesChanges(mask, changedPaths)) {
          continue;
        }
      }
      const subscribers = this.transactionSubscribers ?? this.batchSubscribers;
      if (subscribers) {
        subscribers.add(fn);
        continue;
      }
      try {
        fn();
      } catch {
        /* empty */
      }
    }
  }

  private notifyListSubscribers(
    key: string,
    confirmed = true,
    previousList?: List,
    owner = parseListKey(key),
  ) {
    if (confirmed && !this.recordingLayer) {
      this.publishChange({ key, kind: 'list', previousList }, owner);
    }
    if (this.rebase) {
      return;
    }
    const set = this.listSubscriptions.get(key);
    if (!set) {
      return;
    }

    for (const fn of set) {
      const subscribers = this.transactionSubscribers ?? this.batchSubscribers;
      if (subscribers) {
        subscribers.add(fn);
        continue;
      }
      try {
        fn();
      } catch {
        /* empty */
      }
    }
  }

  getList(key: string): ReadonlyArray<EntityId> | undefined {
    return this.lists.get(key)?.ids;
  }

  getListState(key: string): List | undefined {
    return this.lists.get(key);
  }

  hasListSubscribers(key: string) {
    return this.listSubscriptions.has(key);
  }

  /** Includes covered fields that were omitted from a response. */
  *recordFields(id: EntityId, record: AnyRecord): Iterable<string> {
    yield* Object.keys(record);
    for (const field of this.coverage.get(id)?.children.keys() ?? []) {
      if (!Object.hasOwn(record, field)) {
        yield field;
      }
    }
  }

  /** @internal Compare normalized inputs once as a hydrated view goes live. */
  matchesViewInputs(other: Store, id: EntityId, paths: ReadonlySet<string>) {
    const record = this.read(id);
    const previous = other.read(id);
    if (!record || !previous) {
      return record === previous;
    }
    for (const path of paths) {
      if (record !== previous && !Object.is(record[path], previous[path])) {
        return false;
      }
      // A connection can change its cursors without changing the owner's refs.
      if (Array.isArray(record[path])) {
        const field = path.split('(', 1)[0];
        const key = getOwnerFieldKey(id, field);
        for (const store of [this, other]) {
          for (const listKey of indexValues(store.listKeysByOwnerField.get(key))) {
            const owner = parseListKey(listKey)!;
            if (
              argumentFieldKey(field, owner.hash) === path &&
              this.lists.get(listKey) !== other.lists.get(listKey)
            ) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  getListsForField(ownerId: EntityId, field: string): Array<readonly [string, List]> {
    const entries: Array<readonly [string, List]> = [];
    const keys = this.listKeysByOwnerField.get(getOwnerFieldKey(ownerId, field));
    if (keys === undefined) {
      return entries;
    }

    for (const key of indexValues(keys)) {
      const list = this.lists.get(key);
      if (list) {
        entries.push([key, list]);
      }
    }
    return entries;
  }

  /** @internal A wider window can expose new dependencies without changing the owner's refs. */
  setListWindow(connection: ConnectionMetadata, state: List, key: string, window: ListWindow) {
    this.setList(connection.key, { ...state, windows: { ...state.windows, [key]: window } });
    if (connection.boundary) {
      this.notify(connection.owner, [argumentFieldKey(connection.field, connection.hash)], false);
    }
  }

  setList(key: string, state: List, owner = parseListKey(key)): void {
    if (!this.rebase && this.optimisticLayers.size) {
      return this.update(() => this.setList(key, state, owner));
    }
    this.writeList(key, state, owner);
  }

  private writeList(
    key: string,
    state: List | undefined,
    owner = parseListKey(key),
    confirmed = true,
    notify = true,
  ) {
    this.captureList(key);
    const previous = this.lists.get(key);
    // An appended page keeps the existing reverse indexes, including the owner.
    if (
      previous &&
      state &&
      (previous.ids === state.ids ||
        (previous.ids.length <= state.ids.length &&
          previous.ids.every((id, i) => state.ids[i] === id))) &&
      areListIdsEqual(previous.liveAfterIds, state.liveAfterIds) &&
      areListIdsEqual(previous.liveBeforeIds, state.liveBeforeIds) &&
      areListIdsEqual(previous.pendingAfterIds, state.pendingAfterIds) &&
      areListIdsEqual(previous.pendingBeforeIds, state.pendingBeforeIds)
    ) {
      for (let i = previous.ids.length; i < state.ids.length; i++) {
        addIndexValue(this.listKeysByReferencedEntity, state.ids[i], key);
      }
    } else {
      if (previous) {
        this.removeListIndexes(key, previous, owner);
      }
      if (state) {
        this.addListIndexes(key, state, owner);
      }
    }
    if (state) {
      if (previous) {
        this.readTimes?.inherit(previous, state);
      }
      this.lists.set(key, state);
    } else {
      this.lists.delete(key);
    }
    if (notify) {
      this.notifyListSubscribers(key, confirmed, previous, owner);
    }
  }

  replaceListEntityId(previousId: EntityId, nextId: EntityId) {
    return this.update(() => {
      const keys = copyIndexValues(this.listKeysByReferencedEntity.get(previousId));
      for (const key of keys) {
        const list = this.lists.get(key);
        if (!list) {
          continue;
        }

        let changed = false;

        let ids = list.ids;
        let cursors = list.cursors;
        if (list.ids.includes(previousId)) {
          const nextIds: Array<EntityId> = [];
          const nextCursors = list.cursors ? ([] as Array<string | undefined>) : undefined;
          const seenIds = new Set<EntityId>();
          list.ids.forEach((id, index) => {
            const resolved = id === previousId ? nextId : id;
            if (seenIds.has(resolved)) {
              return;
            }
            seenIds.add(resolved);
            nextIds.push(resolved);
            if (nextCursors) {
              nextCursors.push(list.cursors?.[index]);
            }
          });
          changed = true;
          ids = nextIds;
          cursors = nextCursors;
        }

        const dedupe = (values: ReadonlyArray<EntityId> | undefined) => {
          if (!values || !values.includes(previousId)) {
            return undefined;
          }

          const seen = new Set<EntityId>();
          const next: Array<EntityId> = [];
          for (const value of values) {
            const resolved = value === previousId ? nextId : value;
            if (seen.has(resolved)) {
              continue;
            }
            seen.add(resolved);
            next.push(resolved);
          }

          changed = true;
          return next;
        };

        const acknowledgedInsertions =
          dedupe(list.acknowledgedInsertions) ?? list.acknowledgedInsertions;
        const insertedBeforeIds = dedupe(list.insertedBeforeIds) ?? list.insertedBeforeIds;
        const insertedAfterIds = dedupe(list.insertedAfterIds) ?? list.insertedAfterIds;
        const pendingBeforeIds = dedupe(list.pendingBeforeIds) ?? list.pendingBeforeIds;
        const pendingAfterIds = dedupe(list.pendingAfterIds) ?? list.pendingAfterIds;
        const liveBeforeIds = dedupe(list.liveBeforeIds) ?? list.liveBeforeIds;
        const liveAfterIds = dedupe(list.liveAfterIds) ?? list.liveAfterIds;

        if (!changed) {
          continue;
        }

        const canonicalIds = new Set(ids);
        this.setList(key, {
          acknowledgedInsertions,
          afterCursor: list.afterCursor,
          backwardPageLimit: list.backwardPageLimit,
          beforeCursor: list.beforeCursor,
          cursors,
          forwardPageLimit: list.forwardPageLimit,
          ids,
          initialPageSize: list.initialPageSize,
          ...(list.repeats && {
            repeats: list.repeats.map(({ after, cursor, id }) => ({
              after: after === previousId ? nextId : after,
              cursor,
              id: id === previousId ? nextId : id,
            })),
          }),
          insertedAfterIds,
          insertedBeforeIds,
          liveAfterIds: liveAfterIds?.filter((id) => !canonicalIds.has(id)),
          liveBeforeIds: liveBeforeIds?.filter((id) => !canonicalIds.has(id)),
          pagination: list.pagination,
          pendingAfterIds: pendingAfterIds?.filter((id) => !canonicalIds.has(id)),
          pendingBeforeIds: pendingBeforeIds?.filter((id) => !canonicalIds.has(id)),
          stale: list.stale,
          unloaded: list.unloaded,
          windows: list.windows,
        });
      }
    });
  }

  restoreList(key: string, list?: List) {
    return this.update(() => this.writeList(key, list));
  }

  /** Eviction is a cache miss, so it must not be persisted as a server write. */
  collectRecordFields(id: EntityId, fields: ReadonlySet<string>) {
    this.collectionRevision++;
    const previous = this.records.get(id)!;
    const record = { ...previous };
    const mask = this.coverage.get(id);
    const coverage = mask && cloneCoverage(mask);
    for (const field of fields) {
      delete record[field];
      if (coverage) {
        removePath(coverage, field);
      }
    }
    if (coverage) {
      this.coverage.set(id, coverage);
    }
    const stale = this.stalePaths.get(id);
    if (stale) {
      const remaining = stale.filter((path) => !fields.has(path.split('.', 1)[0]));
      if (remaining.length) {
        this.stalePaths.set(id, remaining);
      } else {
        this.stalePaths.delete(id);
      }
    }
    this.records.set(id, record);
    this.updateRecordReferenceIndexes(id, previous, record, fields);
  }

  collectGarbage(
    markedRecords: ReadonlySet<EntityId>,
    markedLists: ReadonlySet<string>,
    options: { onRecordDeleted?: (id: EntityId, record: AnyRecord | undefined) => void } = {},
  ) {
    this.sweeps++;
    this.collectionRevision++;
    const revision = this.collectionRevision;
    const records = new Set<EntityId>();
    const lists = new Set<string>();

    for (const id of this.records.keys()) {
      if (markedRecords.has(id)) {
        continue;
      }

      records.add(id);
    }

    for (const key of this.lists.keys()) {
      if (markedLists.has(key)) {
        continue;
      }

      lists.add(key);
    }

    for (const id of records) {
      const record = this.records.get(id);
      if (record) {
        this.removeRecordReferenceIndexes(id, record);
      }
      this.records.delete(id);
      this.coverage.delete(id);
      this.stalePaths.delete(id);
      options.onRecordDeleted?.(id, record);
    }

    for (const key of lists) {
      this.update(() => this.writeList(key, undefined, undefined, false));
    }

    // Each removed list captures once. Any additional mutation came from a
    // callback during collection and may have added records after the mark pass.
    return { interrupted: this.collectionRevision !== revision + lists.size, lists, records };
  }

  subscribeList(key: string, fn: () => void): () => void {
    let set = this.listSubscriptions.get(key);
    if (!set) {
      set = new Set();
      this.listSubscriptions.set(key, set);
    }

    set.add(fn);
    this.collectionRevision++;

    return () => {
      const subscribers = this.listSubscriptions.get(key);
      if (!subscribers) {
        return;
      }

      subscribers.delete(fn);
      this.collectionRevision++;
      if (subscribers.size === 0) {
        this.listSubscriptions.delete(key);
      }
    };
  }

  removeReferencesTo(targetId: EntityId, viewDataCache: ViewDataCache) {
    return this.removeReferencesToMany(new Set([targetId]), viewDataCache);
  }

  /** Drop references restored from disk to entities already known to be deleted. */
  removeRestoredReferencesToDeletions(
    state: Pick<StoreHydrationState, 'lists' | 'records'>,
    viewDataCache: ViewDataCache,
  ) {
    if (!this.hasVersionedDeletions) {
      return;
    }
    const deleted = new Set<EntityId>();
    const mark = (id: EntityId) => {
      if (this.deletionRevision(id) !== undefined) {
        deleted.add(id);
      }
    };
    for (const [id] of state.records) {
      for (const ids of this.recordReferenceFields.get(id)?.values() ?? []) {
        for (const target of indexValues(ids)) {
          mark(target);
        }
      }
    }
    for (const [key] of state.lists) {
      const list = this.lists.get(key);
      if (list) {
        for (const target of this.getListReferencedEntityIds(list)) {
          mark(target);
        }
      }
    }
    this.removeReferencesToMany(deleted, viewDataCache);
  }

  /** Remove a batch of targets with one rewrite per affected list and owner. */
  removeReferencesToMany(targetIds: ReadonlySet<EntityId>, viewDataCache?: ViewDataCache) {
    if (targetIds.size === 0) {
      return;
    }
    return this.update(() => {
      const listKeys = new Set<string>();
      const recordEntries = new Map<EntityId, Set<string>>();
      for (const targetId of targetIds) {
        for (const key of indexValues(this.listKeysByReferencedEntity.get(targetId))) {
          listKeys.add(key);
        }
        for (const [id, fields] of this.recordReferencesByTarget.get(targetId) ?? []) {
          let selected = recordEntries.get(id);
          if (!selected) {
            selected = new Set();
            recordEntries.set(id, selected);
          }
          for (const field of indexValues(fields)) {
            selected.add(field);
          }
        }
      }
      for (const key of listKeys) {
        const list = this.lists.get(key);
        if (!list) {
          continue;
        }

        const next = withoutListMembers(list, targetIds);
        if (viewDataCache) {
          this.setList(key, next);
        } else {
          this.writeList(key, next, undefined, false, false);
        }
      }

      const ids = new Map<EntityId, Set<string>>();

      for (const [id, fields] of recordEntries) {
        const record = this.records.get(id);
        if (!record) {
          continue;
        }

        let updated = false;
        const next: AnyRecord = Object.create(null);
        const paths = new Set<string>();

        for (const key of fields) {
          const value = withoutReferences(
            this.mapNested(
              id,
              key,
              record[key],
              (_, child) => withoutReferences(child, targetIds),
              (members) => withoutReferences(members, targetIds) as Array<unknown>,
            ),
            targetIds,
          );
          if (!Object.is(value, record[key])) {
            updated = true;
            paths.add(key);
            next[key] = value;
          }
        }

        if (!updated) {
          continue;
        }

        viewDataCache?.invalidate(id);
        this.mergeInternal(id, next, paths);
        ids.set(id, paths);
      }

      if (viewDataCache) {
        for (const [id, paths] of ids) {
          this.notify(id, paths, true, true);
        }
      }
    });
  }

  private restore(id: EntityId, snapshot: Snapshot) {
    this.captureTransactionRecord(id);
    return this.update(() => {
      this.captureRecord(id);
      this.restoreRecordDeletion(id, snapshot.deleted);
      const previous = this.records.get(id);
      if (previous) {
        this.removeRecordReferenceIndexes(id, previous);
      }

      if (snapshot.record === undefined) {
        this.records.delete(id);
      } else {
        this.records.set(id, snapshot.record);
        this.addRecordReferenceIndexes(id, snapshot.record);
      }

      if (snapshot.mask === undefined) {
        this.coverage.delete(id);
      } else {
        this.coverage.set(id, snapshot.mask);
      }

      // This only exposes the existing confirmed base before optimistic layers
      // are replayed. The authoritative write, if any, reports reference changes.
      this.notify(id, undefined, false);
    });
  }

  private addListIndexes(key: string, list: List, parsed = parseListKey(key)) {
    if (parsed) {
      addIndexValue(this.listKeysByOwnerField, getOwnerFieldKey(parsed.ownerId, parsed.field), key);
    }
    for (const id of this.getListReferencedEntityIds(list)) {
      addIndexValue(this.listKeysByReferencedEntity, id, key);
    }
  }

  private removeListIndexes(key: string, list: List, parsed = parseListKey(key)) {
    if (parsed) {
      removeIndexValue(
        this.listKeysByOwnerField,
        getOwnerFieldKey(parsed.ownerId, parsed.field),
        key,
      );
    }
    for (const id of this.getListReferencedEntityIds(list)) {
      removeIndexValue(this.listKeysByReferencedEntity, id, key);
    }
  }

  /** @internal */
  getListReferencedEntityIds(list: List): Iterable<EntityId> {
    if (
      !list.liveAfterIds?.length &&
      !list.liveBeforeIds?.length &&
      !list.pendingAfterIds?.length &&
      !list.pendingBeforeIds?.length
    ) {
      return list.ids;
    }
    const ids = new Set<EntityId>();
    for (const id of list.ids) {
      ids.add(id);
    }
    for (const id of list.liveAfterIds ?? []) {
      ids.add(id);
    }
    for (const id of list.liveBeforeIds ?? []) {
      ids.add(id);
    }
    for (const id of list.pendingAfterIds ?? []) {
      ids.add(id);
    }
    for (const id of list.pendingBeforeIds ?? []) {
      ids.add(id);
    }
    return ids;
  }

  private mapNested(
    id: EntityId,
    field: string,
    value: unknown,
    visit: (type: string, value: unknown) => unknown,
    members?: (value: Array<unknown>) => Array<unknown>,
  ) {
    const schema = this.embedded?.();
    if (!schema) {
      return value;
    }
    const relation = embeddedRelation(schema, parseEntityId(id).type, field.split('(', 1)[0]);
    return relation && 'embedded' in relation
      ? mapEmbeddedEntities(schema, relation.embedded, value, visit, undefined, members)
      : value;
  }

  private getRecordFieldReferences(
    id: EntityId,
    field: string,
    value: unknown,
  ): IndexedValues | undefined {
    if (!value || typeof value !== 'object') {
      return;
    }
    let ids = collectReferences(undefined, value);
    const schema = this.embedded?.();
    if (schema && (ids === undefined || (schema.members && Array.isArray(value)))) {
      this.mapNested(id, field, value, (_, child) => {
        ids = collectReferences(ids, child);
        return child;
      });
    }
    return ids;
  }

  private recordReferencesChanged(
    id: EntityId,
    previous: AnyRecord | undefined,
    next: AnyRecord | undefined,
    fields: Iterable<string> = new Set([
      ...Object.keys(previous ?? {}),
      ...Object.keys(next ?? {}),
    ]),
  ) {
    for (const field of fields) {
      if (previous?.[field] === next?.[field]) {
        continue;
      }
      const before = this.getRecordFieldReferences(id, field, previous?.[field]);
      const after = this.getRecordFieldReferences(id, field, next?.[field]);
      if (before === after) {
        continue;
      }
      if (
        (typeof before === 'string' ? 1 : before?.size) !==
        (typeof after === 'string' ? 1 : after?.size)
      ) {
        return true;
      }
      if (before !== undefined) {
        for (const id of indexValues(before)) {
          if (typeof after === 'string' ? id !== after : !after?.has(id)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private addRecordFieldReferenceIndex(id: EntityId, field: string, value: unknown) {
    const targets = this.getRecordFieldReferences(id, field, value);
    if (targets === undefined) {
      return;
    }
    let fields = this.recordReferenceFields.get(id);
    if (!fields) {
      fields = new Map();
      this.recordReferenceFields.set(id, fields);
    }
    fields.set(field, targets);
    for (const targetId of indexValues(targets)) {
      let records = this.recordReferencesByTarget.get(targetId);
      if (!records) {
        records = new Map();
        this.recordReferencesByTarget.set(targetId, records);
      }
      addIndexValue(records, id, field);
    }
  }

  private removeRecordFieldReferenceIndex(id: EntityId, field: string) {
    const fields = this.recordReferenceFields.get(id);
    const targets = fields?.get(field);
    if (!fields || targets === undefined) {
      return;
    }
    for (const targetId of indexValues(targets)) {
      const records = this.recordReferencesByTarget.get(targetId);
      if (records) {
        removeIndexValue(records, id, field);
        if (records.size === 0) {
          this.recordReferencesByTarget.delete(targetId);
        }
      }
    }
    fields.delete(field);
    if (fields.size === 0) {
      this.recordReferenceFields.delete(id);
    }
  }

  private addRecordReferenceIndexes(id: EntityId, record: AnyRecord) {
    for (const field of Object.keys(record)) {
      const value = record[field];
      if (value && typeof value === 'object') {
        this.addRecordFieldReferenceIndex(id, field, value);
      }
    }
  }

  private removeRecordReferenceIndexes(id: EntityId, record: AnyRecord) {
    for (const field of Object.keys(record)) {
      this.removeRecordFieldReferenceIndex(id, field);
    }
  }

  private updateRecordReferenceIndexes(
    id: EntityId,
    previous: AnyRecord | undefined,
    next: AnyRecord,
    fields: Iterable<string>,
  ) {
    for (const field of fields) {
      if (previous) {
        this.removeRecordFieldReferenceIndex(id, field);
      }
      this.addRecordFieldReferenceIndex(id, field, next[field]);
    }
  }
}
