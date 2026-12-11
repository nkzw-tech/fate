import type { FateClient as FateClientType } from '@nkzw/fate';
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import {
  createPersistence,
  type PersistenceOptions,
  type PersistenceStorage,
} from '@nkzw/fate/persistence';
import {
  Activity,
  type ReactNode,
  use,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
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

type Client = FateClientType<any, any>;

function createClientStore(create: () => Client, persist: boolean) {
  let live: Client | undefined;
  const ready = Promise.withResolvers<Client>();
  const listeners = new Set<() => void>();
  const getSnapshot = () => (persist ? live : (live ??= create()));
  return {
    dispose() {
      // Disposal can notify subscribers. Run it after React's commit.
      if (live?.persistence) {
        const session = live.persistence;
        queueMicrotask(() => session.dispose());
      }
    },
    getServerSnapshot: () => (persist ? (live ?? ready.promise) : getSnapshot()),
    getSnapshot,
    mount() {
      if (!persist || live) {
        return;
      }
      live = create();
      ready.resolve(live);
      for (const notify of listeners) {
        notify();
      }
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}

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

  const store = useMemo(
    () =>
      createClientStore(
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
        Boolean(persistenceKey),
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

  // Activity disconnects layout and passive effects while preserving the tree.
  // Insertion cleanup follows removal of the provider or replacement of its store.
  useInsertionEffect(() => () => store.dispose(), [store]);
  useLayoutEffect(() => store.mount(), [store]);
  const content = (
    <ClientContent key={JSON.stringify([userId, persistenceKey])} store={store}>
      {children}
    </ClientContent>
  );
  // A visible Activity lets React leave the server HTML in place until the
  // browser provider commits and its persistent client can hydrate the children.
  return persistence && userId ? <Activity mode="visible">{content}</Activity> : content;
}

function ClientContent({
  children,
  store,
}: {
  children: ReactNode;
  store: ReturnType<typeof createClientStore>;
}) {
  const snapshot = useSyncExternalStore<Client | Promise<Client> | undefined>(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  const fate = snapshot && 'then' in snapshot ? use(snapshot) : snapshot;
  // Close the old stream before its views release subscriptions using the new session cookie.
  useLayoutEffect(() => () => fate?.closeLiveSubscriptions(), [fate]);
  const content = useMemo(
    () => (fate ? <FateClient client={fate}>{children}</FateClient> : null),
    [children, fate],
  );
  // While replacement options commit, keep the last tree for this account
  // and scope so a new client does not remount forms or discard local state.
  const [previous, setPrevious] = useState(content);
  if (content && previous !== content) {
    setPrevious(content);
  }
  return content ?? previous;
}
