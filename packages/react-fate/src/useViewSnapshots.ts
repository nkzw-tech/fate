import {
  type FieldResult,
  type Deferred,
  type EntityId,
  type FateClient,
  isDeferred,
  resolveView,
  type View,
  type ViewEntityName,
  type ViewRef,
} from '@nkzw/fate';
import { use, useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useFateClient, useHydrationReader, useViewClient } from './context.tsx';
import { fulfilledThenable, isFulfilledThenable } from './thenable.ts';

export type ViewInput<V extends View<any, any>> =
  | Deferred<
      | ViewRef<ViewEntityName<V>>
      | FieldResult<ViewRef<ViewEntityName<V>> | null | undefined>
      | null
      | undefined
    >
  | ViewRef<ViewEntityName<V>>
  | null
  | undefined;

type Snapshot = Readonly<{
  coverage: ReadonlyArray<readonly [EntityId, ReadonlySet<string>]>;
  data: unknown;
  resolvedRef?: ViewRef<string> | null;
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
      const data = value.data;
      const result = data && 'ok' in data ? data : undefined;
      const resolved = data && 'ok' in data ? (data.ok ? data.value : null) : data;
      if (resolved == null) {
        previous = undefined;
      }
      const source =
        resolved == null
          ? resolved === null
            ? empty
            : absent
          : readRef(client.ref(resolved.__typename, resolved.id, resolveView(view, resolved)));
      const sourceKey =
        result && !result.ok
          ? result.errors[0]
          : isFulfilledThenable(source)
            ? source.value
            : source;
      if (sourceKey === mergedSource && sameCoverage(value.coverage, mergedCoverage)) {
        return mergedSnapshot;
      }
      mergedSource = sourceKey;
      mergedCoverage = value.coverage;
      const merge = (snapshot: Snapshot): Snapshot => ({
        coverage: combineCoverage([value, snapshot]),
        data: result ? (result.ok ? { ok: true, value: snapshot.data } : result) : snapshot.data,
        resolvedRef: resolved,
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
  if (snapshots.length === 1) {
    return snapshots[0].coverage;
  }
  const coverage = new Map<EntityId, ReadonlySet<string>>();
  let merged: Map<EntityId, Set<string>> | undefined;
  for (const snapshot of snapshots) {
    for (const [id, paths] of snapshot.coverage) {
      const selected = coverage.get(id);
      if (!selected) {
        coverage.set(id, paths);
      } else if (selected !== paths) {
        let fields: Set<string> | undefined;
        for (const path of paths) {
          if (selected.has(path)) {
            continue;
          }
          fields ??= merged?.get(id);
          if (!fields) {
            fields = new Set(selected);
            (merged ??= new Map()).set(id, fields);
            coverage.set(id, fields);
          }
          fields.add(path);
        }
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
    let pending: PromiseLike<Snapshot> | undefined;
    const fields = client.store.observeFields(() => {
      try {
        updateSubscriptions();
      } catch {
        // React reads snapshot errors so error boundaries can handle them.
      }
      onStoreChange();
    }, batch);
    const updateSubscriptions = () => {
      const snapshot = getSnapshot();
      if (!isFulfilledThenable(snapshot)) {
        if (pending !== snapshot) {
          pending = snapshot;
          Promise.resolve(snapshot).then(
            () => {
              if (pending === snapshot) {
                fields.changed();
              }
            },
            () => {
              if (pending === snapshot) {
                onStoreChange();
              }
            },
          );
        }
        return;
      }
      pending = undefined;
      fields.update(snapshot.value.coverage);
    };
    updateSubscriptions();
    return () => {
      pending = undefined;
      fields.dispose();
    };
  };

// The client shares initial failures because React can discard uncommitted
// hook state. A committed hook owns a weak scope so its errors disappear when
// the hook unmounts, without retaining speculative readers or input arrays.
class ReadScope {
  current?: object;
  version = 0;

  commit(reconnect: boolean) {
    this.current ??= {};
    if (!reconnect) {
      this.version++;
    }
  }
}

type ReadInput = ViewRef<string> | Deferred<unknown> | null | undefined;

function canReconnect(
  client: FateClient<any, any>,
  input: ReadInput | ReadonlyArray<ReadInput>,
  view?: View<any, any>,
) {
  if (input == null) {
    return true;
  }
  // Deferred inputs must first resolve their owner, which could have changed.
  if (!view || isDeferred(input)) {
    return false;
  }
  if ('__typename' in input) {
    return client.hasCachedView(view, input);
  }
  for (const ref of input) {
    if (ref && (isDeferred(ref) || !client.hasCachedView(view, ref))) {
      return false;
    }
  }
  return true;
}

function useReadScope(
  client: FateClient<any, any>,
  input: ReadInput | ReadonlyArray<ReadInput>,
  view?: View<any, any>,
) {
  const [scope] = useState(() => new ReadScope());
  const rendered = client.store.collectionCount;
  useEffect(() => {
    scope.commit(rendered === client.store.collectionCount || canReconnect(client, input, view));
  }, [client, input, rendered, scope, view]);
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
  const scope = useReadScope(client, isDeferred(input) ? input : undefined);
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
  return useSnapshot(scope, client, hydrationReader, getSnapshot, getServerSnapshot, true)
    .data as T;
}

export function useViewSnapshots<V extends View<any, any>>(
  view: V,
  refs: ReadonlyArray<ViewInput<V>>,
): ReadonlyArray<unknown> {
  const client = useFateClient();
  const hydrationReader = useHydrationReader(client);
  const [previousRefs, setPreviousRefs] = useState(refs);
  // Callers can construct arrays inline without rebuilding readers and subscriptions.
  const unchanged =
    refs.length === previousRefs.length && refs.every((ref, index) => ref === previousRefs[index]);
  const stableRefs = unchanged ? previousRefs : refs;
  const scope = useReadScope(client, stableRefs, view);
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
  return useSnapshot(scope, client, hydrationReader, getSnapshot, getServerSnapshot, true)
    .data as ReadonlyArray<unknown>;
}

export function useViewSnapshot<V extends View<any, any>>(
  view: V,
  ref: ViewInput<V>,
  explicitClient?: FateClient<any, any> | null,
): Snapshot {
  const client = useViewClient(explicitClient);
  const hydrationReader = useHydrationReader(client);
  const scope = useReadScope(client, ref, view);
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
  return useSnapshot(scope, client, hydrationReader, getSnapshot, getServerSnapshot, false);
}

// Writes to unselected fields can give the live reader a new thenable.
// Keep the server snapshot until the selected inputs actually change.
function hydrationSnapshots(
  client: FateClient<any, any>,
  reader: FateClient<any, any> | null,
  read: ReadSnapshot,
  readServer: ReadSnapshot,
) {
  if (!reader || read === readServer) {
    return { getServerSnapshot: readServer, getSnapshot: read };
  }
  let server: PromiseLike<Snapshot> | undefined;
  let matched: PromiseLike<Snapshot> | undefined;
  return {
    getServerSnapshot() {
      server = readServer();
      return server;
    },
    getSnapshot() {
      const live = read();
      if (server && live === matched) {
        return server;
      }
      if (
        server &&
        !matched &&
        isFulfilledThenable(server) &&
        !isFulfilledThenable(live) &&
        client.persistence?.getSnapshot().status === 'restoring'
      ) {
        return server;
      }
      if (
        server &&
        isFulfilledThenable(server) &&
        isFulfilledThenable(live) &&
        sameCoverage(live.value.coverage, server.value.coverage) &&
        server.value.coverage.every(([id, paths]) =>
          client.store.matchesViewInputs(reader.store, id, paths),
        )
      ) {
        matched = live;
        return server;
      }
      server = matched = undefined;
      return live;
    },
  };
}

function useSnapshot(
  scope: ReadScope,
  client: FateClient<any, any>,
  hydrationReader: FateClient<any, any> | null,
  read: ReadSnapshot,
  readServer: ReadSnapshot,
  batch: boolean,
): Snapshot {
  const { getServerSnapshot, getSnapshot } = useMemo(
    () => hydrationSnapshots(client, hydrationReader, read, readServer),
    [client, hydrationReader, read, readServer],
  );
  // Follow the live read even while React displays the server snapshot.
  // When restoration settles, recheck any writes made while it was pending.
  // Activity may reconnect old subscriptions before the parent request renders.
  // If GC invalidated the view, render first so old refs don't start by-id fetches.
  const version = scope.version;
  const store = useMemo(() => {
    const subscribe = createSubscribe(client, read, batch);
    let input: { reader: ReadSnapshot; snapshot: PromiseLike<Snapshot> } | undefined;
    const snapshot = (value: PromiseLike<Snapshot>) => {
      if (input?.snapshot !== value) {
        input = { reader: getSnapshot, snapshot: value };
      }
      return input;
    };
    return {
      getServerSnapshot: () => snapshot(getServerSnapshot()),
      getSnapshot: () => (version === scope.version ? snapshot(getSnapshot()) : null),
      subscribe: (notify: () => void) => (version === scope.version ? subscribe(notify) : () => {}),
    };
  }, [client, read, batch, getSnapshot, getServerSnapshot, version, scope]);
  const input = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot)!;
  const deferred = useDeferredValue(input);
  return use(deferred.reader === getSnapshot ? deferred.snapshot : input.snapshot);
}
