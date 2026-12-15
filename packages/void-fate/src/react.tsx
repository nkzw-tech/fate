import type {
  CheckedRequest,
  Request,
  RequestOptions,
  RequestResult,
  FateClient as FateClientType,
  FateDehydratedState,
} from '@nkzw/fate';
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import {
  createPersistence,
  type PersistenceOptions,
  type PersistenceStorage,
} from '@nkzw/fate/persistence';
import { useRouter } from '@void/react';
import {
  Component,
  type ReactNode,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { FateClient, useFateClient, useRequest } from 'react-fate';
import { createFateClient as createGeneratedFateClient } from 'react-fate/client';
import { registerPageClient, requestsFor } from './page-prefetch.ts';
import {
  type FatePageMode,
  type FatePageStatus,
  getFatePageMode,
  hydrateOnce,
  isFateNotFoundError,
  type VoidFateSnapshot,
} from './page.ts';
import { getVoidFatePersistenceKey } from './persistence.ts';
import type { PageRoots } from './prefetch-context.ts';

export type { FatePageMode, FatePageStatus, VoidFateSnapshot } from './page.ts';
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
  onFieldError?: (error: import('@nkzw/fate').FieldError) => void;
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

const sessionKeyPart = (value?: string | null) =>
  value == null ? '-' : `${value.length}:${value}`;

function useErrorCallback<T>(callback?: (error: T) => void) {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  }, [callback]);
  return useCallback((error: T) => latest.current?.(error), []);
}

export function VoidFateClient({
  children,
  fetch,
  headers,
  livePath,
  liveRetryMs,
  liveUrl,
  onFieldError,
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

  const handleFieldError = useErrorCallback(onFieldError);
  const handleLiveError = useErrorCallback(onLiveError);
  const fate = useMemo(
    () =>
      createVoidFateClient({
        fetch,
        headers,
        livePath,
        liveRetryMs,
        liveUrl,
        onFieldError: handleFieldError,
        onLiveError: handleLiveError,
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
      handleFieldError,
      handleLiveError,
      headers,
      livePath,
      liveRetryMs,
      liveUrl,
      maxAge,
      maxBytes,
      mutationMaxAge,
      name,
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

  const { prefetchScope } = useRouter();
  useLayoutEffect(
    () => prefetchScope && registerPageClient({ prefetchScope }, fate),
    [fate, prefetchScope],
  );

  useLayoutEffect(() => {
    fate.persistence?.setConnected?.(true);
    return () => {
      fate.closeLiveSubscriptions();
      fate.persistence?.setConnected?.(false);
    };
  }, [fate]);

  return (
    <FateClient client={fate} key={sessionKeyPart(userId) + sessionKeyPart(persistenceKey)}>
      {children}
    </FateClient>
  );
}

const destination = ({ pathname, search }: URL) => pathname + search;

// Actions clear Void's prefetch. Keep the existing reader on the same page
// until another visit supplies a new signal or the destination changes.
function usePageVisit() {
  const router = useRouter();
  const { prefetchSignal } = router;
  const [visit, setVisit] = useState(
    () => prefetchSignal && { signal: prefetchSignal, url: destination(router.url) },
  );
  if (prefetchSignal === visit?.signal) {
    return prefetchSignal;
  }
  const url = destination(router.url);
  if (!prefetchSignal && visit?.url === url) {
    return visit.signal;
  }
  setVisit(prefetchSignal && { signal: prefetchSignal, url });
  return prefetchSignal;
}

/** Read the page's exact request, sharing any matching work started by Void. */
export function usePageRequest<const R extends Request>(
  request: CheckedRequest<PageRoots, R>,
  options: Pick<RequestOptions, 'persist'> & { mode: FatePageMode },
): RequestResult<PageRoots, R> {
  const client = useFateClient();
  const signal = usePageVisit();
  const maxAge = options.persist?.maxAge;
  const revalidated = useMemo(
    () => (signal && !signal.aborted ? requestsFor(client, signal, maxAge) : undefined),
    [client, signal, maxAge],
  );
  return useRequest<R, PageRoots>(
    request,
    revalidated ? { ...options, mode: 'stale-while-revalidate', revalidated } : options,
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

/** True on the server and while React hydrates server-rendered HTML. */
const useHydrating = () =>
  useSyncExternalStore(subscribeNever, getClientRender, getHydrationRender);

/**
 * `FateHydrate` with an optional snapshot, so a page renders the same tree
 * whether or not the server sent one.
 */
function HydrateSnapshot({
  children,
  snapshot,
}: Readonly<{ children: ReactNode; snapshot: FateDehydratedState | null }>) {
  const client = useFateClient();
  const hydrating = useHydrating();
  // On the server and while React hydrates, children read the snapshot the
  // component first rendered with, including boundaries that hydrate later. A
  // snapshot that arrives later, with a client navigation or a refresh, may be
  // older than the client's data, so children read the client.
  const [hydrationState] = useState(() => (hydrating ? (snapshot ?? undefined) : undefined));

  if (snapshot && typeof window === 'undefined') {
    // Each server render has its own client and no subscribers yet.
    hydrateOnce(client, snapshot);
  }

  useLayoutEffect(() => {
    // Snapshot data replaces data `VoidFateClient` restored from disk, and
    // keeps anything fetched or written since.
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

/**
 * Hydrates the nearest fate client with a server snapshot on the server and on
 * a full page load, so `useRequest` reads it without fetching again. On client
 * navigations, the client is left as it is.
 */
export function FateHydrate({ children, snapshot }: FateHydrateProps) {
  return <HydrateSnapshot snapshot={snapshot}>{children}</HydrateSnapshot>;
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

/**
 * Picks the page's request mode once, when the page mounts. Changing the mode
 * would start the page's request again, so a refresh or an action that brings
 * a new snapshot, or turns a `found` page into a `navigated` one, keeps it.
 */
function PageContent({
  children,
  status,
}: Readonly<{ children: (mode: FatePageMode) => ReactNode; status: FatePageStatus }>) {
  // This sits inside the page's Suspense boundary: if it sat above, the
  // re-render once React hydrates would reach the boundary before it hydrates,
  // and React would replace the server HTML with the preview.
  const hydrating = useHydrating();
  const [mode] = useState(() => getFatePageMode(status, hydrating));
  // Finishing hydration changes the flag, but the mode stays fixed. Keep the
  // same children so nested Suspense boundaries can hydrate at their own pace.
  return useMemo(() => children(mode), [children, mode]);
}

export type FatePageProps = FatePageBaseProps &
  (
    | Readonly<{
        /**
         * Identifies the record the page shows. Pass the same `record` as on
         * `navigated`, so a refresh or an action keeps the page's state.
         * Without it, each new snapshot starts fresh.
         */
        record?: FatePageRecord | null;
        /** A snapshot from `prefetch`. */
        snapshot: VoidFateSnapshot;
        status: 'found';
      }>
    | Readonly<{
        /**
         * Identifies the record the page shows. When it changes, the page
         * starts fresh, for example when moving between profiles.
         */
        record: FatePageRecord;
        snapshot?: VoidFateSnapshot | null;
        status: 'navigated';
      }>
    | Readonly<{
        record?: FatePageRecord | null;
        snapshot?: VoidFateSnapshot | null;
        status: 'missing' | 'unavailable';
      }>
  );

/**
 * Renders a page from a server snapshot on a full page load, and from the
 * client's own data on client navigations. Children read `cache-first` on a
 * full page load and `stale-while-revalidate` otherwise. The mode stays the
 * same until the record changes.
 */
export function FatePage(props: FatePageProps) {
  const { available = true, children, fallback, missing, preview, unavailable } = props;
  // Identifies what the page shows. Without a `record`, each new snapshot is a
  // new visit.
  const record = props.record ?? (props.status === 'found' ? props.snapshot.id : undefined);
  if (!available) {
    return unavailable;
  }

  switch (props.status) {
    case 'missing':
      return missing;
    case 'unavailable':
      return unavailable;
    case 'found':
    case 'navigated':
      // Both statuses render the same tree, so a refresh or an action that turns
      // a server-rendered page into a navigated one, or back, keeps its state.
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
            <HydrateSnapshot snapshot={props.status === 'found' ? props.snapshot : null}>
              <PageContent status={props.status}>{children}</PageContent>
            </HydrateSnapshot>
          </Suspense>
        </MissingBoundary>
      );
  }
}
