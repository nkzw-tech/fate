import type { FateClient as FateClientType, FateDehydratedState } from '@nkzw/fate';
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import {
  createPersistence,
  type PersistenceOptions,
  type PersistenceStorage,
} from '@nkzw/fate/persistence';
import {
  Component,
  type ReactNode,
  Suspense,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { FateClient, useFateClient } from 'react-fate';
import { createFateClient as createGeneratedFateClient } from 'react-fate/client';
import { type FatePageMode, getFatePageMode, hydrateOnce, isFateNotFoundError } from './page.ts';
import { getVoidFatePersistenceKey } from './persistence.ts';

export {
  type FatePageMode,
  type FatePageStatus,
  getFatePageMode,
  isFateNotFoundError,
  orMissing,
} from './page.ts';
export { getVoidFatePersistenceKey } from './persistence.ts';

export type VoidFatePersistenceOptions = Omit<
  PersistenceOptions,
  'autoConnect' | 'key' | 'storage'
> &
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
              autoConnect: false,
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

  useLayoutEffect(() => {
    fate.persistence?.setConnected?.(true);
    return () => {
      fate.closeLiveSubscriptions();
      fate.persistence?.setConnected?.(false);
    };
  }, [fate]);

  return (
    <FateClient client={fate} key={JSON.stringify([userId, persistenceKey])}>
      {children}
    </FateClient>
  );
}

export type FateHydrateProps = Readonly<{
  children: ReactNode;
  /** A snapshot from `prefetch`. */
  snapshot: FateDehydratedState;
}>;

const subscribeNever = () => () => {};
const getClientRender = () => false;
const getHydrationRender = () => true;

/**
 * Hydrates the nearest fate client with a server snapshot and renders
 * `children`, so `useRequest` reads the snapshot without fetching again. Each
 * snapshot is hydrated once per client, and its fields replace cached ones
 * unless the browser wrote them after the snapshot was created.
 */
export function FateHydrate({ children, snapshot }: FateHydrateProps) {
  const client = useFateClient();
  // True on the server and while React hydrates server-rendered HTML.
  const hydrating = useSyncExternalStore(subscribeNever, getClientRender, getHydrationRender);

  if (typeof window === 'undefined') {
    // Each server render has its own client and no subscribers yet.
    hydrateOnce(client, snapshot);
  } else if (!hydrating) {
    // On client navigations, children need the data in this render to avoid
    // fetching it again. Subscribers hear about it after the render.
    hydrateOnce(client, snapshot, queueMicrotask);
  }

  useLayoutEffect(() => {
    // While React hydrates, children read the snapshot through `hydrationState`.
    // Merge it into the client once the tree commits.
    hydrateOnce(client, snapshot);
  }, [client, snapshot]);

  return (
    <FateClient client={client} hydrationState={snapshot}>
      {children}
    </FateClient>
  );
}

type MissingBoundaryProps = Readonly<{ children: ReactNode; missing: ReactNode }>;

type MissingBoundaryState = Readonly<{ error: unknown }>;

class MissingBoundary extends Component<MissingBoundaryProps, MissingBoundaryState> {
  override state: MissingBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): MissingBoundaryState {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (error == null) {
      return this.props.children;
    }
    if (isFateNotFoundError(error)) {
      return this.props.missing;
    }
    throw error;
  }
}

type FatePageBaseProps = Readonly<{
  /**
   * Whether the page can be shown, for example while signed in. When `false`,
   * `unavailable` is shown. Defaults to `true`.
   */
  available?: boolean;
  /** Renders the page with the request mode to pass to `useRequest`. */
  children: (mode: FatePageMode) => ReactNode;
  /** Shown while `preview` suspends. Without it, the nearest `Suspense` boundary is used. */
  fallback?: ReactNode;
  /** Shown when the record doesn't exist. */
  missing: ReactNode;
  /** Shown while a client navigation loads, usually drawn from cached data. */
  preview: ReactNode;
  /** Shown when the page can't be shown, for example while signed out. */
  unavailable: ReactNode;
}>;

type FatePageRecord = string | number;

export type FatePageProps = FatePageBaseProps &
  (
    | Readonly<{
        record?: FatePageRecord | null;
        /** A snapshot from `prefetch`. */
        snapshot: FateDehydratedState;
        status: 'found';
      }>
    | Readonly<{
        /**
         * Identifies the record the page shows. When it changes, the page
         * starts fresh, for example when moving between profiles.
         */
        record: FatePageRecord;
        snapshot?: FateDehydratedState | null;
        status: 'navigated';
      }>
    | Readonly<{
        record?: FatePageRecord | null;
        snapshot?: FateDehydratedState | null;
        status: 'missing' | 'unavailable';
      }>
  );

/**
 * Renders a page that is server-rendered from a snapshot on the first load and
 * fetches its own data on client navigations.
 */
export function FatePage(props: FatePageProps) {
  const { available = true, children, fallback, missing, preview, unavailable } = props;
  // A later page prefetch may let client navigations pick `cache-first` too.
  const mode = getFatePageMode(props.status);
  if (!available) {
    return unavailable;
  }

  switch (props.status) {
    case 'found':
      return <FateHydrate snapshot={props.snapshot}>{children(mode)}</FateHydrate>;
    case 'missing':
      return missing;
    case 'unavailable':
      return unavailable;
    case 'navigated':
      return (
        <MissingBoundary
          // Start fresh when moving to another record, for example between profiles.
          key={props.record}
          missing={missing}
        >
          <Suspense
            fallback={
              fallback === undefined ? preview : <Suspense fallback={fallback}>{preview}</Suspense>
            }
          >
            {children(mode)}
          </Suspense>
        </MissingBoundary>
      );
  }
}
