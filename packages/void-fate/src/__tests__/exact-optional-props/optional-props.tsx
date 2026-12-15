/**
 * Apps that compile with `exactOptionalPropertyTypes` can't pass a value that
 * may be `undefined` to an optional prop or option declared as `prop?: T`, only
 * to one declared as `prop?: T | undefined` (TS2375). The common case is
 * `<VoidFateClient fetch={serverFetch}>`, where `serverFetch` is `undefined`
 * on the server so void-fate answers in-process.
 *
 * The `tsconfig.json` next to this file turns on `exactOptionalPropertyTypes`
 * for this folder only, and `vp check` type-checks it with that config. Each
 * line below passes a `T | undefined` value to one public optional prop or
 * option and carries `@ts-expect-error`, so the check passes while the types
 * reject `undefined`. Once a prop accepts `undefined`, its directive becomes
 * unused, `vp check` fails, and the directive should be removed.
 *
 * This file is never run; it only needs to type-check.
 */
import { createClient, createHTTPTransport, type FateDehydratedState } from '@nkzw/fate';
import type { Persistence, PersistenceStorage } from '@nkzw/fate/persistence';
import { FatePage, VoidFateClient, type VoidFatePersistenceOptions } from '../../react.tsx';

const maybe = <T,>(value: T): T | undefined => value;

declare const persistence: Persistence;
declare const storage: PersistenceStorage;
declare const snapshot: FateDehydratedState & { id: string };

// `VoidFateClient` props.
export function VoidFateClientOptionalProps() {
  return (
    <>
      {/* @ts-expect-error `fetch` rejects `undefined`. */}
      <VoidFateClient fetch={maybe(fetch)}>{null}</VoidFateClient>
      {/* @ts-expect-error `headers` rejects `undefined`. */}
      <VoidFateClient headers={maybe({})}>{null}</VoidFateClient>
      {/* @ts-expect-error `livePath` rejects `undefined`. */}
      <VoidFateClient livePath={maybe('/live')}>{null}</VoidFateClient>
      {/* @ts-expect-error `liveRetryMs` rejects `undefined`. */}
      <VoidFateClient liveRetryMs={maybe(1000)}>{null}</VoidFateClient>
      {/* @ts-expect-error `liveUrl` rejects `undefined`. */}
      <VoidFateClient liveUrl={maybe('/live')}>{null}</VoidFateClient>
      {/* @ts-expect-error `onFieldError` rejects `undefined`. */}
      <VoidFateClient onFieldError={maybe(() => {})}>{null}</VoidFateClient>
      {/* @ts-expect-error `onLiveError` rejects `undefined`. */}
      <VoidFateClient onLiveError={maybe(() => {})}>{null}</VoidFateClient>
      {/* @ts-expect-error `origin` rejects `undefined`. */}
      <VoidFateClient origin={maybe('https://example.com')}>{null}</VoidFateClient>
      {/* @ts-expect-error `persistence` rejects `undefined`. */}
      <VoidFateClient persistence={maybe(true)}>{null}</VoidFateClient>
      {/* @ts-expect-error `rpcPath` rejects `undefined`. */}
      <VoidFateClient rpcPath={maybe('/rpc')}>{null}</VoidFateClient>
      {/* @ts-expect-error `url` rejects `undefined`. */}
      <VoidFateClient url={maybe('/rpc')}>{null}</VoidFateClient>
      {/* @ts-expect-error `userId` rejects `undefined`. */}
      <VoidFateClient userId={maybe('user')}>{null}</VoidFateClient>
    </>
  );
}

// `VoidFateClient`'s `persistence` options. All but `key`, `name` and `storage`
// come from `PersistenceOptions` in `@nkzw/fate/persistence`, and `clientState`
// is its `ClientStatePersistenceOptions`; `VoidFateClient` forwards them all to
// `createPersistence` unchanged.
export const voidFatePersistenceOptions: ReadonlyArray<VoidFatePersistenceOptions> = [
  // @ts-expect-error `clientState` rejects `undefined`.
  { clientState: maybe({}) },
  // @ts-expect-error `key` rejects `undefined`.
  { key: maybe('key') },
  // @ts-expect-error `maxAge` rejects `undefined`.
  { maxAge: maybe(1000) },
  // @ts-expect-error `maxBytes` rejects `undefined`.
  { maxBytes: maybe(1000) },
  // @ts-expect-error `mutationMaxAge` rejects `undefined`.
  { mutationMaxAge: maybe(1000) },
  // @ts-expect-error `name` rejects `undefined`.
  { name: maybe('void-fate') },
  // @ts-expect-error `online` rejects `undefined`.
  { online: maybe(() => true) },
  // @ts-expect-error `retryDelay` rejects `undefined`.
  { retryDelay: maybe(1000) },
  // @ts-expect-error `storage` rejects `undefined`.
  { storage: maybe(storage) },
  // @ts-expect-error `clientState.legacyScope` rejects `undefined`.
  { clientState: { legacyScope: maybe('scope') } },
  // @ts-expect-error `clientState.limits` rejects `undefined`.
  { clientState: { limits: maybe({}) } },
  // @ts-expect-error `clientState.maxBytes` rejects `undefined`.
  { clientState: { maxBytes: maybe(1000) } },
  // @ts-expect-error `clientState.migrations` rejects `undefined`.
  { clientState: { migrations: maybe({}) } },
  // @ts-expect-error `clientState.version` rejects `undefined`.
  { clientState: { version: maybe(1) } },
  // @ts-expect-error `clientState.limits.maxCollectionLength` rejects `undefined`.
  { clientState: { limits: { maxCollectionLength: maybe(1000) } } },
  // @ts-expect-error `clientState.limits.maxNodes` rejects `undefined`.
  { clientState: { limits: { maxNodes: maybe(1000) } } },
  // @ts-expect-error `clientState.limits.maxStringLength` rejects `undefined`.
  { clientState: { limits: { maxStringLength: maybe(1000) } } },
];

// `FatePage` props.
const page = { missing: null, preview: null, unavailable: null };
export function FatePageOptionalProps() {
  return (
    <>
      {/* @ts-expect-error `available` rejects `undefined`. */}
      <FatePage {...page} available={maybe(true)} status="missing">
        {() => null}
      </FatePage>
      {/* @ts-expect-error `record` rejects `undefined` on a `found` page. */}
      <FatePage {...page} record={maybe('id')} snapshot={snapshot} status="found">
        {() => null}
      </FatePage>
      {/* @ts-expect-error `snapshot` rejects `undefined` on a `navigated` page. */}
      <FatePage {...page} record="id" snapshot={maybe(snapshot)} status="navigated">
        {() => null}
      </FatePage>
      {/* @ts-expect-error `record` rejects `undefined` on a `missing` page. */}
      <FatePage {...page} record={maybe('id')} status="missing">
        {() => null}
      </FatePage>
      {/* @ts-expect-error `snapshot` rejects `undefined` on a `missing` page. */}
      <FatePage {...page} snapshot={maybe(snapshot)} status="missing">
        {() => null}
      </FatePage>
    </>
  );
}

// `@nkzw/fate` options the generated void client forwards these props to unchanged.
export const fateClientOptions = [
  // @ts-expect-error `createClient`'s `onFieldError` rejects `undefined`.
  createClient({ onFieldError: maybe(() => {}) }),
  // @ts-expect-error `createClient`'s `onLiveError` rejects `undefined`.
  createClient({ onLiveError: maybe(() => {}) }),
  // @ts-expect-error `createClient`'s `persistence` rejects `undefined`.
  createClient({ persistence: maybe(persistence) }),
  // @ts-expect-error `createHTTPTransport`'s `headers` rejects `undefined`.
  createHTTPTransport({ headers: maybe({}), url: '/rpc' }),
  // @ts-expect-error `createHTTPTransport`'s `liveRetryMs` rejects `undefined`.
  createHTTPTransport({ liveRetryMs: maybe(1000), url: '/rpc' }),
];
