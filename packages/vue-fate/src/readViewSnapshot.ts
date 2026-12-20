import {
  type Deferred,
  type EntityId,
  type FateClient,
  type FieldResult,
  type View,
  type ViewEntityName,
  type ViewRef,
  isDeferred,
  resolveView,
} from '@nkzw/fate';
import { fulfilledThenable, isFulfilledThenable } from './thenable.ts';

export type Snapshot = {
  coverage: ReadonlyArray<readonly [EntityId, ReadonlySet<string>]>;
  data: unknown;
  resolvedRef?: ViewRef<string>;
};

type Ref<V extends View<any, any>> = ViewRef<ViewEntityName<V>> | null | undefined;

export function readViewSnapshot<V extends View<any, any>>(
  client: FateClient<any, any>,
  view: V,
  ref: Ref<V> | Deferred<Ref<V> | FieldResult<Ref<V>>>,
  previous?: Snapshot,
  onCoverage?: (coverage: Snapshot['coverage']) => void,
): PromiseLike<Snapshot> {
  if (ref == null) {
    return fulfilledThenable({ coverage: [], data: ref });
  }
  // A parent may still render a deleted ref. Keep its last data and coverage
  // until the parent removes it or a rollback restores the record.
  if (previous && client.isViewRefDeleted(ref)) {
    return fulfilledThenable(previous);
  }
  if (!isDeferred(ref)) {
    return client.readView(view, ref);
  }
  const deferred = client.readDeferred(ref);
  const readResolved = ({ coverage, data }: Awaited<typeof deferred>): PromiseLike<Snapshot> => {
    onCoverage?.(coverage);
    const result = data && 'ok' in data ? data : undefined;
    const resolved = data && 'ok' in data ? (data.ok ? data.value : null) : data;
    if (resolved == null) {
      return fulfilledThenable({ coverage, data });
    }
    const last = previous?.resolvedRef;
    if (
      last &&
      last.id === resolved.id &&
      last.__typename === resolved.__typename &&
      client.isViewRefDeleted(last)
    ) {
      return fulfilledThenable(previous);
    }
    const resolvedRef = client.ref(resolved.__typename, resolved.id, resolveView(view, resolved));
    const snapshot = client.readView(view, resolvedRef);
    const merge = (snapshot: Snapshot): Snapshot => ({
      coverage: [...coverage, ...snapshot.coverage],
      data: result ? { ok: true, value: snapshot.data } : snapshot.data,
      resolvedRef,
    });
    return isFulfilledThenable(snapshot)
      ? fulfilledThenable(merge(snapshot.value))
      : Promise.resolve(snapshot).then(merge);
  };
  return isFulfilledThenable(deferred)
    ? readResolved(deferred.value)
    : Promise.resolve(deferred).then(readResolved);
}
