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
  useState,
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
 * Whether this component first rendered on the server or while React hydrated
 * server-rendered HTML, as opposed to during a client navigation.
 */
function useFullLoad() {
  const hydrating = useSyncExternalStore(subscribeNever, getClientRender, getHydrationRender);
  const [fullLoad] = useState(hydrating);
  return fullLoad;
}

/**
 * Hydrates the nearest fate client with a server snapshot on the server and on
 * a full page load, so `useRequest` reads it without fetching again. Each
 * snapshot is hydrated once per client, and data already in the client is
 * kept. On client navigations, the client is left as it is.
 */
export function FateHydrate({ children, snapshot }: FateHydrateProps) {
  const client = useFateClient();
  const fullLoad = useFullLoad();
  // On the server and while React hydrates, children read the original
  // snapshot, including boundaries that hydrate later. Client navigations
  // read the client.
  const [hydrationState] = useState(() => (fullLoad ? snapshot : undefined));

  if (typeof window === 'undefined') {
    // Each server render has its own client and no subscribers yet.
    hydrateOnce(client, snapshot);
  }

  useLayoutEffect(() => {
    // The client is still empty here: `VoidFateClient` restores saved data
    // after its children commit, and keeps hydrated data over it.
    if (hydrationState) {
      hydrateOnce(client, hydrationState);
    }
  }, [client, hydrationState]);

  return (
    <FateClient client={client} hydrationState={hydrationState}>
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

function NavigatedPage({
  children,
  fallback,
  missing,
  preview,
  record,
}: Pick<FatePageBaseProps, 'children' | 'fallback' | 'missing' | 'preview'> &
  Readonly<{ record: FatePageRecord }>) {
  return (
    <MissingBoundary
      // Start fresh when moving to another record, for example between profiles.
      key={record}
      missing={missing}
    >
      <Suspense
        fallback={
          fallback === undefined ? preview : <Suspense fallback={fallback}>{preview}</Suspense>
        }
      >
        {children(getFatePageMode('navigated', false))}
      </Suspense>
    </MissingBoundary>
  );
}

function FoundPage(
  props: FatePageBaseProps &
    Readonly<{ record?: FatePageRecord | null; snapshot: FateDehydratedState }>,
) {
  const fullLoad = useFullLoad();
  if (!fullLoad) {
    // A snapshot that arrives with a client navigation may be older than the
    // client's data, so the page reads and refreshes the client's data instead.
    return <NavigatedPage {...props} record={props.record ?? props.snapshot.id ?? ''} />;
  }
  return (
    <FateHydrate snapshot={props.snapshot}>
      {props.children(getFatePageMode('found', true))}
    </FateHydrate>
  );
}

/**
 * Renders a page from a server snapshot on a full page load, and from the
 * client's own data on client navigations.
 */
export function FatePage(props: FatePageProps) {
  const { available = true, missing, unavailable } = props;
  if (!available) {
    return unavailable;
  }

  switch (props.status) {
    case 'found':
      // A new snapshot means a new visit, which may be a client navigation.
      return <FoundPage {...props} key={props.snapshot.id} />;
    case 'missing':
      return missing;
    case 'unavailable':
      return unavailable;
    case 'navigated':
      return <NavigatedPage {...props} />;
  }
}
