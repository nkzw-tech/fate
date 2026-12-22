import { isRecord, setRecordValue } from './record.ts';
import type { RequestDescriptor } from './request-descriptor.ts';
import type { Store } from './store.ts';
import type { AnyRecord, EntityId } from './types.ts';

export type EmbeddedWrite = 'partial' | 'projected' | 'replace';

// A number covers a whole selected field. Projections track the latest
// descendant and replacement separately, even when the value is null or an array.
type FieldVersion = number | { latest: number; whole: number };
const latestVersion = (version: FieldVersion | undefined) =>
  typeof version === 'number' ? version : (version?.latest ?? 0);

export class WriteOrder {
  private readonly fields = new Map<EntityId, Map<string, FieldVersion>>();
  private readonly pendingReads: ReadonlyMap<RequestDescriptor, number>;
  private readonly store: Store;
  private writeGeneration = 0;
  private applyingGeneration: number | undefined;
  private applyingPaginationList: string | undefined;
  private uncontendedWriteGeneration: number | undefined;
  private readonly writeVersions = new Map<string, number>();
  private invalidation = 0;
  private network = 0;

  constructor(store: Store, pendingReads: ReadonlyMap<RequestDescriptor, number>) {
    this.store = store;
    this.pendingReads = pendingReads;
  }

  get current() {
    return this.writeGeneration;
  }

  get applying() {
    return this.applyingGeneration;
  }

  get lastInvalidation() {
    return this.invalidation;
  }

  get networkPending() {
    return this.network > 0;
  }

  // A shared response can still be applied after its original transport settles.
  get idle() {
    return !this.network && !this.pendingReads.size;
  }

  next() {
    return ++this.writeGeneration;
  }

  local() {
    return this.applyingGeneration ?? this.next();
  }

  beginRequest() {
    this.network++;
  }

  endRequest() {
    this.network--;
    this.releaseIfIdle();
  }

  releaseIfIdle() {
    if (this.idle) {
      this.invalidation = 0;
      this.writeVersions.clear();
      this.fields.clear();
    }
  }

  contended(generation: number) {
    return (
      this.applyingGeneration === generation &&
      this.uncontendedWriteGeneration !== generation &&
      this.network > 0
    );
  }

  invalidate(dependency: string) {
    const generation = this.next();
    if (!this.idle) {
      this.invalidation = generation;
      this.writeVersions.set(`invalidate:${dependency}`, generation);
    }
    return generation;
  }

  invalidatedAt(dependency: string) {
    return this.writeVersions.get(`invalidate:${dependency}`) ?? 0;
  }

  allowsRecord(id: EntityId, generation: number) {
    return !this.writeVersions.size || (this.writeVersions.get(`record:${id}`) ?? 0) <= generation;
  }

  listVersion(key: string) {
    return this.writeVersions.get(`list:${key}`);
  }

  refreshVersion(key: string) {
    return this.writeVersions.get(`refresh:list:${key}`);
  }

  allowsPage(key: string, generation: number, page: boolean, refresh: number | undefined) {
    if (!page) {
      return (this.listVersion(key) ?? 0) <= generation;
    }
    return this.refreshVersion(key) === refresh && (refresh ?? 0) <= generation;
  }

  allowsNested(key: string, generation: number, stale?: boolean) {
    return (
      this.store.isRecordingOptimistic ||
      (this.invalidatedAt(`list:${key}`) <= generation &&
        (!stale || (this.listVersion(key) ?? 0) <= generation))
    );
  }

  // allows* checks the current ordering. accept* also records an accepted write.
  acceptRecord(id: EntityId, generation: number) {
    return this.accept(`record:${id}`, generation);
  }

  acceptRoot(key: string, generation: number) {
    return this.accept(`root:${key}`, generation);
  }

  acceptList(key: `list:${string}`, generation: number) {
    return this.accept(key, generation, true);
  }

  private accept(key: string, generation: number, list = false): boolean {
    if (this.store.isPreviewing || this.store.isRecordingOptimistic || !this.network) {
      return true;
    }
    if ((this.writeVersions.get(key) ?? 0) > generation) {
      return false;
    }
    if (this.uncontendedWriteGeneration === generation) {
      return true;
    }
    this.writeVersions.set(key, generation);
    if (list && key !== `list:${this.applyingPaginationList}`) {
      this.writeVersions.set(`refresh:${key}`, generation);
    }
    return true;
  }

  apply<T>(generation: number, apply: () => T): T {
    const previous = this.applyingGeneration;
    this.applyingGeneration = generation;
    try {
      return apply();
    } finally {
      this.applyingGeneration = previous;
    }
  }

  response<T>(generation: number | 'live', apply: () => T): T {
    const previous = this.uncontendedWriteGeneration;
    // A live event never owns the pending request. Its writes must win over that response.
    if (
      this.network === 1 &&
      generation === this.writeGeneration &&
      this.writeVersions.size === 0 &&
      this.fields.size === 0
    ) {
      this.uncontendedWriteGeneration = generation;
    }
    try {
      const version = generation === 'live' ? this.next() : generation;
      return this.store.batch(() => this.apply(version, apply));
    } finally {
      this.uncontendedWriteGeneration = previous;
    }
  }

  paginate<T>(key: string, generation: number, apply: () => T): T {
    const previous = this.applyingPaginationList;
    this.applyingPaginationList = key;
    try {
      return this.apply(generation, apply);
    } finally {
      this.applyingPaginationList = previous;
    }
  }

  acceptField(
    id: EntityId,
    field: string,
    generation: number,
    mode: EmbeddedWrite | 'change' = 'replace',
  ): boolean {
    if (this.store.isPreviewing || this.store.isRecordingOptimistic || !this.network) {
      return true;
    }
    let fields = this.fields.get(id);
    const previous = fields?.get(field);
    if (typeof previous === 'object') {
      if (mode === 'partial') {
        if (previous.whole > generation) {
          return false;
        }
        previous.latest = Math.max(previous.latest, generation);
        return true;
      }
      // Even a superseded replacement rules out older descendants. Store
      // notifications for a merged sibling don't represent a replacement.
      if (mode !== 'change' && generation <= previous.latest) {
        previous.whole = Math.max(previous.whole, generation);
      }
    }
    const latest = latestVersion(previous);
    if (latest >= generation) {
      return latest === generation;
    }
    if (this.uncontendedWriteGeneration === generation) {
      return true;
    }
    if (!fields) {
      fields = new Map();
      this.fields.set(id, fields);
    }
    fields.set(
      field,
      mode === 'partial' || mode === 'projected'
        ? { latest: generation, whole: mode === 'partial' ? latest : generation }
        : generation,
    );
    return true;
  }

  // A late replacement loses to newer projections, but still clears older
  // siblings. Narrow any whole-field coverage to just the surviving paths.
  keepNewerFields(
    entityId: EntityId,
    path: string,
    previous: unknown,
    generation: number,
    replaced: Set<string>,
  ): AnyRecord | false {
    const versions = this.fields.get(entityId)!;
    const version = versions.get(path);
    if (typeof version !== 'object' || version.whole !== generation || !isRecord(previous)) {
      return false;
    }

    replaced.add(path);
    const prune = (value: AnyRecord, prefix: string): AnyRecord => {
      const result: AnyRecord = {};
      let changed = false;
      for (const key of Object.keys(value)) {
        const childPath = prefix + '.' + key;
        const childVersion = versions.get(childPath);
        if (latestVersion(childVersion) <= generation) {
          changed = true;
          continue;
        }
        const child = value[key];
        let next = child;
        if (
          typeof childVersion === 'object' &&
          childVersion.whole <= generation &&
          isRecord(child)
        ) {
          next = prune(child, childPath);
          changed ||= next !== child;
        }
        setRecordValue(result, key, next);
      }
      return changed ? result : value;
    };
    return prune(previous, path);
  }

  restoreEmbeddedCoverage(
    id: EntityId,
    generation: number,
    replaced: Set<string>,
    selected: Array<string>,
  ) {
    const versions = this.fields.get(id);
    if (!versions) {
      return;
    }
    // Replacing a nested path also clears its nearest whole ancestor mask.
    let narrowed: Set<string> | undefined;
    for (const path of replaced) {
      let end = path.lastIndexOf('.');
      while (end > 0) {
        const parent = path.slice(0, end);
        if (!this.store.hasCoverage(id, parent)) {
          break;
        }
        (narrowed ??= new Set()).add(parent);
        end = parent.lastIndexOf('.');
      }
    }
    for (const [field, version] of versions) {
      if (typeof version !== 'number' || version === generation) {
        continue;
      }
      let restore = false;
      for (let end = field.lastIndexOf('.'); end > 0; end = field.lastIndexOf('.', end - 1)) {
        const parent = field.slice(0, end);
        const ancestor = versions.get(parent);
        // A projected replacement owns its own selection until a later
        // partial write turns that null or array back into an object.
        if (
          typeof ancestor === 'number' ||
          (ancestor && ancestor.whole >= version && ancestor.latest > version)
        ) {
          restore = false;
          break;
        }
        restore ||= replaced.has(parent) || !!narrowed?.has(parent);
      }
      if (restore) {
        selected.push(field);
      }
    }
  }

  project(id: EntityId, key: string, path: string, generation: number) {
    const fields = this.fields.get(id);
    if (fields && typeof fields.get(key) === 'object') {
      fields.set(path, generation);
    }
  }

  allowsFields(id: EntityId, generation: number, keys?: ReadonlySet<string>) {
    const fields = this.fields.get(id);
    if (fields) {
      if (keys) {
        for (const key of keys) {
          if (latestVersion(fields.get(key)) > generation) {
            return false;
          }
        }
      } else {
        for (const version of fields.values()) {
          if (latestVersion(version) > generation) {
            return false;
          }
        }
      }
    }
    return true;
  }
}
