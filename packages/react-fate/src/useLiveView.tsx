import {
  type FieldResult,
  Deferred,
  isDeferred,
  View,
  ViewData,
  ViewEntity,
  ViewEntityName,
  ViewRef,
  ViewSelection,
} from '@nkzw/fate';
import { useEffect, useEffectEvent, useMemo } from 'react';
import { useFateClient } from './context.tsx';
import { useViewSnapshot, type ViewInput } from './useViewSnapshots.ts';

type ViewEntityWithTypename<V extends View<any, any>> = ViewEntity<V> & {
  __typename: ViewEntityName<V>;
};

/**
 * Resolves a reference against a view and subscribes to live server updates for
 * that selection.
 *
 * @example
 * const post = useLiveView(PostView, postRef);
 */
export function useLiveView<
  V extends View<any, any>,
  R extends ViewRef<ViewEntityName<V>> | null | undefined,
>(
  view: V,
  ref: Deferred<FieldResult<R>>,
): FieldResult<
  ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | Extract<R, null | undefined>
>;
export function useLiveView<
  V extends View<any, any>,
  R extends ViewRef<ViewEntityName<V>> | null | undefined,
>(
  view: V,
  ref: R,
): R extends null | undefined ? R : ViewData<ViewEntityWithTypename<V>, ViewSelection<V>>;
export function useLiveView<
  V extends View<any, any>,
  R extends Deferred<ViewRef<ViewEntityName<V>> | null | undefined> | null | undefined,
>(
  view: V,
  ref: R,
): R extends Deferred<infer Ref>
  ? ViewData<ViewEntityWithTypename<V>, ViewSelection<V>> | Extract<Ref, null | undefined>
  : R;
export function useLiveView<V extends View<any, any>>(view: V, ref: ViewInput<V>) {
  const client = useFateClient();
  const snapshot = useViewSnapshot(view, ref);
  const resolvedRef = isDeferred(ref) ? snapshot.resolvedRef : ref;
  // Deletion clears the client's ref cache while a mounted reader can still hold the old ref.
  const deferred = isDeferred(ref) ? ref : undefined;
  const liveRef = useMemo(
    () => client.liveViewRef(view, resolvedRef, deferred),
    [client, resolvedRef, view, deferred],
  );

  const subscribeLiveView = useEffectEvent(() => {
    if (liveRef === null) {
      return;
    }

    return client.subscribeLiveView(view, liveRef, deferred);
  });

  useEffect(() => subscribeLiveView(), [client, view, liveRef, deferred]);

  return snapshot.data;
}
