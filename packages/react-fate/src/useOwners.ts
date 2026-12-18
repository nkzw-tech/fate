import type { Entity, OwnerRelation, ViewRef } from '@nkzw/fate';
import { useMemo, useSyncExternalStore } from 'react';
import { useFateClient } from './context.tsx';

/** Observe incoming relationships in the cache, including missing targets. */
export function useOwners<T extends Entity, Name extends string>(
  targets: ViewRef<Name> | ReadonlyArray<ViewRef<Name>> | null,
  relation: OwnerRelation<T, NoInfer<Name>>,
) {
  const client = useFateClient();
  const reader = useMemo(
    () => client.observeOwners<T, Name>(targets, relation),
    [client, targets, relation],
  );
  return useSyncExternalStore(reader.subscribe, reader.getSnapshot, reader.getSnapshot);
}
