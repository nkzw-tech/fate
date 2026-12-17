// oxlint-disable workspaces/no-absolute-imports -- Check the declarations that consumers import.
import type { IndexedDBStorageOptions } from '@nkzw/fate-indexeddb';
import type { VoidFatePrefetchOptions, VoidMutationIdempotencyOptions } from 'void-fate/server';
// oxlint-enable workspaces/no-absolute-imports

type IdempotencyOptions = Partial<VoidMutationIdempotencyOptions<unknown>>;

export const idempotencyOptions: IdempotencyOptions = {
  allowLegacyIdentities: undefined,
  claimTimeout: undefined,
  maxAge: undefined,
  pruneProbability: undefined,
  transactionContext: undefined,
};
export const indexedDBOptions: IndexedDBStorageOptions = { name: undefined };
export const prefetchOptions: VoidFatePrefetchOptions = {
  clientMutations: undefined,
  clientSchema: undefined,
  fetch: undefined,
  headers: undefined,
};
