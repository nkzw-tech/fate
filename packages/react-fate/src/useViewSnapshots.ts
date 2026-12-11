import {
  type Deferred,
  type EntityId,
  type FateClient,
  type FateRecord,
  isDeferred,
  isRecord,
  resolveView,
  type View,
  type ViewEntityName,
  type ViewRef,
} from '@nkzw/fate';
import { use, useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useFateClient, useHydrationReader, useViewClient } from './context.tsx';
import { fulfilledThenable, isFulfilledThenable } from './thenable.ts';

export type ViewInput<V extends View<any, any>> =
  | Deferred<ViewRef<ViewEntityName<V>> | null | undefined>
  | ViewRef<ViewEntityName<V>>
  | null
  | undefined;

type Snapshot = Readonly<{
  coverage: ReadonlyArray<readonly [EntityId, ReadonlySet<string>]>;
  data: unknown;
}>;
type ReadSnapshot = () => PromiseLike<Snapshot>;

// A mounted reader keeps its error stable for React to deliver to a boundary.
// Client-owned render failures also survive discarded initial render attempts.
const cacheReadError = (read: ReadSnapshot): ReadSnapshot => {
  let current: PromiseLike<Snapshot> | undefined;
  let failed = false;
  return () => {
    if (failed) {
      return current!;
    }
    const snapshot = read();
    if (current !== snapshot) {
      current = snapshot;
      if (!isFulfilledThenable(snapshot)) {
        Promise.resolve(snapshot).catch(() => {
          if (current === snapshot) {
            failed = true;
          }
        });
      }
    }
    return snapshot;
  };
};

const createReader = <V extends View<any, any>>(
  client: FateClient<any, any>,
  view: V,
  ref: ViewInput<V>,
  scope: ReadScope,
): ReadSnapshot => {
  if (ref == null) {
    const snapshot = fulfilledThenable({ coverage: [], data: ref });
    return () => snapshot;
  }

  let previous: { ref: ViewRef<string>; snapshot: PromiseLike<Snapshot> } | undefined;
  const readRef = (ref: ViewRef<string>): PromiseLike<Snapshot> => {
    // Parents can still render a deleted ref while they update. Keep the last
    // data and its subscriptions so a rollback can update the reader.
    if (
      previous &&
      previous.ref.__typename === ref.__typename &&
      previous.ref.id === ref.id &&
      client.isViewRefDeleted(previous.ref)
    ) {
      return previous.snapshot;
    }
    const snapshot = client.readViewForRender(view, ref, scope.current);
    if (isFulfilledThenable(snapshot) && previous?.snapshot !== snapshot) {
      previous = { ref, snapshot };
    }
    return snapshot;
  };

  if (!isDeferred(ref)) {
    return () => readRef(ref);
  }

  let pendingDeferred: PromiseLike<unknown> | undefined;
  let pendingSnapshot: PromiseLike<Snapshot>;
  let mergedSource: unknown;
  let mergedCoverage: Snapshot['coverage'] | undefined;
  let mergedSnapshot: PromiseLike<Snapshot>;
  const empty = fulfilledThenable({ coverage: [], data: null });
  const absent = fulfilledThenable({ coverage: [], data: undefined });
  return () => {
    const deferred = client.readDeferredForRender(ref, scope.current);
    const readResolved = (value: Awaited<typeof deferred>): PromiseLike<Snapshot> => {
      const resolved = value.data;
      if (resolved == null) {
        previous = undefined;
      }
      const source =
        resolved == null
          ? resolved === null
            ? empty
            : absent
          : readRef(client.ref(resolved.__typename, resolved.id, resolveView(view, resolved)));
      const sourceKey = isFulfilledThenable(source) ? source.value : source;
      if (sourceKey === mergedSource && sameCoverage(value.coverage, mergedCoverage)) {
        return mergedSnapshot;
      }
      mergedSource = sourceKey;
      mergedCoverage = value.coverage;
      const merge = (snapshot: Snapshot): Snapshot => ({
        coverage: combineCoverage([value, snapshot]),
        data: snapshot.data,
      });
      mergedSnapshot = isFulfilledThenable(source)
        ? fulfilledThenable(merge(source.value))
        : Promise.resolve(source).then(merge);
      return mergedSnapshot;
    };

    if (isFulfilledThenable(deferred)) {
      pendingDeferred = undefined;
      return readResolved(deferred.value);
    }
    if (pendingDeferred !== deferred) {
      pendingDeferred = deferred;
      pendingSnapshot = Promise.resolve(deferred).then(readResolved);
    }
    return pendingSnapshot;
  };
};

const samePaths = (paths: ReadonlySet<string>, previous: ReadonlySet<string>) =>
  paths.size === previous.size && [...paths].every((path) => previous.has(path));

const sameCoverage = (coverage: Snapshot['coverage'], previous: Snapshot['coverage'] | undefined) =>
  previous?.length === coverage.length &&
  coverage.every(
    ([id, paths], index) => id === previous[index][0] && samePaths(paths, previous[index][1]),
  );

const combineCoverage = (snapshots: ReadonlyArray<Snapshot>): Snapshot['coverage'] => {
  const coverage = new Map<EntityId, Set<string>>();
  for (const snapshot of snapshots) {
    for (const [id, paths] of snapshot.coverage) {
      const selected = coverage.get(id);
      if (selected) {
        for (const path of paths) {
          selected.add(path);
        }
      } else {
        coverage.set(id, new Set(paths));
      }
    }
  }
  return [...coverage];
};

const createArrayReader = <V extends View<any, any>>(
  client: FateClient<any, any>,
  view: V,
  refs: ReadonlyArray<ViewInput<V>>,
  scope: ReadScope,
): ReadSnapshot => {
  // A duplicate ref must share its reader, including pending deferred reads.
  const indexes = new Map<ViewInput<V>, number>();
  const readers: Array<ReadSnapshot> = [];
  const order = refs.map((ref) => {
    let index = indexes.get(ref);
    if (index === undefined) {
      index = readers.length;
      indexes.set(ref, index);
      readers.push(cacheReadError(createReader(client, view, ref, scope)));
    }
    return index;
  });
  let previous: ReadonlyArray<PromiseLike<Snapshot>> | undefined;
  let result: PromiseLike<Snapshot>;
  return () => {
    // Read every entry before suspending so missing selections fetch together.
    const current: Array<PromiseLike<Snapshot>> = [];
    let failed = false;
    let firstError: unknown;
    for (const read of readers) {
      try {
        current.push(read());
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
    if (failed) {
      // A synchronous error must not leave other entries' requests unhandled.
      for (const snapshot of current) {
        Promise.resolve(snapshot).catch(() => {});
      }
      throw firstError;
    }
    const cached = previous;
    if (cached && current.every((snapshot, index) => snapshot === cached[index])) {
      return result;
    }
    previous = current;
    const collect = (values: ReadonlyArray<Snapshot>) => {
      return {
        coverage: combineCoverage(values),
        data: order.map((index) => values[index].data),
      };
    };
    result = current.every(isFulfilledThenable)
      ? fulfilledThenable(collect(current.map(({ value }) => value)))
      : Promise.all(current).then(collect);
    return result;
  };
};

const createSubscribe =
  (client: FateClient<any, any>, getSnapshot: ReadSnapshot, batch: boolean) =>
  (onStoreChange: () => void) => {
    const subscriptions = new Map<
      EntityId,
      { paths: ReadonlySet<string>; unsubscribe: () => void }
    >();
    let disposed = false;
    let pending: PromiseLike<Snapshot> | undefined;
    let scheduled = false;
    const notify = () => {
      if (disposed) {
        return;
      }
      try {
        updateSubscriptions();
      } catch {
        // React reads snapshot errors so error boundaries can handle them.
      }
      onStoreChange();
    };
    const onChange = () => {
      if (!batch) {
        notify();
      } else if (!scheduled) {
        // A response can update many selected entities in the same turn. Read
        // the array once after those writes, rather than once per entity.
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          notify();
        });
      }
    };
    const updateSubscriptions = () => {
      const snapshot = getSnapshot();
      if (!isFulfilledThenable(snapshot)) {
        if (pending !== snapshot) {
          pending = snapshot;
          Promise.resolve(snapshot).then(
            () => {
              if (!disposed && pending === snapshot) {
                onChange();
              }
            },
            () => {
              if (!disposed && pending === snapshot) {
                onStoreChange();
              }
            },
          );
        }
        return;
      }
      pending = undefined;
      const nextIds = new Set<EntityId>();
      for (const [id, paths] of snapshot.value.coverage) {
        nextIds.add(id);
        const previous = subscriptions.get(id);
        if (!previous || !samePaths(paths, previous.paths)) {
          previous?.unsubscribe();
          subscriptions.set(id, {
            paths,
            unsubscribe: client.store.subscribe(id, paths, onChange),
          });
        }
      }
      for (const [id, { unsubscribe }] of subscriptions) {
        if (!nextIds.has(id)) {
          unsubscribe();
          subscriptions.delete(id);
        }
      }
    };
    updateSubscriptions();
    return () => {
      disposed = true;
      for (const { unsubscribe } of subscriptions.values()) {
        unsubscribe();
      }
      subscriptions.clear();
    };
  };

// The client shares initial failures because React can discard uncommitted
// hook state. A committed hook owns a weak scope so its errors disappear when
// the hook unmounts, without retaining speculative readers or input arrays.
const createReadScope = () => {
  let current: object | undefined;
  return {
    commit() {
      current ??= {};
    },
    get current() {
      return current;
    },
  };
};
type ReadScope = ReturnType<typeof createReadScope>;

export function useReadScope() {
  const [scope] = useState(createReadScope);
  useEffect(() => scope.commit(), [scope]);
  return scope;
}

const createDeferredReader = <T>(
  client: FateClient<any, any>,
  input: Deferred<T>,
  scope: ReadScope,
): ReadSnapshot => {
  let cached: { records: Array<unknown>; snapshot: PromiseLike<Snapshot> } | undefined;
  return cacheReadError(() => {
    if (cached && isFulfilledThenable(cached.snapshot)) {
      const { coverage } = cached.snapshot.value;
      if (coverage.every(([id], index) => client.store.read(id) === cached?.records[index])) {
        return cached.snapshot;
      }
    }
    const snapshot = client.readDeferredForRender(input, scope.current);
    cached = isFulfilledThenable(snapshot)
      ? { records: snapshot.value.coverage.map(([id]) => client.store.read(id)), snapshot }
      : undefined;
    return snapshot;
  });
};

export function useDeferredValueSnapshot<T>(input: T | Deferred<T>): T {
  const client = useFateClient();
  const hydrationReader = useHydrationReader(client);
  const scope = useReadScope();
  const getSnapshot = useMemo(() => {
    if (!isDeferred(input)) {
      const snapshot = fulfilledThenable({ coverage: [], data: input });
      return () => snapshot;
    }
    return createDeferredReader(client, input, scope);
  }, [client, input, scope]);
  const getServerSnapshot = useMemo(
    () =>
      hydrationReader && isDeferred(input)
        ? createDeferredReader(hydrationReader, input, scope)
        : getSnapshot,
    [getSnapshot, hydrationReader, input, scope],
  );
  return useSnapshot(client, getSnapshot, getServerSnapshot, true) as T;
}

export function useViewSnapshots<V extends View<any, any>>(
  view: V,
  refs: ReadonlyArray<ViewInput<V>>,
): ReadonlyArray<unknown> {
  const client = useFateClient();
  const hydrationReader = useHydrationReader(client);
  const scope = useReadScope();
  const [previousRefs, setPreviousRefs] = useState(refs);
  // Callers can construct arrays inline without rebuilding readers and subscriptions.
  const unchanged =
    refs.length === previousRefs.length && refs.every((ref, index) => ref === previousRefs[index]);
  const stableRefs = unchanged ? previousRefs : refs;
  if (!unchanged) {
    setPreviousRefs(refs);
  }
  const getSnapshot = useMemo(
    () => createArrayReader(client, view, stableRefs, scope),
    [client, view, stableRefs, scope],
  );
  const getServerSnapshot = useMemo(
    () =>
      hydrationReader ? createArrayReader(hydrationReader, view, stableRefs, scope) : getSnapshot,
    [getSnapshot, hydrationReader, view, stableRefs, scope],
  );
  return useSnapshot(client, getSnapshot, getServerSnapshot, true) as ReadonlyArray<unknown>;
}

export function useViewSnapshot<V extends View<any, any>>(
  view: V,
  ref: ViewInput<V>,
  explicitClient?: FateClient<any, any> | null,
): unknown {
  const client = useViewClient(explicitClient);
  const hydrationReader = useHydrationReader(client);
  const scope = useReadScope();
  const getSnapshot = useMemo(
    () => cacheReadError(createReader(client, view, ref, scope)),
    [client, view, ref, scope],
  );
  const getServerSnapshot = useMemo(
    () =>
      hydrationReader
        ? cacheReadError(createReader(hydrationReader, view, ref, scope))
        : getSnapshot,
    [getSnapshot, hydrationReader, view, ref, scope],
  );
  return useSnapshot(client, getSnapshot, getServerSnapshot, false);
}

const isPlainObject = (value: unknown): value is FateRecord => {
  if (!isRecord(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isSet = (value: unknown): value is ReadonlySet<unknown> =>
  isRecord(value) && Object.getPrototypeOf(value) === Set.prototype;

// View names on refs and connection metadata live under symbol keys, on
// records as well as on lists returned as arrays.
const sameTags = (
  a: FateRecord | ReadonlyArray<unknown>,
  b: FateRecord | ReadonlyArray<unknown>,
) => {
  const tags = Object.getOwnPropertySymbols(a);
  return (
    tags.length === Object.getOwnPropertySymbols(b).length &&
    tags.every(
      (tag) =>
        Object.hasOwn(b, tag) &&
        sameData(
          Object.getOwnPropertyDescriptor(a, tag)?.value,
          Object.getOwnPropertyDescriptor(b, tag)?.value,
        ),
    )
  );
};

/**
 * @internal Compares data read from two clients holding the same records.
 * Only arrays, plain objects and view-name sets are traversed; opaque values
 * such as dates are compared by identity.
 */
export const sameData = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      sameTags(a, b) &&
      a.every((value, index) => sameData(value, b[index]))
    );
  }
  if (isSet(a) || isSet(b)) {
    // Views that spread another view build a new set of names on every read.
    return isSet(a) && isSet(b) && a.size === b.size && [...a].every((value) => b.has(value));
  }
  if (!isPlainObject(a) || !isPlainObject(b) || !sameTags(a, b)) {
    return false;
  }
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]))
  );
};

// Once hydration ends, React compares the live snapshot with the one it
// hydrated. Keep the hydrated snapshot while the live data is the same, so
// components below don't re-render and lose dehydrated Suspense boundaries.
export const reuseHydratedSnapshot = <T>(
  getSnapshot: () => T,
  getServerSnapshot: () => T,
  same: (live: T, hydrated: T) => boolean,
) => {
  if (getSnapshot === getServerSnapshot) {
    return { getServerSnapshot, getSnapshot };
  }
  let hydrated: { value: T } | undefined;
  let live: { value: T } | undefined;
  return {
    getServerSnapshot: () => {
      const snapshot = getServerSnapshot();
      hydrated = { value: snapshot };
      return snapshot;
    },
    getSnapshot: () => {
      const snapshot = getSnapshot();
      if (!hydrated) {
        return snapshot;
      }
      if (!live || live.value !== snapshot) {
        live = { value: snapshot };
        if (!same(snapshot, hydrated.value)) {
          hydrated = undefined;
          return snapshot;
        }
      }
      return hydrated.value;
    },
  };
};

const sameSnapshot = (live: PromiseLike<Snapshot>, hydrated: PromiseLike<Snapshot>) =>
  isFulfilledThenable(live) &&
  isFulfilledThenable(hydrated) &&
  sameData(live.value.data, hydrated.value.data);

function useSnapshot(
  client: FateClient<any, any>,
  readSnapshot: ReadSnapshot,
  readServerSnapshot: ReadSnapshot,
  batch: boolean,
): unknown {
  const subscribe = useMemo(
    () => createSubscribe(client, readSnapshot, batch),
    [client, readSnapshot, batch],
  );
  const { getServerSnapshot, getSnapshot } = useMemo(
    () => reuseHydratedSnapshot(readSnapshot, readServerSnapshot, sameSnapshot),
    [readSnapshot, readServerSnapshot],
  );
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const input = useMemo(() => ({ reader: getSnapshot, snapshot: current }), [getSnapshot, current]);
  const deferred = useDeferredValue(input);
  const snapshot = use(deferred.reader === getSnapshot ? deferred.snapshot : current);
  return snapshot.data;
}
