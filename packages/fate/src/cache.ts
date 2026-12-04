import { argumentFieldKey } from './field-key.ts';
import { createRevision, publishRevision, RevisionSelection, type Revision } from './revision.ts';
import {
  FateThenable,
  ViewSnapshot,
  type Entity,
  type EntityId,
  type Selection,
  type View,
  type ViewRef,
} from './types.ts';

type CachedSnapshot = FateThenable<ViewSnapshot<any, any>>;
export type ViewDependencies = {
  coverage: ReadonlyArray<readonly [EntityId, ReadonlySet<string>]>;
  epoch: object;
  revision: number;
  selection: RevisionSelection;
  sourceGeneration: number;
  unknownFields?: EntityId;
};
type CacheEntry = {
  active?: ViewDependencies;
  epoch: object;
  previous?: WeakRef<object>;
  previousDependencies?: WeakRef<ViewDependencies>;
  previousSnapshot?: WeakRef<ViewSnapshot<any, any>>;
  revision: number;
  thenable?: CachedSnapshot;
};
type EntityCache = {
  allChanges?: Revision;
  created: number;
  deletion?: Revision;
  fields?: Map<string, Revision>;
  invalidated: number;
  revision: number;
  views?: WeakMap<View<any, any>, WeakMap<ViewRef<string>, CacheEntry>>;
};

function sameCoverage(previous: ViewDependencies['coverage'], next: ViewDependencies['coverage']) {
  if (previous.length !== next.length) {
    return false;
  }
  for (let index = 0; index < next.length; index++) {
    const [previousId, previousFields] = previous[index]!;
    const [id, fields] = next[index]!;
    if (previousId !== id || previousFields.size !== fields.size) {
      return false;
    }
    if (previousFields !== fields) {
      for (const field of fields) {
        if (!previousFields.has(field)) {
          return false;
        }
      }
    }
  }
  return true;
}

export default class ViewDataCache {
  constructor(private readonly isEnabled: () => boolean = () => true) {}

  private cache = new Map<EntityId, EntityCache>();
  private revision = 0;
  // Field collection and entity deletion can replace a revision source without changing the selection.
  private sourceGeneration = 0;
  private coverageIndexes = new WeakMap<
    ViewDependencies['coverage'],
    ReadonlyMap<EntityId, ReadonlySet<string>>
  >();
  private epoch = {};

  private entityCache(entityId: EntityId): EntityCache {
    let cache = this.cache.get(entityId);
    if (!cache) {
      cache = { created: this.revision, invalidated: 0, revision: 0 };
      this.cache.set(entityId, cache);
    }
    return cache;
  }

  clear() {
    this.cache.clear();
    this.epoch = {};
  }

  get<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    entityId: EntityId,
    view: V,
    ref: ViewRef<T['__typename']>,
  ): FateThenable<ViewSnapshot<T, S>> | null {
    if (!this.isEnabled()) {
      return null;
    }
    const viewMap = this.cache.get(entityId)?.views?.get(view);
    if (!viewMap) {
      return null;
    }
    const entry = viewMap.get(ref);
    if (!entry?.thenable) {
      return null;
    }
    if (!this.isCurrent(entry.active)) {
      return this.expire(entry);
    }
    entry.revision = this.revision;
    return entry.thenable;
  }

  isCurrent(entry: ViewDependencies | undefined): boolean {
    if (!entry || !this.isEnabled() || entry.epoch !== this.epoch) {
      return false;
    }
    if (entry.revision !== this.revision) {
      if (!entry.selection.isCurrent(entry.revision)) {
        return false;
      }
      entry.revision = this.revision;
    }
    return true;
  }

  private expire(entry: CacheEntry): null {
    const snapshot = entry.thenable?.value;
    entry.previousSnapshot = snapshot ? new WeakRef(snapshot) : undefined;
    const data = entry.thenable?.value?.data;
    entry.previous = data && typeof data === 'object' ? new WeakRef(data) : undefined;
    entry.thenable = undefined;
    entry.previousDependencies = entry.active && new WeakRef(entry.active);
    entry.active = undefined;
    return null;
  }

  /** Recycle a previous result only while a reader still retains it. */
  previous(entityId: EntityId, view: View<any, any>, ref: ViewRef<string>) {
    if (!this.isEnabled()) {
      return undefined;
    }
    const entry = this.cache.get(entityId)?.views?.get(view)?.get(ref);
    return entry?.thenable?.value?.data ?? entry?.previous?.deref();
  }

  previousState(entityId: EntityId, view: View<any, any>, ref: ViewRef<string>) {
    const entry = this.cache.get(entityId)?.views?.get(view)?.get(ref);
    const snapshot = entry?.thenable?.value ?? entry?.previousSnapshot?.deref();
    if (!entry || !snapshot) {
      return;
    }
    const active = entry.active ?? entry.previousDependencies?.deref();
    const entries = active?.coverage ?? snapshot.coverage;
    let coverage = this.coverageIndexes.get(entries);
    if (!coverage) {
      coverage = new Map(entries);
      this.coverageIndexes.set(entries, coverage);
    }
    return { coverage, epoch: entry.epoch, revision: entry.revision };
  }

  unchangedEntity(entityId: EntityId, previous: { epoch: object; revision: number }) {
    const cache = this.cache.get(entityId);
    return (
      this.isEnabled() &&
      previous.epoch === this.epoch &&
      cache !== undefined &&
      cache.created <= previous.revision &&
      cache.invalidated <= previous.revision &&
      cache.revision <= previous.revision
    );
  }

  set<T extends Entity, S extends Selection<T>, V extends View<T, S>>(
    entityId: EntityId,
    view: V,
    ref: ViewRef<T['__typename']>,
    thenable: FateThenable<ViewSnapshot<T, S>>,
  ) {
    if (!this.isEnabled()) {
      return;
    }
    const entityMap = (this.entityCache(entityId).views ??= new WeakMap());
    let viewMap = entityMap.get(view);
    if (!viewMap) {
      viewMap = new WeakMap();
      entityMap.set(view, viewMap);
    }
    const coverage = thenable.value?.coverage ?? [];
    const previous = viewMap.get(ref);
    const tracked = this.capture(
      coverage,
      previous?.active ?? previous?.previousDependencies?.deref(),
      coverage.some(([id]) => id === entityId) ? undefined : entityId,
    )!;
    viewMap.set(ref, {
      active: tracked,
      epoch: tracked.epoch,
      revision: tracked.revision,
      thenable,
    });
  }

  /** Track field revisions without retaining records or result objects. */
  capture(
    coverage: Iterable<readonly [EntityId, ReadonlySet<string>]>,
    previous?: ViewDependencies,
    unknownFields?: EntityId,
  ): ViewDependencies | undefined {
    if (!this.isEnabled()) {
      return;
    }
    const entries: ViewDependencies['coverage'] = Array.isArray(coverage)
      ? coverage
      : [...coverage];
    if (
      previous?.epoch === this.epoch &&
      previous.sourceGeneration === this.sourceGeneration &&
      previous.unknownFields === unknownFields &&
      sameCoverage(previous.coverage, entries)
    ) {
      return {
        coverage: previous.coverage,
        epoch: this.epoch,
        revision: this.revision,
        selection: previous.selection,
        sourceGeneration: this.sourceGeneration,
        unknownFields,
      };
    }
    const inputs: Array<Revision> = [];
    if (unknownFields !== undefined) {
      const owner = this.entityCache(unknownFields);
      inputs.push((owner.allChanges ??= createRevision()));
    }
    for (const [id, fields] of entries) {
      const cache = this.entityCache(id);
      inputs.push((cache.deletion ??= createRevision()));
      for (const field of fields) {
        const revisions = (cache.fields ??= new Map());
        let source = revisions.get(field);
        if (!source) {
          source = createRevision();
          revisions.set(field, source);
        }
        inputs.push(source);
      }
    }
    return {
      coverage: entries,
      epoch: this.epoch,
      revision: this.revision,
      selection: new RevisionSelection(inputs),
      sourceGeneration: this.sourceGeneration,
      unknownFields,
    };
  }

  invalidateField(entityId: EntityId, field: string, hash?: string) {
    if (this.cache.has(entityId)) {
      this.invalidate(entityId, [argumentFieldKey(field, hash)]);
    }
  }

  collectFields(entityId: EntityId, fields: ReadonlySet<string>) {
    this.sourceGeneration++;
    this.invalidate(entityId, fields);
    const revisions = this.cache.get(entityId)?.fields;
    for (const field of fields) {
      // Old snapshots still see the invalidated revision through their cell.
      revisions?.delete(field);
    }
  }

  invalidate(entityId: EntityId, paths?: Iterable<string>) {
    if (!this.isEnabled()) {
      return;
    }
    const cache = this.cache.get(entityId);
    if (!cache) {
      return;
    }
    let revision = 0;
    if (paths) {
      for (const path of paths) {
        revision ||= ++this.revision;
        const field = path.split('.')[0];
        const source = cache.fields?.get(field);
        if (source) {
          publishRevision(source, revision);
        }
      }
    }
    if (revision) {
      cache.revision = revision;
    } else {
      this.sourceGeneration++;
      cache.invalidated = revision = ++this.revision;
      if (cache.deletion) {
        publishRevision(cache.deletion, revision);
      }
      // Unread parents can retain this revision metadata after the entity is
      // removed. Drop its view storage without allocating a replacement map.
      cache.fields = undefined;
      cache.views = undefined;
      this.cache.delete(entityId);
    }
    if (cache.allChanges) {
      publishRevision(cache.allChanges, revision);
    }
  }
}
