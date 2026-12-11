import type { FateClient as FateClientType } from '@nkzw/fate';
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import {
  createPersistence,
  type PersistenceOptions,
  type PersistenceStorage,
} from '@nkzw/fate/persistence';
import { type ReactNode, useEffect, useLayoutEffect, useMemo } from 'react';
import { FateClient } from 'react-fate';
import { createFateClient as createGeneratedFateClient } from 'react-fate/client';
import { getVoidFatePersistenceKey } from './persistence.ts';

export { getVoidFatePersistenceKey } from './persistence.ts';

export type VoidFatePersistenceOptions = Omit<PersistenceOptions, 'key' | 'storage'> &
  Readonly<{
    /**
     * Keeps each user's saved data and queued mutations apart. Defaults to
     * `getVoidFatePersistenceKey(userId)`, and must match the server's receipt scope.
     */
    key?: string;
    /** The IndexedDB database name. Defaults to `void-fate`. Ignored when `storage` is set. */
    name?: string;
    /** Storage for saved data. Defaults to IndexedDB. */
    storage?: PersistenceStorage;
  }>;

export type VoidFateClientProps = {
  children: ReactNode;
  fetch?: typeof fetch;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  livePath?: string;
  liveRetryMs?: number;
  liveUrl?: string | URL;
  onLiveError?: (error: unknown) => void;
  origin?: string | URL;
  /**
   * Saves loaded data and queued mutations for the signed-in user in the browser.
   * Requires `userId`, and a server configured with `createVoidMutationIdempotency`.
   * Pass stable values for `clientState`, `online` and `storage`: a new object or
   * function on each render creates a new client.
   */
  persistence?: boolean | VoidFatePersistenceOptions;
  rpcPath?: string;
  url?: string | URL;
  userId?: null | string;
};

type CreateVoidFateClientOptions = Omit<VoidFateClientProps, 'children' | 'persistence'> & {
  persistence?: ReturnType<typeof createPersistence>;
};

// oxlint-disable-next-line quality/no-chained-type-assertions -- The Vite plugin replaces the uncallable placeholder with the generated client factory.
const createVoidFateClient = createGeneratedFateClient as unknown as (
  options?: CreateVoidFateClientOptions,
) => FateClientType<any, any>;

// Strict Mode renders twice before committing. In the browser, reusing the last
// client created with the same options keeps a discarded render from starting
// its own persistence session. Servers render many requests and never commit,
// so each server render gets its own client.
let lastClient:
  | Readonly<{ client: FateClientType<any, any>; dependencies: ReadonlyArray<unknown> }>
  | undefined;

const getClient = (
  dependencies: ReadonlyArray<unknown>,
  create: () => FateClientType<any, any>,
) => {
  if (typeof window === 'undefined') {
    return create();
  }
  if (
    lastClient?.dependencies.length !== dependencies.length ||
    lastClient.dependencies.some((value, index) => !Object.is(value, dependencies[index]))
  ) {
    lastClient = { client: create(), dependencies };
  }
  return lastClient.client;
};

const mounted = new Map<FateClientType<any, any>, number>();

// Dispose of a persistence session once no mounted provider uses its client.
// Waiting a task lets React remount the same client in Strict Mode.
const retain = (client: FateClientType<any, any>) => {
  mounted.set(client, (mounted.get(client) ?? 0) + 1);
  return () => {
    const count = mounted.get(client)! - 1;
    if (count > 0) {
      mounted.set(client, count);
      return;
    }
    mounted.delete(client);
    setTimeout(() => {
      if (!mounted.has(client)) {
        if (lastClient?.client === client) {
          lastClient = undefined;
        }
        client.persistence?.dispose();
      }
    });
  };
};

export function VoidFateClient({
  children,
  fetch,
  headers,
  livePath,
  liveRetryMs,
  liveUrl,
  onLiveError,
  origin,
  persistence,
  rpcPath,
  url,
  userId,
}: VoidFateClientProps) {
  const {
    clientState,
    key,
    maxAge,
    maxBytes,
    mutationMaxAge,
    name,
    online,
    retryDelay,
    storage,
  }: VoidFatePersistenceOptions = typeof persistence === 'object' ? persistence : {};
  const persistenceKey =
    persistence &&
    userId &&
    typeof window !== 'undefined' &&
    (storage || typeof indexedDB !== 'undefined')
      ? (key ?? getVoidFatePersistenceKey(userId))
      : undefined;

  const fate = useMemo(
    () =>
      getClient(
        [
          clientState,
          fetch,
          headers,
          livePath,
          liveRetryMs,
          liveUrl,
          maxAge,
          maxBytes,
          mutationMaxAge,
          name,
          onLiveError,
          online,
          origin,
          persistenceKey,
          retryDelay,
          rpcPath,
          storage,
          url,
          userId,
        ],
        () =>
          createVoidFateClient({
            fetch,
            headers,
            livePath,
            liveRetryMs,
            liveUrl,
            onLiveError,
            origin,
            persistence: persistenceKey
              ? createPersistence({
                  clientState,
                  key: persistenceKey,
                  maxAge,
                  maxBytes,
                  mutationMaxAge,
                  online,
                  retryDelay,
                  storage: storage ?? createIndexedDBStorage({ name: name ?? 'void-fate' }),
                })
              : undefined,
            rpcPath,
            url,
            userId,
          }),
      ),
    [
      clientState,
      fetch,
      headers,
      livePath,
      liveRetryMs,
      liveUrl,
      maxAge,
      maxBytes,
      mutationMaxAge,
      name,
      onLiveError,
      online,
      origin,
      persistenceKey,
      retryDelay,
      rpcPath,
      storage,
      url,
      userId,
    ],
  );

  // Close the old stream before its views release subscriptions using the new session cookie.
  useLayoutEffect(() => () => fate.closeLiveSubscriptions(), [fate]);
  useEffect(() => retain(fate), [fate]);

  return (
    <FateClient client={fate} key={userId ?? undefined}>
      {children}
    </FateClient>
  );
}
