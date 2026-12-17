// Each `@ts-expect-error` marks a public optional property that still rejects
// an explicit `undefined` under `exactOptionalPropertyTypes`.
// oxlint-disable workspaces/no-absolute-imports -- Check the declarations that consumers import.
import type { IndexedDBStorageOptions } from '@nkzw/fate-indexeddb';
import type { VoidFatePrefetchOptions, VoidMutationIdempotencyOptions } from 'void-fate/server';
// oxlint-enable workspaces/no-absolute-imports

type IdempotencyOptions = Partial<VoidMutationIdempotencyOptions<unknown>>;

// `createVoidMutationIdempotency(options)` and `createVoidIdempotencyStore(options)`.
export const idempotencyOptions: ReadonlyArray<IdempotencyOptions> = [
  // @ts-expect-error Remove this directive once fixed: VoidMutationIdempotencyOptions.allowLegacyIdentities rejects undefined.
  { allowLegacyIdentities: undefined },
  // @ts-expect-error Remove this directive once fixed: VoidMutationIdempotencyOptions.maxAge rejects undefined.
  { maxAge: undefined },
  // @ts-expect-error Remove this directive once fixed: VoidIdempotencyStoreOptions.claimTimeout rejects undefined.
  { claimTimeout: undefined },
  // @ts-expect-error Remove this directive once fixed: VoidIdempotencyStoreOptions.pruneProbability rejects undefined.
  { pruneProbability: undefined },
  // @ts-expect-error Remove this directive once fixed: VoidIdempotencyStoreOptions.transactionContext rejects undefined.
  { transactionContext: undefined },
];

// `createIndexedDBStorage(options)`.
export const indexedDBOptions: ReadonlyArray<IndexedDBStorageOptions> = [
  // @ts-expect-error Remove this directive once fixed: IndexedDBStorageOptions.name rejects undefined.
  { name: undefined },
];

// Control: these optional properties already accept `undefined`.
export const passing = [
  {
    clientMutations: undefined,
    clientSchema: undefined,
    fetch: undefined,
    headers: undefined,
  } satisfies VoidFatePrefetchOptions,
];
