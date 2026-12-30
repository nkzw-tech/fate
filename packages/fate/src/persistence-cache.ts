import { fieldAppliesTo, schemaField } from './alias.ts';
import { filterConnectionArgs } from './args.ts';
import type { FateClient } from './client.ts';
import { argumentFieldKey, getFieldKey, getStoragePath } from './field-key.ts';
import {
  decodeClientHydrationState,
  decodeHydrationValue,
  encodeHydrationValue,
  HydrationEncodingError,
  type ClientHydrationState,
  type FateDehydratedState,
} from './hydration.ts';
import { keyPart, keyParts } from './key.ts';
import { getListEntries } from './list.ts';
import { fromPaths, isCovered, type FieldMask } from './mask.ts';
import { collectImplicitSelectedPaths, type MutationCommand } from './mutation.ts';
import { createNodeRef, getNodeRefId, isNodeRef } from './node-ref.ts';
import {
  hasNewerOptimisticDescendant,
  isOptimisticFieldKey,
  optimisticDeletionRevision,
  optimisticFieldPath,
  optimisticSnapshotKey,
  preserveNewerOptimisticFields,
  readOptimisticField,
  reconcileOptimisticDeletion,
} from './optimistic-snapshot.ts';
import type { PersistenceAccount } from './persistence-account.ts';
import { decodeRequests, encodeRequests } from './persistence-codec.ts';
import {
  persistenceEntrySize,
  persistencePageSize,
  withPersistenceSize,
  readPersistenceBatch,
  yieldPersistenceTask,
} from './persistence-utils.ts';
import type { PersistenceOptions, PersistenceStorage } from './persistence.ts';
import { isRecord, setRecordValue } from './record.ts';
import { parseEntityId } from './ref.ts';
import { toEntityId } from './ref.ts';
import { getRefetchFields } from './refetch.ts';
import type { RequestDescriptor } from './request-descriptor.ts';
import type { SelectionPlan } from './selection.ts';
import {
  areHydrationValuesEqual,
  expandStalePaths,
  getListKey,
  type List,
  parseListKey,
  type StoreChange,
} from './store.ts';
import type { AnyRecord, ServerTypeName } from './types.ts';

type Encoded = ReturnType<typeof encodeHydrationValue>;
type Claim = { copied?: true; expiresAt: number; fetchedAt: number; paths: Array<string> };
type Node = { claims: Record<string, Claim>; value: Encoded };
type Root = {
  fetchedAt: number;
  maxAge: number;
  nodes: Array<string>;
  request: Encoded;
  usedAt: number;
};
type StoredValue<T> = { bytes: number; value: T };
type PutEntry = readonly [key: string, value: unknown, previousBytes?: number];
type RecordValue = {
  /** An invalidation still to be applied to fields held only on disk. */
  invalidate?: true;
  paths: Array<string>;
  record: AnyRecord;
  stale?: ReadonlyArray<string>;
};
type CacheUpdate = {
  fields?: Array<string>;
  previousList?: List;
  referencesChanged?: boolean;
  value: unknown;
};
type NodeChanges = {
  listBases: Map<string, List | undefined>;
  recordFields: Map<string, Set<string> | undefined>;
  referenceChanges: Set<string>;
  values: Map<string, unknown>;
};
const recordBatchSize = 32;
type CollectionSource = 'probe' | 'disk' | 'memory' | 'network';
const createNodeChanges = (): NodeChanges => ({
  listBases: new Map(),
  recordFields: new Map(),
  referenceChanges: new Set(),
  values: new Map(),
});
const decodeStoredValue = <T>(value: unknown): StoredValue<T> | undefined => {
  if (value === undefined) {
    return;
  }
  if (
    !isRecord(value) ||
    !Number.isSafeInteger(value.bytes) ||
    (value.bytes as number) <= 0 ||
    !Object.hasOwn(value, 'value')
  ) {
    throw new Error('fate: Unsupported or corrupt persisted cache data.');
  }
  return value as StoredValue<T>;
};
const mergeCacheUpdate = (
  key: string,
  before: CacheUpdate | undefined,
  after: CacheUpdate,
): CacheUpdate => ({
  fields:
    after.fields && (!before || before.fields)
      ? [...new Set([...(before?.fields ?? []), ...after.fields])]
      : undefined,
  previousList: before ? before.previousList : after.previousList,
  referencesChanged: before?.referencesChanged || after.referencesChanged,
  value:
    key.startsWith('r:') && before?.value && after.value
      ? mergeRecordUpdates(
          before.value as RecordValue,
          after.value as RecordValue,
          after.fields ? new Set(after.fields) : undefined,
        )
      : after.value,
});
const withStoredSize = (key: string, value: unknown): StoredValue<unknown> =>
  withPersistenceSize(key, { bytes: 0, value });
const stampWidth = 16;
const stamp = (time: number) => String(time).padStart(stampWidth, '0');
const recordKey = (id: string) => `r:${id}`;
const listKey = (id: string) => `l:${id}`;
const queryKey = (id: string) => `q:${id}`;
const valueKey = (id: string) => `v:${id}`;
const pathsOverlap = (path: string, selected: string) =>
  path === selected || path.startsWith(`${selected}.`) || selected.startsWith(`${path}.`);
// Normalized references have their own claims. Embedded values share their
// parent's storage entry, so apply its selection down to the individual leaves.
const projectEmbedded: (value: unknown, fields: FieldMask) => unknown = (value, fields) => {
  if (fields.all || !value || typeof value !== 'object' || isNodeRef(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.every(isNodeRef) ? value : value.map((item) => projectEmbedded(item, fields));
  }
  const result: AnyRecord = {};
  for (const [field, children] of fields.children) {
    if (Object.hasOwn(value, field)) {
      setRecordValue(result, field, projectEmbedded((value as AnyRecord)[field], children));
    }
  }
  return result;
};

const projectRecord = (value: RecordValue, paths: Array<string>): RecordValue => {
  if (optimisticDeletionRevision(value.record) !== undefined) {
    return value;
  }
  const fields = fromPaths(paths);
  const record: AnyRecord = {};
  for (const [field, entry] of Object.entries(value.record)) {
    const children = fields.children.get(field);
    if (children) {
      setRecordValue(record, field, projectEmbedded(entry, children));
    } else if (
      field === 'id' ||
      field === '__typename' ||
      field === optimisticSnapshotKey ||
      (isOptimisticFieldKey(field) && isCovered(fields, optimisticFieldPath(field), true))
    ) {
      setRecordValue(record, field, entry);
    }
  }
  // A broad coverage marker (e.g. "profile") must not claim omitted siblings.
  const intersect = (current: ReadonlyArray<string>) => {
    const result = new Set<string>();
    for (const path of current) {
      if (isCovered(fields, path)) {
        result.add(path);
      } else if (isCovered(fields, path, true)) {
        for (const selected of paths) {
          if (isWithinPath(selected, path)) {
            result.add(selected);
          }
        }
      }
    }
    return [...result];
  };
  const stale = value.stale && intersect(value.stale);
  return {
    ...(stale?.length && { stale }),
    paths: intersect(value.paths),
    record,
  };
};

const isWithinPath = (path: string, field: string) =>
  path === field || path.startsWith(`${field}.`);

// A changed revision carries its value even when it was unchanged in this tab.
const patchPaths = (fields: Iterable<string>) => {
  const paths = new Set(fields);
  for (const field of paths) {
    if (isOptimisticFieldKey(field)) {
      paths.add(optimisticFieldPath(field));
    }
  }
  return [...paths];
};

const patchRecord = (
  before: AnyRecord,
  after: AnyRecord,
  fields: Set<string>,
  replaced?: Array<string>,
  prefix = '',
): AnyRecord => {
  if (!prefix) {
    // Compare the two snapshots before merging: inherited metadata can otherwise
    // hide an older parent replacing a child, or an older child replacing a parent.
    fields = new Set(
      patchPaths(fields).filter((path) => {
        const field = isOptimisticFieldKey(path) ? optimisticFieldPath(path) : path;
        const incoming = readOptimisticField(after, field);
        return (
          !incoming ||
          ((readOptimisticField(before, field)?.revision ?? -1) <= incoming.revision &&
            !hasNewerOptimisticDescendant(before, field, incoming.revision))
        );
      }),
    );
  }
  const record = { ...before };
  const nested = new Map<string, Set<string>>();
  for (const path of fields) {
    if (Object.hasOwn(after, path)) {
      setRecordValue(record, path, after[path]);
      continue;
    }
    const dot = path.indexOf('.');
    if (dot !== -1) {
      const field = path.slice(0, dot);
      let paths = nested.get(field);
      if (!paths) {
        paths = new Set();
        nested.set(field, paths);
      }
      paths.add(path.slice(dot + 1));
    }
  }
  for (const [field, paths] of nested) {
    if (!Object.hasOwn(after, field)) {
      continue;
    }
    const oldValue = Object.hasOwn(before, field) ? before[field] : undefined;
    const value = after[field];
    const path = prefix + field;
    if (
      !fields.has(field) &&
      isRecord(oldValue) &&
      isRecord(value) &&
      !isNodeRef(oldValue) &&
      !isNodeRef(value)
    ) {
      setRecordValue(record, field, patchRecord(oldValue, value, paths, replaced, path + '.'));
    } else {
      setRecordValue(record, field, value);
      // Replacing an embedded branch loses its unselected descendants. Linked
      // records retain their own coverage, which collect() checks separately.
      if (
        replaced &&
        !isNodeRef(value) &&
        !(Array.isArray(value) && value.length && value.every(isNodeRef)) &&
        !areHydrationValuesEqual(oldValue, value)
      ) {
        replaced.push(path);
      }
    }
  }
  return record;
};

const patchCoveredRecord = (before: AnyRecord, after: RecordValue, replaced: Array<string>) =>
  patchRecord(
    before,
    after.record,
    new Set([
      '__typename',
      'id',
      ...after.paths,
      ...Object.keys(after.record).filter(
        (key) => key === optimisticSnapshotKey || isOptimisticFieldKey(key),
      ),
    ]),
    replaced,
  );

const readRecordPath = (record: AnyRecord, path: string): unknown => {
  let value: unknown = record;
  for (const field of path.split('.')) {
    if (!isRecord(value) || isNodeRef(value)) {
      return undefined;
    }
    value = value[field];
  }
  return value;
};

const isLinkedValue = (value: unknown) =>
  isNodeRef(value) || (Array.isArray(value) && value.length > 0 && value.every(isNodeRef));

const applyRecordUpdate = (
  before: RecordValue,
  after: RecordValue,
  fields?: Set<string>,
  refresh = true,
): RecordValue => {
  const incarnation = reconcileOptimisticDeletion(before.record, after.record);
  if (incarnation) {
    return incarnation === before.record ? before : { ...after, record: incarnation };
  }
  const replaced: Array<string> = [];
  const record = fields
    ? patchRecord(before.record, after.record, fields)
    : patchCoveredRecord(before.record, after, replaced);
  const overwritten = (path: string) => replaced.some((field) => pathsOverlap(path, field));
  const updated = (path: string) => after.paths.some((field) => isWithinPath(path, field));
  if (after.invalidate) {
    const diskOnly = before.paths.filter((path) => !updated(path) && !overwritten(path));
    const diskStale = expandStalePaths(before.record, diskOnly).filter(
      (path) => !after.paths.some((cached) => isWithinPath(path, cached)),
    );
    const paths = [...after.paths, ...diskOnly];
    return {
      paths,
      record,
      stale:
        fields?.size === 0
          ? expandStalePaths(record, paths)
          : [...new Set([...(after.stale ?? []), ...diskStale])],
    };
  }
  if (!fields) {
    // Without a field mask, the update is this tab's view of the record, which
    // may cover less than other saved requests. Merge it into the saved coverage
    // so fields that only those requests selected stay complete on disk.
    const stale = [
      ...(before.stale ?? []).filter((path) => !(refresh && updated(path)) && !overwritten(path)),
      ...(after.stale ?? []),
    ];
    return {
      ...(stale.length && { stale: [...new Set(stale)] }),
      paths: [
        ...new Set([
          ...before.paths.filter((path) => !updated(path) && !overwritten(path)),
          ...after.paths,
        ]),
      ],
      record: preserveNewerOptimisticFields(before.record, record),
    };
  }
  const changed = [...fields];
  // A reference or a list of references can change identity without changing
  // what was selected through it: those fields live on the linked records, and
  // collect() checks their coverage. Only embedded values replace their paths.
  const linked = changed.filter((field) => isLinkedValue(readRecordPath(after.record, field)));
  const replacesPath = (path: string) =>
    changed.some(
      (field) => isWithinPath(path, field) && !(path !== field && linked.includes(field)),
    );
  const stale = [
    ...(before.stale ?? []).filter((path) => !changed.some((field) => isWithinPath(path, field))),
    ...(after.stale ?? []).filter((path) => changed.some((field) => isWithinPath(path, field))),
  ];
  return {
    ...(stale.length && { stale }),
    paths: [
      ...new Set([
        ...before.paths.filter((path) => !replacesPath(path)),
        ...after.paths.filter((path) => changed.some((field) => isWithinPath(path, field))),
        ...changed.filter((field) => after.paths.some((path) => isWithinPath(field, path))),
      ]),
    ],
    record: preserveNewerOptimisticFields(before.record, record),
  };
};

const mergeRecordUpdates = (before: RecordValue, after: RecordValue, fields?: Set<string>) => {
  const value = applyRecordUpdate(before, after, fields);
  return before.invalidate || after.invalidate ? { ...value, invalidate: true } : value;
};

// Apply this tab's membership changes to the latest saved list. Common IDs
// missing from disk were removed by another tab and must not be resurrected.
const mergeIds = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  latest: ReadonlyArray<string>,
): Array<string> => {
  const old = new Set(before);
  const next = new Set(after);
  let retained = latest.filter((id) => !old.has(id) || next.has(id));
  const present = new Set(retained);
  // Older snapshots can have multiple slots for one member of the new order.
  if (present.size !== retained.length) {
    retained = [...present];
  }
  const oldOrder = before.filter((id) => next.has(id));
  const nextOrder = after.filter((id) => old.has(id));
  if (oldOrder.some((id, index) => id !== nextOrder[index])) {
    let index = 0;
    const reordered = nextOrder.filter((id) => present.has(id));
    retained = retained.map((id) => (old.has(id) ? reordered[index++] : id));
  }
  const insertions = new Map<string | undefined, Array<string>>();
  let anchor: string | undefined;
  for (let index = after.length - 1; index >= 0; index--) {
    const id = after[index];
    if (present.has(id)) {
      anchor = id;
    } else if (!old.has(id)) {
      const group = insertions.get(anchor) ?? [];
      group.push(id);
      insertions.set(anchor, group);
      present.add(id);
    }
  }
  return [
    ...retained.flatMap((id) => [...(insertions.get(id)?.reverse() ?? []), id]),
    ...(insertions.get(undefined)?.reverse() ?? []),
  ];
};

const membershipFields = [
  'acknowledgedInsertions',
  'ids',
  'insertedAfterIds',
  'insertedBeforeIds',
  'liveAfterIds',
  'liveBeforeIds',
  'pendingAfterIds',
  'pendingBeforeIds',
] as const;
const applyListUpdate = (latest: List, before: List, after: List): List => {
  const previousMembers = new Set(membershipFields.flatMap((field) => before[field] ?? []));
  const latestMembers = new Set(membershipFields.flatMap((field) => latest[field] ?? []));
  const surviving = (ids: ReadonlyArray<string>) =>
    ids.filter((id) => !previousMembers.has(id) || latestMembers.has(id));
  const ids = mergeIds(before.ids, surviving(after.ids), latest.ids);
  const oldCursors = new Map(before.ids.map((id, index) => [id, before.cursors?.[index]]));
  const nextCursors = new Map(after.ids.map((id, index) => [id, after.cursors?.[index]]));
  const cursors = new Map(latest.ids.map((id, index) => [id, latest.cursors?.[index]]));
  for (const [id, cursor] of nextCursors) {
    if (!oldCursors.has(id) || oldCursors.get(id) !== cursor) {
      cursors.set(id, cursor);
    }
  }
  const result = { ...latest, ids };
  if (after.stale || before.stale !== after.stale) {
    result.stale = after.stale;
  }
  if (latest.cursors || after.cursors) {
    result.cursors = ids.map((id) => cursors.get(id));
  }
  for (const field of [
    'acknowledgedInsertions',
    'insertedAfterIds',
    'insertedBeforeIds',
    'liveAfterIds',
    'liveBeforeIds',
    'pendingAfterIds',
    'pendingBeforeIds',
  ] as const) {
    if (before[field] || after[field] || latest[field]) {
      result[field] = mergeIds(
        before[field] ?? [],
        surviving(after[field] ?? []),
        latest[field] ?? [],
      );
    }
  }
  if (before.windows !== after.windows && after.windows) {
    const windows = { ...latest.windows };
    for (const [key, value] of Object.entries(after.windows)) {
      if (value !== before.windows?.[key]) {
        windows[key] = value;
      }
    }
    result.windows = windows;
  } else if (before.stale && !after.stale) {
    result.windows = undefined;
  }
  if (before.afterCursor !== after.afterCursor) {
    result.afterCursor = after.afterCursor;
  }
  if (before.beforeCursor !== after.beforeCursor) {
    result.beforeCursor = after.beforeCursor;
  }
  if (before.repeats !== after.repeats) {
    result.repeats = after.repeats;
  }
  for (const field of ['backwardPageLimit', 'forwardPageLimit', 'initialPageSize'] as const) {
    if (before[field] !== after[field]) {
      result[field] = after[field];
    }
  }
  if (after.pagination) {
    result.pagination = {
      ...(latest.pagination ?? after.pagination),
      ...Object.fromEntries(
        Object.entries(after.pagination).filter(
          ([key, value]) =>
            value !== before.pagination?.[key as keyof NonNullable<List['pagination']>],
        ),
      ),
    };
  }
  return result;
};

export class PersistenceScopeError extends Error {}

/** Independently addressable normalized disk data. No in-memory retention roots. */
export class PersistenceCache {
  private encodeCacheValue(value: unknown) {
    return encodeHydrationValue(value, 'persistence', this.client.hasOptimisticSnapshots);
  }

  private decodeCacheValue(value: Encoded) {
    return decodeHydrationValue(value, 'persistence', true);
  }

  readonly prefix: string;
  private readonly scope: string | readonly [string, 'include', string];
  private readonly scopeBytes: number;
  private readonly counterBytes: number;
  readonly excluded?: ReadonlySet<string>;
  private pendingNodes = createNodeChanges();
  private flushingNodes = createNodeChanges();
  private capturing?: Map<string, CacheUpdate>;
  private recoveryUpdates = new Map<string, CacheUpdate>();
  private pendingRequests = new Map<
    string,
    { fetchedAt?: number; maxAge: number; release: () => void; request: RequestDescriptor }
  >();
  private suppressed = false;
  private disposed = false;
  private work = 0;
  private journalBytes = 0;
  private readonly touches = new Map<string, string>();
  private holdingReadLock = false;
  private reads?: {
    active: number;
    count: number;
    ready: Promise<boolean>;
    release: () => void;
    waitForLock: Promise<boolean | void>;
  };
  private policies = new WeakMap<RequestDescriptor, number>();
  private compactRequests = new WeakMap<RequestDescriptor, Promise<RequestDescriptor>>();

  private compactRequest(request: RequestDescriptor): Promise<RequestDescriptor> {
    if (request.key.length <= 256 || !globalThis.crypto?.subtle) {
      return Promise.resolve(request);
    }
    let pending = this.compactRequests.get(request);
    if (!pending) {
      pending = crypto.subtle
        .digest('SHA-256', new TextEncoder().encode(request.key))
        .then((digest) => ({
          ...request,
          key: `sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`,
        }));
      this.compactRequests.set(request, pending);
      void pending.catch(() => this.compactRequests.delete(request));
    }
    return pending;
  }

  constructor(
    private readonly client: FateClient<any, any, any>,
    private readonly storage: PersistenceStorage,
    private readonly account: PersistenceAccount,
    private readonly maxAge: number,
    private readonly maxBytes: number,
    filter?: PersistenceOptions['filter'],
  ) {
    // Earlier caches may contain fields resolved with root or sibling arguments.
    this.scope = '3:' + client.getPersistenceScope();
    if (filter) {
      const included: Array<string> = [];
      const excluded = new Set<string>();
      for (const type of client.getPersistenceTypes().keys()) {
        // Codegen registers these same names in ClientTypes.
        if (filter(type as ServerTypeName)) {
          included.push(type);
        } else {
          excluded.add(type);
        }
      }
      if (excluded.size) {
        this.excluded = excluded;
        // Keep memory-only types out of the scope and distinguish legacy exclusion lists.
        this.scope = [this.scope, 'include', keyParts(included.sort())];
      }
    }
    this.prefix = `${JSON.stringify([account.key, 'cache-v2'])}:`;
    this.scopeBytes = withStoredSize(`${this.prefix}scope`, this.scope).bytes;
    this.counterBytes = persistenceEntrySize(`${this.prefix}bytes`, this.maxBytes);
  }

  get canStoreScope() {
    return this.fitsWithoutEviction(0);
  }

  async initialize(mode: 'open' | 'clear' = 'open') {
    await this.withScope(async (active) => {
      // An older tab clearing its cache must not reinstall its own policy.
      if (mode === 'clear' ? active : !active) {
        await this.clear();
        if (this.canStoreScope) {
          await this.put([[`${this.prefix}scope`, this.scope]]);
        }
      }
    });
  }

  private assertActive() {
    if (this.disposed) {
      throw new Error('fate: Persistence was disposed.');
    }
  }

  // Check the account generation and cache policy in one storage transaction.
  withScope<T>(run: (active: boolean) => Promise<T>) {
    return this.account.exclusive(
      (header) => run(this.matchesScope(decodeStoredValue(header)?.value)),
      `${this.prefix}scope`,
    );
  }

  private matchesScope(scope: unknown) {
    this.assertActive();
    // Very small storage budgets may not fit even the cache metadata.
    return this.canStoreScope ? areHydrationValuesEqual(scope, this.scope) : scope === undefined;
  }

  async assertCurrent() {
    if (!this.matchesScope(await this.read(`${this.prefix}scope`))) {
      throw new PersistenceScopeError(
        'fate: The persistence configuration changed in another tab. Reload to continue.',
      );
    }
  }

  filterBase(base: FateDehydratedState): FateDehydratedState {
    const state = decodeClientHydrationState(base.data, 'persistence', true);
    const { store } = state;
    const keep = ([id]: readonly [string, unknown]) => !this.skipRecord(id);
    const records = store.records.filter(keep);
    if (records.length === store.records.length) {
      return base;
    }
    return {
      ...base,
      data: this.encodeCacheValue({
        ...state,
        store: {
          ...store,
          coverage: store.coverage.filter(keep),
          records,
          stale: store.stale?.filter(keep),
        },
      }),
    };
  }

  restoreBase(state: ClientHydrationState) {
    this.assertActive();
    this.suppressed = true;
    try {
      this.client.restorePersistenceData(state);
    } finally {
      this.suppressed = false;
    }
  }

  private mutationDependencies(
    command: MutationCommand,
    previousRecords: ReadonlyMap<string, AnyRecord>,
    previousLists: ReadonlyMap<string, List>,
  ) {
    const selected = new Set(command.plan?.paths);
    if (command.optimistic) {
      for (const path of collectImplicitSelectedPaths(command.optimistic, {
        command,
        types: this.client.getPersistenceTypes(),
      })) {
        selected.add(path);
      }
    }
    const edited = new Set<string>();
    const config =
      command.entity === '__value__' ? undefined : this.client.getTypeConfig(command.entity);
    for (const input of [command.input, command.optimistic]) {
      if (input) {
        try {
          const id = config?.getId(input);
          if (id != null) {
            edited.add(toEntityId(command.entity, id));
          }
        } catch {
          /* Creates can omit the ID. */
        }
      }
    }
    // A field selected by the mutation may lead to another recovery record.
    // Read-cache claims only widen the snapshot on the record they belong to.
    type Dependency = {
      edges?: Array<readonly [string, string]>;
      paths: Set<string>;
      value?: RecordValue;
    };
    const dependencies = new Map<string, Dependency>();
    const include = (id: string) => {
      let entry = dependencies.get(id);
      if (!entry) {
        entry = { paths: new Set(['id', '__typename']) };
        dependencies.set(id, entry);
      }
      return entry;
    };
    const visit = (value: unknown, path: string, prefix: string, owner?: string) => {
      if (isNodeRef(value)) {
        select(getNodeRefId(value), path, prefix);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          visit(item, path, prefix);
        }
      } else if (path && isRecord(value)) {
        const dot = path.indexOf('.');
        const field = dot < 0 ? path : path.slice(0, dot);
        const next = prefix ? prefix + '.' + field : field;
        const child = value[getFieldKey(next, command.plan)];
        if (owner && Array.isArray(child)) {
          lists.add(getListKey(owner, schemaField(field), command.plan?.args.get(next)?.hash));
        }
        visit(child, dot < 0 ? '' : path.slice(dot + 1), next);
      }
    };
    const select = (id: string, path: string, prefix = '') => {
      if (this.skipRecord(id)) {
        return;
      }
      const entry = include(id);
      if (
        !path ||
        (command.plan?.hasTypeBranches &&
          !fieldAppliesTo(path.split('.', 1)[0], parseEntityId(id).type))
      ) {
        return;
      }
      const storagePath = getStoragePath(path, command.plan, prefix);
      if (entry.paths.has(storagePath)) {
        return;
      }
      entry.paths.add(storagePath);
      if (entry.value) {
        visit(entry.value.record, path, prefix, id);
      } else {
        (entry.edges ??= []).push([path, prefix]);
      }
    };
    // Resolve the actual rollback value before following links. Another tab's
    // checkpoint or a disk-only read can have different links from local memory.
    const resolve = (id: string, entry: Dependency, value: RecordValue) => {
      entry.value = value;
      for (const [path, prefix] of entry.edges ?? []) {
        visit(value.record, path, prefix, id);
      }
    };
    const includeEdit = (id: string) => {
      include(id);
      for (const path of selected) {
        select(id, path);
      }
    };
    for (const id of edited) {
      includeEdit(id);
    }
    for (const id of command.invalidateRecords ?? []) {
      include(id);
    }
    const insertions = typeof command.insert === 'string' ? [] : command.insert;
    const removals = command.remove ?? [];
    const lists = new Set([
      ...(command.delete ? previousLists.keys() : []),
      ...(command.invalidate ?? []),
      ...(typeof command.insert === 'string' && command.insert !== 'none'
        ? this.client.getPersistenceRootLists(command.entity)
        : []),
    ]);
    for (const { node } of removals) {
      include(node);
    }
    const readList = (key: string) => {
      const storageKey = listKey(key);
      if (this.pendingNodes.values.has(storageKey)) {
        return this.pendingNodes.values.get(storageKey) as List | undefined;
      }
      if (this.recoveryUpdates.has(storageKey)) {
        return this.recoveryUpdates.get(storageKey)!.value as List | undefined;
      }
      return previousLists.get(key) ?? this.client.store.readConfirmedList(key);
    };
    for (const { list } of [...insertions, ...removals]) {
      lists.add(list.key);
      if (!list.root) {
        const owner = include(list.owner).paths;
        // Keep the same argument scopes and membership on every checkpoint.
        const scopes = previousLists.size
          ? previousLists
          : this.client.store.getListsForField(list.owner, list.field);
        for (const [key] of scopes) {
          const parsed = parseListKey(key);
          if (parsed?.ownerId !== list.owner || parsed.field !== list.field) {
            continue;
          }
          const field = argumentFieldKey(list.field, parsed.hash);
          if (owner.has(field)) {
            continue;
          }
          lists.add(key);
          owner.add(field);
          for (const { id } of getListEntries(readList(key))) {
            include(id);
          }
        }
      }
      const state = readList(list.key);
      if (state?.unloaded) {
        for (const { id } of getListEntries(state)) {
          includeEdit(id);
        }
      }
    }
    if (command.delete) {
      for (const id of edited) {
        const owners = this.client.store.getPersistenceOwners(id, (owner, field) =>
          include(owner).paths.add(field),
        );
        for (const key of owners.lists) {
          lists.add(key);
        }
      }
      // Optimistic deletion can detach confirmed owners before checkpointing.
      for (const id of previousRecords.keys()) {
        include(id);
      }
    }

    return { dependencies, edited, lists, readList, resolve };
  }

  /** Save only recovery dependencies, never an unrelated read-cache snapshot. */
  async mutationBase(
    command: MutationCommand,
    base?: FateDehydratedState,
  ): Promise<FateDehydratedState> {
    const previous = base
      ? decodeClientHydrationState(base.data, 'persistence', true).store
      : undefined;
    const previousRecords = new Map(previous?.records);
    const previousCoverage = new Map(previous?.coverage);
    const previousLists = new Map(previous?.lists);
    const previousStale = new Map(previous?.stale);
    const { dependencies, edited, lists, readList, resolve } = this.mutationDependencies(
      command,
      previousRecords,
      previousLists,
    );
    // Reads can still be waiting for their first cache write when an edit is
    // queued. Use the same selection walk as save(), without flushing the cache.
    const includeClaim = (id: string, claim: Iterable<string>) => {
      const { paths } = dependencies.get(id)!;
      const fields = this.client.getPersistenceTypes().get(parseEntityId(id).type)?.fields;
      for (const path of claim) {
        // Saving an unselected link without its destination would create a
        // dangling reference on restart. Explicit links are handled above.
        const descriptor = fields?.[path.split(/[.(]/, 1)[0]];
        if (!descriptor || descriptor === 'scalar' || 'embedded' in descriptor) {
          paths.add(path);
        }
      }
    };
    const replaced = new Set<string>();
    if (!base && edited.size) {
      for (const { fetchedAt, maxAge, request } of this.pendingRequests.values()) {
        if (!maxAge || fetchedAt !== undefined) {
          replaced.add(request.key);
          replaced.add((await this.compactRequest(request)).key);
        }
        if (fetchedAt === undefined || fetchedAt + maxAge <= Date.now()) {
          continue;
        }
        const { nodes } = await this.collect(request, 'network', {
          ids: edited,
          type: command.entity,
        });
        for (const id of edited) {
          const node = nodes.get(recordKey(id));
          if (node) {
            includeClaim(id, node.paths);
          }
        }
      }
    }
    const records: Array<readonly [string, AnyRecord]> = [];
    const coverage: Array<readonly [string, Array<string>]> = [];
    const stale: Array<readonly [string, ReadonlyArray<string>]> = [];
    for (const [id, entry] of dependencies) {
      const { paths } = entry;
      if (this.skipRecord(id)) {
        continue;
      }
      const key = recordKey(id);
      const saved = previousRecords.get(id);
      const memory = this.client.readRemotePersistenceRecord(id);
      const disk = saved || (memory && !edited.has(id)) ? undefined : await this.liveNode(key);
      const before = saved
        ? {
            paths: [...(previousCoverage.get(id) ?? [])],
            record: saved,
            stale: previousStale.get(id),
          }
        : disk
          ? this.projectNode(disk)
          : undefined;
      const recovery = this.recoveryUpdates.get(key);
      const changed = this.pendingNodes.values.has(key);
      const update = changed
        ? mergeCacheUpdate(key, recovery, {
            fields: this.pendingNodes.recordFields.get(key)
              ? [...this.pendingNodes.recordFields.get(key)!]
              : undefined,
            value: this.pendingNodes.values.get(key),
          })
        : recovery;
      const incoming = update?.value as RecordValue | undefined;
      // An empty invalidation patch has no record to checkpoint on its own.
      if (!before && !memory && incoming?.invalidate && !incoming.paths.length) {
        continue;
      }
      const value = update
        ? incoming &&
          (before
            ? applyRecordUpdate(
                before,
                incoming,
                update.fields ? new Set(update.fields) : undefined,
              )
            : incoming)
        : disk && before && memory
          ? applyRecordUpdate(before, memory)
          : (before ?? memory);
      if (value) {
        resolve(id, entry, value);
        const config = this.client.getPersistenceTypes().get(parseEntityId(id).type);
        for (const path of getRefetchFields(config?.refetch)) {
          paths.add(path);
        }
        for (const path of previousCoverage.get(id) ?? []) {
          paths.add(path);
        }
        if (disk && edited.has(id)) {
          for (const [root, claim] of Object.entries(disk.claims)) {
            if (!replaced.has(root)) {
              includeClaim(id, claim.paths);
            }
          }
        }
      }
      await this.step();
    }
    for (const [id, { paths, value }] of dependencies) {
      if (!value) {
        continue;
      }
      const kept = projectRecord(value, [...paths]);
      records.push([id, kept.record]);
      coverage.push([id, kept.paths]);
      if (kept.stale) {
        stale.push([id, kept.stale]);
      }
    }
    const listValues: Array<readonly [string, List]> = [];
    for (const key of lists) {
      if (this.client.isClientStateList(key)) {
        continue;
      }
      const storageKey = listKey(key);
      let value = readList(key);
      if (
        !value &&
        !this.pendingNodes.values.has(storageKey) &&
        !this.recoveryUpdates.has(storageKey)
      ) {
        const disk = await this.node(storageKey);
        if (disk) {
          value = this.decodeCacheValue(disk.value) as List;
        }
      }
      if (value) {
        listValues.push([key, value]);
      }
      await this.step();
    }
    return {
      data: this.encodeCacheValue({
        rootLists: [
          [
            command.entity,
            [...this.client.getPersistenceRootLists(command.entity)].filter((key) =>
              lists.has(key),
            ),
          ],
        ],
        rootRequests: [],
        store: { coverage, lists: listValues, records, ...(stale.length && { stale }) },
      }),
      scope: this.client.getPersistenceScope(),
      version: 1,
    };
  }

  private get overhead() {
    return this.account.generationBytes + this.counterBytes;
  }

  private async step() {
    this.assertActive();
    if (++this.work % persistencePageSize === 0) {
      await yieldPersistenceTask();
      this.assertActive();
    }
  }
  private nodeKey(key: string) {
    return `${this.prefix}node:${key}`;
  }
  private rootKey(key: string) {
    return `${this.prefix}root:${key}`;
  }
  private async read<T>(key: string): Promise<T | undefined> {
    return (await this.readStored<T>(key))?.value;
  }
  private async readStored<T>(key: string): Promise<StoredValue<T> | undefined> {
    return decodeStoredValue<T>(await this.storage.read(key));
  }
  private async put(entries: ReadonlyArray<PutEntry>) {
    let bytes = ((await this.storage.read(`${this.prefix}bytes`)) as number | undefined) ?? 0;
    const writes: Array<readonly [string, unknown]> = [];
    const unique = new Map<string, readonly [value: unknown, previousBytes?: number]>();
    for (const [key, value, previousBytes] of entries) {
      unique.set(key, [value, previousBytes]);
    }
    for (const [key, [value, knownPreviousBytes]] of unique) {
      const previousBytes = knownPreviousBytes ?? (await this.readStored(key))?.bytes ?? 0;
      bytes -= previousBytes;
      if (value === undefined) {
        writes.push([key, undefined]);
      } else {
        const item = withStoredSize(key, value);
        bytes += item.bytes;
        writes.push([key, item]);
      }
      await this.step();
    }
    writes.push([`${this.prefix}bytes`, Math.max(0, bytes)]);
    this.assertActive();
    await this.storage.writeBatch(writes);
  }

  get hasChanges() {
    return this.pendingNodes.values.size > 0 || this.recoveryUpdates.size > 0;
  }

  private skipRecord(id: string) {
    const { type } = parseEntityId(id);
    return this.client.isClientOwnedType(type) || this.excluded?.has(type);
  }

  changedNode(change?: StoreChange) {
    if (!this.suppressed && change) {
      if (
        change.kind === 'record'
          ? this.skipRecord(change.key)
          : this.client.isClientStateList(change.key)
      ) {
        return false;
      }
      const id = change.kind === 'record' ? recordKey(change.key) : listKey(change.key);
      let selected: Set<string> | undefined;
      let value: RecordValue | List | undefined;
      if (change.kind === 'record') {
        if (change.invalidated) {
          selected = new Set();
        } else if (change.paths) {
          const fields = new Set(change.patchPaths ?? change.paths);
          selected = fields.size ? fields : undefined;
        }
        const previousFields = this.pendingNodes.recordFields.get(id);
        this.pendingNodes.recordFields.set(
          id,
          selected && (!this.pendingNodes.recordFields.has(id) || previousFields)
            ? new Set([...(previousFields ?? []), ...selected])
            : undefined,
        );
        if (change.referencesChanged) {
          this.pendingNodes.referenceChanges.add(id);
        }
        const previous = this.pendingNodes.values.get(id) as RecordValue | undefined;
        const record = this.client.readRemotePersistenceRecord(change.key);
        if (change.invalidated && !record) {
          // An empty patch invalidates disk coverage. Preserve pending edits and deletions.
          if (previous) {
            value = {
              ...previous,
              invalidate: true,
              stale: expandStalePaths(previous.record, previous.paths),
            };
          } else if (!this.pendingNodes.values.has(id)) {
            value = { invalidate: true, paths: [], record: {} };
          }
        } else {
          value =
            record && (change.invalidated || previous?.invalidate)
              ? { ...record, invalidate: true }
              : record;
        }
      } else {
        value = this.client.store.readConfirmedList(change.key);
        if (!this.pendingNodes.values.has(id)) {
          this.pendingNodes.listBases.set(id, change.previousList);
        }
      }
      this.pendingNodes.values.set(id, value);
      if (this.capturing) {
        const previous = this.capturing.get(id);
        this.capturing.set(id, {
          fields:
            selected && (!previous || previous.fields)
              ? [...new Set([...(previous?.fields ?? []), ...selected])]
              : undefined,
          previousList: previous
            ? previous.previousList
            : change.kind === 'list'
              ? change.previousList
              : undefined,
          referencesChanged:
            previous?.referencesChanged || (change.kind === 'record' && change.referencesChanged),
          value,
        });
      }
      return true;
    }
    return false;
  }

  /** A recovered receipt has already been checkpointed by another tab. */
  withoutChanges(commit: () => void) {
    this.suppressed = true;
    try {
      commit();
    } finally {
      this.suppressed = false;
    }
  }

  /** Capture only the confirmed writes made by this mutation for crash recovery. */
  captureChanges(commit: () => void): Encoded {
    const changes = new Map<string, CacheUpdate>();
    this.capturing = changes;
    try {
      commit();
    } finally {
      this.capturing = undefined;
    }
    // Confirmed mutation writes belong to the receipt journal. Keeping a second
    // dirty copy here could replay them after another tab checkpoints the receipt.
    for (const [key, update] of changes) {
      if (key.startsWith('r:') && update.fields && update.value) {
        const fields = patchPaths(update.fields);
        const value = update.value as RecordValue;
        update.value = {
          ...projectRecord(value, fields),
          ...(value.invalidate && { invalidate: true }),
        };
        // Leave unrelated, unflushed reads in the normal cache pipeline. They
        // are subject to their own retention policies, even on the same record.
        const dirty = this.pendingNodes.recordFields.get(key) ?? value.paths;
        const remaining = new Set<string>();
        for (const path of dirty) {
          if (fields.some((field) => isWithinPath(path, field))) {
            continue;
          }
          if (fields.some((field) => isWithinPath(field, path))) {
            // A pending whole-object write can include independent siblings.
            for (const leaf of expandStalePaths(value.record, [path])) {
              if (!fields.some((field) => pathsOverlap(leaf, field))) {
                remaining.add(leaf);
              }
            }
          } else {
            remaining.add(path);
          }
        }
        if (remaining.size) {
          this.pendingNodes.recordFields.set(key, remaining);
          continue;
        }
      }
      changes.set(key, {
        fields: update.fields,
        previousList: this.pendingNodes.listBases.has(key)
          ? this.pendingNodes.listBases.get(key)
          : update.previousList,
        referencesChanged: this.pendingNodes.referenceChanges.has(key),
        value: update.value,
      });
      this.pendingNodes.values.delete(key);
      this.pendingNodes.recordFields.delete(key);
      this.pendingNodes.referenceChanges.delete(key);
      this.pendingNodes.listBases.delete(key);
    }
    return this.encodeCacheValue([...changes]);
  }

  replayChanges(updates: ReadonlyArray<Encoded>) {
    this.recoveryUpdates.clear();
    for (const encoded of updates) {
      for (const [key, update] of this.decodeCacheValue(encoded) as Array<[string, CacheUpdate]>) {
        if (this.excluded && key.startsWith('r:') && this.skipRecord(key.slice(2))) {
          continue;
        }
        // Older receipts predate explicit reference metadata. Rebuilding their
        // record roots is conservative and keeps upgrade recovery correct.
        const compatible =
          key.startsWith('r:') && update.referencesChanged === undefined
            ? { ...update, referencesChanged: true }
            : update;
        this.recoveryUpdates.set(
          key,
          mergeCacheUpdate(key, this.recoveryUpdates.get(key), compatible),
        );
      }
    }
  }

  fetched(request: RequestDescriptor, maxAge = this.maxAge, fromNetwork = true) {
    if (
      !Number.isSafeInteger(maxAge) ||
      maxAge < 0 ||
      maxAge > Number.MAX_SAFE_INTEGER - Date.now()
    ) {
      throw new Error('fate: Persistence maxAge must be a non-negative finite duration.');
    }
    if (!fromNetwork && this.policies.get(request) === maxAge) {
      return;
    }
    this.policies.set(request, maxAge);
    const previous = this.pendingRequests.get(request.key);
    // Keep only the request being copied alive until its incremental write finishes.
    const retain = this.client.retainPersistenceRequest(request);
    previous?.release();
    this.pendingRequests.set(request.key, {
      fetchedAt: fromNetwork ? Date.now() : previous?.fetchedAt,
      maxAge,
      release: retain.dispose,
      request,
    });
  }

  private projectNode(node: Node) {
    return projectRecord(
      this.decodeCacheValue(node.value) as RecordValue,
      Object.values(node.claims).flatMap((claim) => claim.paths),
    );
  }

  private async liveNode(
    key: string,
    prefetched?: Map<string, unknown>,
  ): Promise<Node | undefined> {
    const node = prefetched?.has(key)
      ? decodeStoredValue<Node>(prefetched.get(key))?.value
      : await this.read<Node>(this.nodeKey(key));
    prefetched?.delete(key);
    if (!node) {
      return;
    }
    node.claims = Object.fromEntries(
      Object.entries(node.claims).filter(([, claim]) => claim.expiresAt > Date.now()),
    );
    return Object.keys(node.claims).length ? node : undefined;
  }

  private async node(key: string, prefetched?: Map<string, unknown>) {
    const node = await this.liveNode(key, prefetched);
    if (node && key.startsWith('r:')) {
      node.value = this.encodeCacheValue(this.projectNode(node));
    }
    return node;
  }

  /** Walk only the requested selection, yielding between small pieces of work. */
  private async collect(
    request: RequestDescriptor,
    source: CollectionSource,
    focus?: { ids: ReadonlySet<string>; type: string },
  ) {
    const readsMemory = source === 'memory' || source === 'network';
    const prefersNetworkResult = source === 'network';
    const nodes = new Map<string, { paths: Set<string>; value: unknown }>();
    const visited = new Map<SelectionPlan, Map<string, Set<string>>>();
    let complete = true;
    let filtered = false;
    let fetchedAt = Infinity;
    let exact = true;
    const prefetched = new Map<string, unknown>();
    const queue: Array<{ id: string; paths: Array<string>; plan: SelectionPlan; prefix: string }> =
      [];
    // `selected` is what this request selected on a record, in storage paths.
    const readNode = async (key: string, selected?: ReadonlyArray<string>): Promise<unknown> => {
      await this.step();
      if (readsMemory) {
        if (key.startsWith('v:')) {
          return this.client.getPersistenceValue(key.slice(2));
        }
        if (this.flushingNodes.values.has(key)) {
          const incoming = this.flushingNodes.values.get(key);
          const base = this.flushingNodes.listBases.get(key);
          if (!prefersNetworkResult && incoming && base && key.startsWith('l:')) {
            const stored = await this.node(key);
            if (stored) {
              return applyListUpdate(
                this.decodeCacheValue(stored.value) as List,
                base,
                incoming as List,
              );
            }
          }
          const fields = this.flushingNodes.recordFields.get(key);
          // Without a field mask, the update is this tab's view of the record,
          // which may cover less than disk. Merge it like save() does, so fields
          // only other saved requests selected, and the lists they reference,
          // stay reachable.
          if (incoming && key.startsWith('r:')) {
            const stored = await this.node(key);
            if (stored) {
              let saved = this.decodeCacheValue(stored.value) as RecordValue;
              const update = incoming as RecordValue;
              if (fields && prefersNetworkResult && selected) {
                const missing = selected.filter(
                  (path) => !saved.paths.some((covered) => isWithinPath(path, covered)),
                );
                if (missing.length) {
                  // Fill gaps from the network result. The saved record can contain
                  // newer writes from another tab, including siblings in embedded values.
                  saved = applyRecordUpdate(projectRecord(update, missing), saved);
                }
              }
              return applyRecordUpdate(saved, update, fields);
            }
          }
          return incoming;
        }
        if (prefersNetworkResult) {
          const id = key.slice(2);
          const value = key.startsWith('r:')
            ? this.client.readRemotePersistenceRecord(id)
            : key.startsWith('l:')
              ? this.client.store.readConfirmedList(id)
              : this.client.getPersistenceQuery(id);
          if (value !== undefined) {
            return value;
          }
          if (this.pendingNodes.values.has(key)) {
            return undefined;
          }
        }
      }
      const stored = await this.node(key, prefetched);
      if (stored) {
        // Another selection of the same record can have a much older claim.
        const own = source === 'disk' && stored.claims[request.key];
        if (own && !own.copied) {
          fetchedAt = Math.min(fetchedAt, own.fetchedAt);
        } else {
          // Overlapping claims provide retention, but no age for this request.
          exact = false;
          for (const claim of Object.values(stored.claims)) {
            fetchedAt = Math.min(fetchedAt, claim.fetchedAt);
          }
        }
      }
      if (!stored) {
        // A newly inserted branch can reference an unchanged in-memory record
        // whose last disk claim was evicted. Existing disk values always win.
        return readsMemory && key.startsWith('r:')
          ? this.client.readRemotePersistenceRecord(key.slice(2))
          : undefined;
      }
      const value = this.decodeCacheValue(stored.value);
      if (!readsMemory) {
        return value;
      }
      const deleted = (id: string) =>
        this.flushingNodes.values.has(recordKey(id)) &&
        this.flushingNodes.values.get(recordKey(id)) === undefined;
      if (key.startsWith('l:')) {
        const list = value as List;
        return {
          ...list,
          acknowledgedInsertions: list.acknowledgedInsertions?.filter((id) => !deleted(id)),
          cursors: list.cursors?.filter((_, index) => !deleted(list.ids[index])),
          ids: list.ids.filter((id) => !deleted(id)),
          insertedAfterIds: list.insertedAfterIds?.filter((id) => !deleted(id)),
          insertedBeforeIds: list.insertedBeforeIds?.filter((id) => !deleted(id)),
          liveAfterIds: list.liveAfterIds?.filter((id) => !deleted(id)),
          liveBeforeIds: list.liveBeforeIds?.filter((id) => !deleted(id)),
          pendingAfterIds: list.pendingAfterIds?.filter((id) => !deleted(id)),
          pendingBeforeIds: list.pendingBeforeIds?.filter((id) => !deleted(id)),
        };
      }
      if (key.startsWith('r:')) {
        const record = value as RecordValue;
        return {
          ...record,
          record: Object.fromEntries(
            Object.entries(record.record).map(([field, value]) => [
              field,
              isNodeRef(value) && deleted(getNodeRefId(value))
                ? null
                : Array.isArray(value)
                  ? value.filter((item) => !isNodeRef(item) || !deleted(getNodeRefId(item)))
                  : value,
            ]),
          ),
        };
      }
      return typeof value === 'string' && deleted(value) ? null : value;
    };
    const types = this.client.getPersistenceTypes();
    // Only edited records can contribute claims to a mutation base. Siblings
    // matter if a selected relation can lead back to one of those records.
    const relatedType = (type: string, name: string) => {
      const config = types.get(type);
      const field = config?.fields?.[schemaField(name)];
      if (
        !config?.possibleTypes &&
        field &&
        field !== 'scalar' &&
        !('embedded' in field) &&
        !field.possibleTypes
      ) {
        return 'type' in field ? field.type : field.listOf;
      }
    };
    const restrictToEdits = (type: string | undefined, paths: Array<string>) => {
      if (!focus) {
        return;
      }
      for (let path of paths) {
        let current = type;
        let dot;
        while ((dot = path.indexOf('.')) !== -1) {
          current = current && relatedType(current, path.slice(0, dot));
          if (!current || current === focus.type || types.get(current)?.possibleTypes) {
            return;
          }
          path = path.slice(dot + 1);
        }
      }
      return focus.ids;
    };
    const addList = async (
      key: string,
      paths: Array<string>,
      plan: SelectionPlan,
      prefix: string,
      allowed: ReadonlySet<string> | undefined,
    ) => {
      const list = (await readNode(listKey(key))) as List | undefined;
      if (!list) {
        complete = false;
        return;
      }
      if (source === 'probe') {
        return;
      }
      nodes.set(listKey(key), { paths: new Set(), value: list });
      for (const id of [
        ...list.ids,
        ...(list.pendingBeforeIds ?? []),
        ...(list.pendingAfterIds ?? []),
        ...(list.liveBeforeIds ?? []),
        ...(list.liveAfterIds ?? []),
      ]) {
        if (!allowed || allowed.has(id)) {
          queue.push({ id, paths, plan, prefix });
        }
      }
    };
    // Saved requests and child IDs can still name memory-only types from another tab.
    for (const item of request.items) {
      if (source === 'probe' && (!complete || filtered)) {
        break;
      }
      // A raw entity value can include unnormalized children of any type.
      if (
        this.excluded &&
        (item.kind === 'value'
          ? item.type !== '__value__'
          : !types.has(item.type) ||
            (this.excluded.has(item.type) && !types.get(item.type)?.possibleTypes))
      ) {
        filtered = true;
        continue;
      }
      const paths = [...this.client.getPersistenceSelection(item.type, item.plan.paths, item.plan)];
      const allowed = restrictToEdits(item.type, paths);
      if (allowed && item.type !== focus?.type && !types.get(item.type)?.possibleTypes) {
        continue;
      }
      if (item.kind === 'node' || item.kind === 'nodes') {
        for (const rawId of item.ids) {
          if (source === 'probe' && queue.length >= recordBatchSize) {
            break;
          }
          const id = toEntityId(item.type, rawId);
          if (!allowed || allowed.has(id)) {
            queue.push({ id, paths, plan: item.plan, prefix: '' });
          }
        }
      } else if (item.kind === 'query') {
        const clientRoot = this.client.getPersistenceClientRoot(item);
        if (clientRoot !== undefined) {
          if (clientRoot) {
            queue.push({ id: clientRoot, paths, plan: item.plan, prefix: '' });
          }
          continue;
        }
        const id = await readNode(queryKey(item.queryKey));
        if (id === undefined) {
          complete = false;
          continue;
        }
        nodes.set(queryKey(item.queryKey), { paths: new Set(), value: id });
        if (typeof id === 'string') {
          queue.push({ id, paths, plan: item.plan, prefix: '' });
        }
      } else if (item.kind === 'value') {
        const key = valueKey(item.queryKey);
        const value = await readNode(key);
        if (value === undefined) {
          complete = false;
          continue;
        }
        nodes.set(key, { paths: new Set(), value });
      } else if (item.kind === 'list') {
        const key = valueKey(`list:${item.listKey}`);
        const nullValue = await readNode(key);
        if (nullValue !== undefined) {
          nodes.set(key, { paths: new Set(), value: nullValue });
        } else {
          await addList(item.listKey, paths, item.plan, '', allowed);
        }
      }
    }
    for (let index = 0; index < queue.length; index++) {
      if (source === 'probe' && (index >= recordBatchSize || !complete)) {
        break;
      }
      const { id, plan, prefix } = queue[index];
      if (focus && !focus.ids.has(id) && !queue[index].paths.some((path) => path.includes('.'))) {
        continue;
      }
      const { type } = parseEntityId(id);
      const config = this.excluded ? types.get(type) : this.client.getTypeConfig(type);
      if (!config || this.excluded?.has(type)) {
        // Excluded children prevent restoration but have no claims to renew.
        filtered = true;
        continue;
      }
      const local = this.client.isClientOwnedType(type);
      const locator = getRefetchFields(config.refetch);
      const selected = locator.size
        ? [...new Set([...queue[index].paths, ...locator])]
        : queue[index].paths;
      const paths = plan.hasTypeBranches
        ? selected.filter((path) => fieldAppliesTo(path.split('.')[0], type))
        : selected;
      const key = recordKey(id);
      const contexts = visited.get(plan) ?? new Map<string, Set<string>>();
      visited.set(plan, contexts);
      const context = keyPart(id) + prefix;
      const traversed = contexts.get(context);
      const needed = paths.filter((path) => !traversed?.has(path));
      if (traversed && !needed.length) {
        continue;
      }
      contexts.set(context, new Set([...(traversed ?? []), ...paths]));
      if (!readsMemory && !local && !prefetched.has(key)) {
        // Queue entries at this point are siblings whose IDs are already known.
        // Await the entire bounded batch so failures cannot leave detached reads
        // running after the storage lock is released.
        prefetched.clear();
        const keys = [
          ...new Set(
            queue
              .slice(index, index + recordBatchSize)
              .flatMap(({ id }) => (this.skipRecord(id) ? [] : [recordKey(id)])),
          ),
        ];
        const diskKeys = keys.map((key) => this.nodeKey(key));
        const values = await readPersistenceBatch(this.storage, diskKeys);
        this.assertActive();
        keys.forEach((key, index) => prefetched.set(key, values[index]));
      }
      let record: RecordValue | undefined;
      if (!local) {
        const claimed = new Set(nodes.get(key)?.paths);
        for (const path of this.client.getRemotePersistenceSelection(type, paths)) {
          claimed.add(getStoragePath(path, plan, prefix));
        }
        const storagePaths = [...claimed];
        record = (await readNode(key, storagePaths)) as RecordValue | undefined;
        const coverage = record?.paths;
        if (
          !coverage ||
          storagePaths.some((path) => !coverage.some((covered) => isWithinPath(path, covered)))
        ) {
          complete = false;
        }
        if (source === 'probe') {
          continue;
        }
        if (record) {
          nodes.set(key, { paths: claimed, value: projectRecord(record, storagePaths) });
        }
      }
      const groups = new Map<string, Array<string>>();
      for (const path of needed) {
        const [field, ...rest] = path.split('.');
        const children = groups.get(field) ?? [];
        if (rest.length) {
          children.push(rest.join('.'));
        }
        groups.set(field, children);
      }
      const walk = (value: unknown, children: Array<string>, childPrefix: string) => {
        if (isNodeRef(value)) {
          queue.push({ id: getNodeRefId(value), paths: children, plan, prefix: childPrefix });
        } else if (Array.isArray(value)) {
          for (const item of value) {
            walk(item, children, childPrefix);
          }
        } else if (value && typeof value === 'object' && children.length) {
          for (const child of children) {
            const [field, ...rest] = child.split('.');
            walk(
              (value as AnyRecord)[getFieldKey(`${childPrefix}.${field}`, plan)],
              rest.length ? [rest.join('.')] : [],
              `${childPrefix}.${field}`,
            );
          }
        }
      };
      for (const [field, children] of groups) {
        const childPrefix = prefix ? `${prefix}.${field}` : field;
        const storageKey = getFieldKey(childPrefix, plan);
        if (local || this.client.isPersistedClientField(id, storageKey)) {
          if (children.length) {
            walk(this.client.readClientPersistenceRecord(id)?.[storageKey], children, childPrefix);
          }
          continue;
        }
        const value = record?.record[storageKey];
        if (Array.isArray(value)) {
          const nestedKey = getListKey(id, schemaField(field), plan.args.get(childPrefix)?.hash);
          const list = (await readNode(listKey(nestedKey))) as List | undefined;
          if (list) {
            const node = nodes.get(key)!;
            const projected = node.value as RecordValue;
            projected.record[storageKey] = list.ids.map(createNodeRef);
            const allowed = focus && restrictToEdits(relatedType(type, field), children);
            await addList(nestedKey, children, plan, childPrefix, allowed);
          } else {
            walk(value, children, childPrefix);
          }
        } else {
          walk(value, children, childPrefix);
        }
      }
    }
    return { complete, exact, fetchedAt, filtered, nodes };
  }

  // A miss can skip the write lock. A potential hit still requires a coherent,
  // locked read. Inspect only root entries, never publish the probe's data.
  private async mayRestore(request: RequestDescriptor) {
    const { complete, filtered } = await this.collect(request, 'probe');
    if (complete && !filtered) {
      return true;
    }
    await this.account.assertCurrent();
    return false;
  }

  // Share one storage lock across concurrent read-only walks. Each reader
  // finishes independently. Bound the group so queued writers get a turn.
  async restore(request: RequestDescriptor, flush?: () => Promise<void>) {
    if (flush) {
      if (!(await this.mayRestore(request))) {
        return;
      }
      await flush();
    }
    const legacyKey = request.key;
    request = await this.compactRequest(request);
    let reads = this.reads;
    if (!reads) {
      const ready = Promise.withResolvers<boolean>();
      const done = Promise.withResolvers<void>();
      // A posted task can beat even an uncontended Web Lock and IndexedDB read.
      // Give the lock up to 4 ms before spending extra I/O to detect a miss.
      const contended = Promise.withResolvers<void>();
      const timer = setTimeout(contended.resolve, 4);
      const group = {
        active: 0,
        count: 0,
        ready: ready.promise,
        release: () => {
          if (this.reads === group) {
            this.reads = undefined;
          }
          done.resolve();
        },
        waitForLock: Promise.race([ready.promise, contended.promise]),
      };
      this.reads = reads = group;
      void this.withScope(async (active) => {
        clearTimeout(timer);
        // Keep a queued lock available to subsequent misses until it arrives.
        if (!group.active) {
          group.release();
          return;
        }
        this.holdingReadLock = true;
        try {
          ready.resolve(active);
          await done.promise;
        } finally {
          this.holdingReadLock = false;
        }
      }).catch((error) => {
        clearTimeout(timer);
        group.release();
        ready.reject(error);
      });
    }
    reads.active++;
    if (++reads.count === persistencePageSize) {
      this.reads = undefined;
    }
    try {
      // A group of local readers may already be ahead of us in the queue.
      if (
        (await reads.waitForLock) === undefined &&
        !flush &&
        !this.holdingReadLock &&
        !(await this.mayRestore(request))
      ) {
        return;
      }
      if (!(await reads.ready)) {
        return;
      }
      const { complete, exact, fetchedAt, filtered, nodes } = await this.collect(request, 'disk');
      if (!complete || filtered) {
        return;
      }
      {
        for (const [key, node] of nodes) {
          this.assertActive();
          const id = key.slice(2);
          const state: ClientHydrationState = {
            rootLists: [],
            rootRequests: [],
            rootValues: [],
            store: { coverage: [], lists: [], records: [], stale: [] },
          };
          if (key.startsWith('r:')) {
            const value = node.value as RecordValue;
            (state.store.records as Array<unknown>).push([id, value.record]);
            (state.store.coverage as Array<unknown>).push([id, value.paths]);
            // A notification can arrive while this read holds the storage lock.
            const pending = this.pendingNodes.values.get(key) as RecordValue | undefined;
            const stale = pending?.invalidate
              ? expandStalePaths(value.record, value.paths)
              : value.stale;
            if (stale) {
              (state.store.stale as Array<unknown>).push([id, stale]);
            }
          } else if (key.startsWith('l:')) {
            (state.store.lists as Array<unknown>).push([id, node.value]);
            for (const item of request.items) {
              if (
                item.kind === 'list' &&
                item.listKey === id &&
                !filterConnectionArgs(item.argsPayload)
              ) {
                (state.rootLists as Array<unknown>).push([item.type, [id]]);
              }
            }
          } else if (key.startsWith('v:')) {
            (state.rootValues as Array<unknown>).push([id, node.value]);
          } else {
            (state.rootRequests as Array<unknown>).push([id, node.value]);
          }
          this.suppressed = true;
          try {
            this.client.restorePersistenceData(state);
          } finally {
            this.suppressed = false;
          }
          await this.step();
        }
      }
      if (exact) {
        this.client.restoreRequestTime(legacyKey, fetchedAt);
      }
      // Update LRU metadata under the next write lock, once per restored root.
      this.touches.set(request.key, legacyKey);
      return true;
    } finally {
      if (--reads.active === 0 && this.holdingReadLock) {
        reads.release();
      }
    }
  }

  private async flushTouches(pendingIds?: ReadonlySet<string>) {
    for (const [key, legacyKey] of this.touches) {
      if (pendingIds?.has(key)) {
        continue;
      }
      const stored = await this.readStored<Root>(this.rootKey(key));
      if (stored) {
        await this.touch(key, stored);
      } else if (legacyKey !== key) {
        const legacy = await this.readStored<Root>(this.rootKey(legacyKey));
        if (legacy) {
          await this.touch(legacyKey, legacy);
        }
      }
      this.touches.delete(key);
    }
  }

  private async touch(rootId: string, { bytes, value: root }: StoredValue<Root>) {
    const old = `${this.prefix}lru:${stamp(root.usedAt)}:${rootId}`;
    root.usedAt = Date.now();
    await this.put([
      [old, undefined],
      [this.rootKey(rootId), root, bytes],
      [`${this.prefix}lru:${stamp(root.usedAt)}:${rootId}`, rootId],
    ]);
  }

  private async remove(rootId: string) {
    const root = await this.read<Root>(this.rootKey(rootId));
    if (!root) {
      return;
    }
    // Batches can be interrupted safely: losing a cache claim only causes a miss.
    let writes: Array<PutEntry> = [];
    for (const key of root.nodes) {
      const storageKey = this.nodeKey(key);
      const stored = await this.readStored<Node>(storageKey);
      const node = stored?.value;
      if (node) {
        delete node.claims[rootId];
        const live = Object.values(node.claims).filter((claim) => claim.expiresAt > Date.now());
        if (key.startsWith('r:') && live.length) {
          node.value = this.encodeCacheValue(
            projectRecord(
              this.decodeCacheValue(node.value) as RecordValue,
              live.flatMap((claim) => claim.paths),
            ),
          );
        }
        writes.push([storageKey, live.length ? node : undefined, stored.bytes]);
        if (writes.length === 64) {
          await this.put(writes);
          writes = [];
        }
      }
      await this.step();
    }
    if (writes.length) {
      await this.put(writes);
    }
    await this.put([
      [this.rootKey(rootId), undefined],
      [`${this.prefix}lru:${stamp(root.usedAt)}:${rootId}`, undefined],
      [`${this.prefix}expiry:${stamp(root.fetchedAt + root.maxAge)}:${rootId}`, undefined],
    ]);
  }

  private async save(
    request: RequestDescriptor,
    fetchedAt: number,
    maxAge: number,
    usedAt = Date.now(),
    fromNetwork = false,
  ) {
    const legacyKey = request.key;
    request = await this.compactRequest(request);
    if (maxAge && fetchedAt + maxAge > Date.now()) {
      try {
        if (await this.saveRequest(request, legacyKey, fetchedAt, maxAge, usedAt, fromNetwork)) {
          return;
        }
      } catch (error) {
        // Retrying a storage error can help. Retrying an unsupported value cannot.
        if (!(error instanceof HydrationEncodingError)) {
          throw error;
        }
      }
    }
    await this.remove(request.key);
    if (legacyKey !== request.key) {
      await this.remove(legacyKey);
    }
  }

  private async saveRequest(
    request: RequestDescriptor,
    legacyKey: string,
    fetchedAt: number,
    maxAge: number,
    usedAt: number,
    fromNetwork: boolean,
  ) {
    const { nodes } = await this.collect(request, fromNetwork ? 'network' : 'memory');
    if (!nodes.size) {
      return false;
    }
    const root: Root = {
      fetchedAt,
      maxAge,
      nodes: [...nodes.keys()],
      request: encodeRequests([request]),
      usedAt,
    };
    // Do not evict useful requests to discover that this graph cannot fit even
    // on its own. The estimate includes one claim per node and root metadata.
    let minimum =
      withStoredSize(this.rootKey(request.key), root).bytes +
      withStoredSize(`${this.prefix}lru:${stamp(usedAt)}:${request.key}`, request.key).bytes +
      withStoredSize(
        `${this.prefix}expiry:${stamp(fetchedAt + maxAge)}:${request.key}`,
        request.key,
      ).bytes +
      this.scopeBytes;
    for (const [key, node] of nodes) {
      minimum += withStoredSize(this.nodeKey(key), {
        claims: {
          [request.key]: { expiresAt: fetchedAt + maxAge, fetchedAt, paths: [...node.paths] },
        },
        value: this.encodeCacheValue(node.value),
      }).bytes;
      await this.step();
    }
    if (minimum + this.journalBytes + this.overhead > this.maxBytes) {
      return false;
    }
    const prepare = async () => {
      const old = await this.read<Root>(this.rootKey(request.key));
      const writes = new Map<string, unknown>();
      if (old) {
        writes.set(`${this.prefix}lru:${stamp(old.usedAt)}:${request.key}`, undefined);
        writes.set(
          `${this.prefix}expiry:${stamp(old.fetchedAt + old.maxAge)}:${request.key}`,
          undefined,
        );
      }
      // The union keeps interrupted batches discoverable by expiry/eviction.
      writes.set(this.rootKey(request.key), {
        ...root,
        nodes: [...new Set([...root.nodes, ...(old?.nodes ?? [])])],
      });
      writes.set(`${this.prefix}lru:${stamp(root.usedAt)}:${request.key}`, request.key);
      writes.set(`${this.prefix}expiry:${stamp(fetchedAt + maxAge)}:${request.key}`, request.key);
      for (const key of new Set([...nodes.keys(), ...(old?.nodes ?? [])])) {
        const previous = await this.node(key);
        const next = nodes.get(key);
        const claims = previous?.claims ?? {};
        if (!next) {
          delete claims[request.key];
        } else {
          const prior = claims[request.key];
          claims[request.key] = {
            ...(!fromNetwork && (!prior || prior.copied) && { copied: true }),
            expiresAt: fetchedAt + maxAge,
            fetchedAt,
            paths: [...next.paths],
          };
        }
        let value = next?.value;
        if (previous && key.startsWith('r:')) {
          // collect already applied the pending update. Reapplying it here
          // would also copy fields belonging to other, possibly unsavable requests.
          const before = this.decodeCacheValue(previous.value) as RecordValue;
          const after = next?.value as RecordValue | undefined;
          const combined = after
            ? applyRecordUpdate(
                before,
                after,
                undefined,
                fromNetwork || this.flushingNodes.values.has(key),
              )
            : before;
          value = projectRecord(
            combined,
            Object.values(claims).flatMap((claim) => claim.paths),
          );
        }
        writes.set(
          this.nodeKey(key),
          Object.keys(claims).length
            ? {
                claims,
                value: value !== undefined ? this.encodeCacheValue(value) : previous!.value,
              }
            : undefined,
        );
        await this.step();
      }
      return writes;
    };
    let writes = await prepare();
    const entries: Array<PutEntry> = [];
    for (;;) {
      let added = 0;
      entries.length = 0;
      const keys = [...writes.keys()];
      for (let index = 0; index < keys.length; index += recordBatchSize) {
        const page = keys.slice(index, index + recordBatchSize);
        const values = await readPersistenceBatch(this.storage, page);
        for (const [offset, key] of page.entries()) {
          const value = writes.get(key);
          const before = decodeStoredValue(values[offset]);
          entries.push([key, value, before?.bytes ?? 0]);
          // Reserve all growth before writing, including intermediate metadata.
          added += Math.max(
            0,
            (value === undefined ? 0 : withStoredSize(key, value).bytes) - (before?.bytes ?? 0),
          );
          await this.step();
        }
      }
      const used = ((await this.storage.read(`${this.prefix}bytes`)) as number | undefined) ?? 0;
      if (used + added + this.journalBytes + this.overhead <= this.maxBytes) {
        break;
      }
      if (!(await this.evict(request.key, legacyKey))) {
        // Defer migration if its temporary growth cannot fit. The legacy root
        // must remain readable if this attempt is interrupted or abandoned.
        await this.remove(request.key);
        return true;
      }
      writes = await prepare();
    }

    for (let index = 0; index < entries.length; index += persistencePageSize) {
      await this.put(entries.slice(index, index + persistencePageSize));
      await yieldPersistenceTask();
    }
    await this.put([[this.rootKey(request.key), root]]);
    this.touches.delete(request.key);
    // Migrate only after the new root and its claims have committed. Readers
    // continue to accept either format if a write is interrupted partway through.
    if (legacyKey !== request.key) {
      await this.remove(legacyKey);
    }
    return true;
  }

  private async evict(key?: string, legacyKey?: string) {
    // A restore can be waiting for its own save later in this flush.
    // Apply those reads before consulting the LRU index.
    await this.flushTouches();
    // Keep both identities until migration commits. Three entries suffice to
    // find an eviction candidate beyond the compact and legacy roots.
    const entries = await this.storage.scan(
      `${this.prefix}lru:`,
      undefined,
      key === undefined ? 1 : 3,
    );
    for (const entry of entries) {
      const id = decodeStoredValue<string>(entry.value)!.value;
      if (id === key || id === legacyKey) {
        continue;
      }
      if (await this.read(this.rootKey(id))) {
        await this.remove(id);
      } else {
        await this.put([[entry.key, undefined]]);
      }
      return true;
    }
    return false;
  }

  /** Called under the shared write lock. Expiry/LRU indexes avoid whole-cache scans. */
  async prune(journalBytes: number) {
    this.journalBytes = journalBytes;
    const prefix = `${this.prefix}expiry:`;
    while (true) {
      const [entry] = await this.storage.scan(prefix, undefined, 1);
      if (
        !entry ||
        entry.key.slice(prefix.length, prefix.length + stampWidth) > stamp(Date.now())
      ) {
        break;
      }
      const id = decodeStoredValue<string>(entry.value)!.value;
      const root = await this.read<Root>(this.rootKey(id));
      if (root && root.fetchedAt + root.maxAge > Date.now()) {
        break;
      }
      if (root) {
        await this.remove(id);
      } else {
        await this.put([[entry.key, undefined]]);
      }
      await this.step();
    }
    while (
      (((await this.storage.read(`${this.prefix}bytes`)) as number | undefined) ?? 0) +
        journalBytes +
        this.overhead >
      this.maxBytes
    ) {
      if (!(await this.evict())) {
        break;
      }
      await this.step();
    }
  }

  async fits(journalBytes: number) {
    return (
      (((await this.storage.read(`${this.prefix}bytes`)) as number | undefined) ?? 0) +
        journalBytes +
        this.overhead <=
      this.maxBytes
    );
  }

  /** Check fixed cache metadata before evicting any saved requests for a new journal entry. */
  fitsWithoutEviction(journalBytes: number) {
    return this.scopeBytes + journalBytes + this.overhead <= this.maxBytes;
  }

  async flush(journalBytes: number) {
    await this.prune(journalBytes);
    const pending = this.pendingRequests;
    this.pendingRequests = new Map();
    const pendingNodes = this.pendingNodes;
    this.pendingNodes = createNodeChanges();
    const { listBases, recordFields, referenceChanges, values } = pendingNodes;
    const recovery = this.recoveryUpdates;
    this.recoveryUpdates = new Map();
    const updates = new Map(recovery);
    for (const [key, value] of values) {
      updates.set(
        key,
        mergeCacheUpdate(key, updates.get(key), {
          fields: recordFields.get(key) ? [...recordFields.get(key)!] : undefined,
          previousList: listBases.get(key),
          referencesChanged: referenceChanges.has(key),
          value,
        }),
      );
    }
    this.flushingNodes = {
      listBases: new Map([...updates].map(([key, update]) => [key, update.previousList])),
      recordFields: new Map(
        [...updates].map(([key, update]) => [
          key,
          update.fields ? new Set(update.fields) : undefined,
        ]),
      ),
      referenceChanges: new Set(
        Array.from(updates).flatMap(([key, update]) => (update.referencesChanged ? [key] : [])),
      ),
      values: new Map([...updates].map(([key, update]) => [key, update.value])),
    };
    try {
      const pendingIds = new Set(pending.keys());
      for (const { request } of pending.values()) {
        pendingIds.add((await this.compactRequest(request)).key);
      }
      // Pending requests normally update their own LRU entry.
      await this.flushTouches(pendingIds);
      const affected = new Map<string, Root>();
      for (const key of this.flushingNodes.values.keys()) {
        const node = await this.node(key);
        const incoming = this.flushingNodes.values.get(key);
        if (
          node &&
          incoming &&
          key.startsWith('r:') &&
          !this.flushingNodes.referenceChanges.has(key)
        ) {
          const before = this.decodeCacheValue(node.value) as RecordValue;
          const fields = this.flushingNodes.recordFields.get(key);
          const after = applyRecordUpdate(before, incoming as RecordValue, fields);
          try {
            const value = this.encodeCacheValue(
              projectRecord(
                after,
                Object.values(node.claims).flatMap((claim) => claim.paths),
              ),
            );
            // Only compare full snapshots. Ordinary field patches skip this walk.
            if (!fields && areHydrationValuesEqual(node.value, value)) {
              await this.step();
              continue;
            }
            const next = { ...node, value };
            const beforeSize = (await this.readStored(this.nodeKey(key)))!.bytes;
            const growth = withStoredSize(this.nodeKey(key), next).bytes - beforeSize;
            if (growth <= 0 || (await this.fits(journalBytes + growth))) {
              await this.put([[this.nodeKey(key), next, beforeSize]]);
              continue;
            }
          } catch (error) {
            if (!(error instanceof HydrationEncodingError)) {
              throw error;
            }
          }
          // If the shared record cannot be saved as a whole, reconsider each
          // request independently before evicting any unrelated data.
        }
        for (const rootId of Object.keys(node?.claims ?? {})) {
          if (pendingIds.has(rootId) || affected.has(rootId)) {
            continue;
          }
          const root = await this.read<Root>(this.rootKey(rootId));
          if (root) {
            affected.set(rootId, root);
          }
        }
        await this.step();
      }
      for (const root of affected.values()) {
        await this.save(decodeRequests(root.request)[0], root.fetchedAt, root.maxAge, root.usedAt);
      }
      for (const { fetchedAt, maxAge, request } of pending.values()) {
        if (fetchedAt !== undefined) {
          await this.save(request, fetchedAt, maxAge, Date.now(), true);
        }
      }
      for (const { fetchedAt, maxAge, request: original } of pending.values()) {
        if (fetchedAt !== undefined) {
          continue;
        }
        const request = await this.compactRequest(original);
        if (!maxAge) {
          await this.remove(request.key);
          if (request.key !== original.key) {
            await this.remove(original.key);
          }
          continue;
        }
        const stored = await this.readStored<Root>(this.rootKey(request.key));
        // Without client state or node updates, an exact, fresh claim with the
        // same policy needs only an LRU touch. Client relationships and query
        // roots can change the graph without producing remote node updates,
        // including across restarts, so their claims must be collected again.
        if (
          !this.client.hasClientState() &&
          updates.size === 0 &&
          stored?.value.maxAge === maxAge &&
          stored.value.fetchedAt + maxAge > Date.now()
        ) {
          await this.touch(request.key, stored);
          this.touches.delete(request.key);
          continue;
        }
        const cached = await this.collect(request, 'disk');
        if (cached.complete && Number.isFinite(cached.fetchedAt)) {
          const root =
            stored?.value ??
            (request.key !== original.key
              ? await this.read<Root>(this.rootKey(original.key))
              : undefined);
          // An overlapping selection may have older claims on the same nodes.
          // Reusing this request must preserve its own successful fetch time.
          await this.save(original, root?.fetchedAt ?? cached.fetchedAt, maxAge);
        }
      }
      this.touches.clear();
      this.flushingNodes.values.clear();
      await this.prune(journalBytes);
    } catch (error) {
      if (!this.disposed) {
        // Preserve snapshots and their GC retainers so flush can retry after a
        // temporary storage failure, even if the application released its view.
        for (const [key, update] of recovery) {
          this.recoveryUpdates.set(
            key,
            this.recoveryUpdates.has(key)
              ? mergeCacheUpdate(key, update, this.recoveryUpdates.get(key)!)
              : update,
          );
        }
        for (const [key, value] of values) {
          if (referenceChanges.has(key)) {
            this.pendingNodes.referenceChanges.add(key);
          }
          if (key.startsWith('l:')) {
            this.pendingNodes.listBases.set(key, listBases.get(key));
          }
          if (!this.pendingNodes.values.has(key)) {
            this.pendingNodes.values.set(key, value);
            this.pendingNodes.recordFields.set(key, recordFields.get(key));
          } else if (key.startsWith('r:')) {
            const newer = this.pendingNodes.values.get(key) as RecordValue | undefined;
            if (newer && (value as RecordValue | undefined)?.invalidate) {
              this.pendingNodes.values.set(key, { ...newer, invalidate: true });
            }
            const before = recordFields.get(key);
            const after = this.pendingNodes.recordFields.get(key);
            this.pendingNodes.recordFields.set(
              key,
              before && after ? new Set([...before, ...after]) : undefined,
            );
          }
        }
        for (const [key, entry] of pending) {
          if (!this.pendingRequests.has(key)) {
            this.pendingRequests.set(key, entry);
            pending.delete(key);
          }
        }
      }
      throw error;
    } finally {
      this.flushingNodes = createNodeChanges();
      for (const entry of pending.values()) {
        entry.release();
      }
    }
  }

  private async clear() {
    this.assertActive();
    this.reset();
    while (true) {
      const entries = await this.storage.scan(this.prefix, undefined, persistencePageSize);
      this.assertActive();
      if (!entries.length) {
        return;
      }
      await this.storage.writeBatch(entries.map(({ key }) => [key, undefined]));
      await yieldPersistenceTask();
      this.assertActive();
    }
  }

  dispose() {
    this.disposed = true;
    this.reset();
  }

  reset() {
    this.compactRequests = new WeakMap();
    this.touches.clear();
    this.recoveryUpdates.clear();
    this.policies = new WeakMap();
    for (const entry of this.pendingRequests.values()) {
      entry.release();
    }
    this.pendingRequests.clear();
    this.pendingNodes = createNodeChanges();
    this.flushingNodes = createNodeChanges();
  }
}
