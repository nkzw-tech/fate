import type {
  CheckedRequest,
  ClientSchema,
  Request,
  RequestOptions,
  RequestObserver,
  RequestStateOptions,
  RequestResult,
  FateDehydratedState,
} from '@nkzw/fate';
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import type { VoidClientOptions } from '@nkzw/fate/codegen';
import {
  createPersistence,
  type PersistenceOptions,
  type PersistenceStorage,
} from '@nkzw/fate/persistence';
import { useRouter } from '@void/react';
import {
  Component,
  createContext,
  type ComponentProps,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { FateClient, useFateClient, useRequest } from 'react-fate';
import { type ClientMutations, createFateClient } from 'react-fate/client';
import { type ClientSchemaOptions, createVoidFateClient } from './client.ts';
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
    key?: string | undefined;
    /** The IndexedDB database name. Defaults to `void-fate`. Ignored when `storage` is set. */
    name?: string | undefined;
    /** Storage for saved data. Defaults to IndexedDB. */
    storage?: PersistenceStorage | undefined;
  }>;

type MutationName = keyof ClientMutations extends never ? string : keyof ClientMutations & string;

export type VoidFateClientProps<S extends ClientSchema = ClientSchema> = ClientSchemaOptions<S> &
  Omit<VoidClientOptions<MutationName>, 'persistence'> & {
    children: ReactNode;
    /**
     * Saves loaded data and queued mutations for the signed-in user in the browser.
     * Requires `userId`. Durable server mutations also require `createVoidMutationIdempotency`.
     * Pass stable values for `clientState`, `filter`, `online` and `storage`: a new object or
     * function on each render creates a new client.
     */
    persistence?: boolean | VoidFatePersistenceOptions | undefined;
  };

const sessionKeyPart = (value?: string | null) =>
  value == null ? '-' : `${value.length}:${value}`;

function useStableCallback<T>(callback?: (value: T) => void) {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  }, [callback]);
  return useCallback((value: T) => latest.current?.(value), []);
}

type SuppliedClient = Pick<ComponentProps<typeof FateClient>, 'children' | 'client'>;

function PageClient({ children, client: fate }: SuppliedClient) {
  const { prefetchScope } = useRouter();
  useLayoutEffect(
    () => prefetchScope && registerPageClient({ prefetchScope }, fate),
    [fate, prefetchScope],
  );

  return <FateClient client={fate}>{children}</FateClient>;
}

/** With an existing client, the caller owns persistence and live subscription teardown. */
export function VoidFateClient<const S extends ClientSchema>(
  props:
    | (VoidFateClientProps<S> & { client?: never })
    | (SuppliedClient & { [K in Exclude<keyof VoidFateClientProps<S>, 'children'>]?: never }),
) {
  return props.client ? <PageClient {...props} /> : <ManagedClient<S> {...props} />;
}

function ManagedClient<const S extends ClientSchema>({
  children,
  clientMutations,
  clientSchema,
  durableMutations: names,
  eventSource,
  fetch,
  headers,
  livePath,
  liveRetryMs,
  liveUrl,
  onFieldError,
  onLiveError,
  onLiveStatus,
  origin,
  persistence,
  releaseHiddenAfter,
  requestMode,
  rpcPath,
  url,
  userId,
}: VoidFateClientProps<S>) {
  const {
    clientState,
    filter,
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

  // An inline list should not reset the cache and live subscriptions on every render.
  const [previous, setPrevious] = useState(names);
  const durableMutations =
    names &&
    previous &&
    names.length === previous.length &&
    names.every((name, index) => name === previous[index])
      ? previous
      : names;
  if (durableMutations !== previous) {
    setPrevious(durableMutations);
  }

  const mode = typeof requestMode === 'object' ? requestMode.staleAfter : requestMode;
  const handleFieldError = useStableCallback(onFieldError);
  const handleLiveError = useStableCallback(onLiveError);
  const handleLiveStatus = useStableCallback(onLiveStatus);
  const fate = useMemo(
    () =>
      createVoidFateClient(createFateClient, {
        clientMutations,
        clientSchema,
        durableMutations,
        eventSource,
        fetch,
        headers,
        livePath,
        liveRetryMs,
        liveUrl,
        onFieldError: handleFieldError,
        onLiveError: handleLiveError,
        onLiveStatus: handleLiveStatus,
        origin,
        persistence: persistenceKey
          ? createPersistence({
              autoConnect: false,
              clientState,
              filter,
              key: persistenceKey,
              maxAge,
              maxBytes,
              mutationMaxAge,
              online,
              retryDelay,
              storage: storage ?? createIndexedDBStorage({ name: name ?? 'void-fate' }),
            })
          : undefined,
        releaseHiddenAfter,
        requestMode: typeof mode === 'number' ? { staleAfter: mode } : mode,
        rpcPath,
        url,
        userId,
      }),
    [
      clientMutations,
      clientSchema,
      clientState,
      durableMutations,
      eventSource,
      fetch,
      filter,
      handleFieldError,
      handleLiveError,
      handleLiveStatus,
      headers,
      livePath,
      liveRetryMs,
      liveUrl,
      maxAge,
      maxBytes,
      mode,
      mutationMaxAge,
      name,
      online,
      origin,
      persistenceKey,
      retryDelay,
      releaseHiddenAfter,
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
    <PageClient client={fate} key={sessionKeyPart(userId) + sessionKeyPart(persistenceKey)}>
      {children}
    </PageClient>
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

const PageMode = createContext<FatePageMode | undefined>(undefined);

export type PageRequestObserver<R extends Request> = Readonly<{
  cancel: () => void;
  data: RequestResult<PageRoots, R> | undefined;
  observer: RequestObserver<RequestResult<PageRoots, R>>;
}>;

/**
 * Read a page without suspending its editor. Only data changes render the component.
 * The native observer exposes errors, background progress and explicit refreshes.
 */
export function usePageRequestObserver<const R extends Request>(
  request: CheckedRequest<PageRoots, R>,
  options?: Omit<RequestStateOptions, 'signal'>,
): PageRequestObserver<R> {
  const client = useFateClient<[PageRoots, any]>();
  const pageMode = useContext(PageMode);
  const signal = usePageVisit();
  const key = client.getRequestKey(request, options);
  const mode = options?.mode ?? pageMode ?? client.requestMode;
  const policy = typeof mode === 'object' ? mode.staleAfter : mode;
  const maxAge = options?.persist?.maxAge;
  const { attach, cancel, observer } = useMemo(() => {
    const visit = signal && !signal.aborted ? requestsFor(client, signal, maxAge) : undefined;
    // A pending request still needs a reader of its own if the link expires.
    const shared = visit?.has(key) && !visit.pending(key);
    let reader = new AbortController();
    const observer = client.observeRequest<R>(request, {
      ...options,
      mode: shared && mode !== 'network-only' && mode !== 'cache-only' ? 'cache-first' : mode,
      get signal() {
        return reader.signal;
      },
    });
    let connected = false;
    let interrupted = false;
    const abort = () => {
      const stopped = reader;
      stopped.abort();
      // The observer starts an execution in a microtask, even for an immediate refetch.
      queueMicrotask(() => {
        if (reader === stopped) {
          reader = new AbortController();
        }
      });
    };
    const cancel = () => {
      interrupted = false;
      abort();
    };
    const attach = () => {
      connected = true;
      if (policy !== 'cache-only') {
        // Activity keeps the observer across hides. On a rapid reveal, join
        // the cancelled execution before deciding whether to restart it.
        const resume = () => {
          const state = observer.getSnapshot();
          if (
            connected &&
            (state.status === 'missing' ||
              ((interrupted || state.data === undefined) &&
                state.error instanceof Error &&
                state.error.name === 'AbortError'))
          ) {
            void state.refetch().catch(() => {});
          }
        };
        const state = observer.getSnapshot();
        if (state.isFetching) {
          void state.refetch().catch(() => {
            if (interrupted) {
              resume();
            }
          });
        } else {
          resume();
        }
      }
      return () => {
        connected = false;
        // StrictMode reconnects synchronously.
        queueMicrotask(() => {
          if (!connected) {
            interrupted = !reader.signal.aborted && observer.getSnapshot().isFetching;
            abort();
          }
        });
      };
    };
    return { attach, cancel, observer };
    // A layout that keeps this request across child navigations keeps its observer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key, maxAge, options?.enabled, options?.timeout, policy]);
  useLayoutEffect(attach, [attach]);
  const read = () => observer.getSnapshot().data;
  const data = useSyncExternalStore(observer.subscribe, read, () => undefined);
  return { cancel, data, observer };
}

/** Share Void's prefetch and inherit the closest FatePage's mode by default. */
export function usePageRequest<const R extends Request>(
  request: CheckedRequest<PageRoots, R>,
  options?: {
    deferred?: RequestOptions['deferred'];
    mode?: FatePageMode | Extract<RequestOptions['mode'], object> | undefined;
    persist?: RequestOptions['persist'];
  },
): RequestResult<PageRoots, R> {
  const client = useFateClient();
  const pageMode = useContext(PageMode);
  const mode = options?.mode ?? pageMode;
  const signal = usePageVisit();
  const maxAge = options?.persist?.maxAge;
  const revalidated = useMemo(
    () => (signal && !signal.aborted ? requestsFor(client, signal, maxAge) : undefined),
    [client, signal, maxAge],
  );
  return useRequest<R, PageRoots>(request, {
    deferred: options?.deferred,
    // A query-only navigation can reuse a hydrated page and its original
    // cache-first mode, including when forwarded through the render prop.
    mode:
      revalidated && pageMode === 'cache-first' && typeof mode !== 'object'
        ? 'stale-while-revalidate'
        : mode,
    persist: options?.persist,
    revalidated,
  });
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
  const [initial, setInitial] = useState(() =>
    hydrating && snapshot ? { client, snapshot } : undefined,
  );
  // A replacement client can have a different schema, even in the same session.
  if (initial && initial.client !== client) {
    setInitial(undefined);
  }
  const hydrationState = initial?.client === client ? initial.snapshot : undefined;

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
  available?: boolean | undefined;
  /** Page content or a render function that passes the mode to plain `useRequest` calls. */
  children: ReactNode | ((mode: FatePageMode) => ReactNode);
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
}: Readonly<{ children: FatePageBaseProps['children']; status: FatePageStatus }>) {
  // This sits inside the page's Suspense boundary: if it sat above, the
  // re-render once React hydrates would reach the boundary before it hydrates,
  // and React would replace the server HTML with the preview.
  const hydrating = useHydrating();
  const [mode] = useState(() => getFatePageMode(status, hydrating));
  // Finishing hydration changes the flag, but the mode stays fixed. Keep the
  // same children so nested Suspense boundaries can hydrate at their own pace.
  return useMemo(
    () => (
      <PageMode value={mode}>{typeof children === 'function' ? children(mode) : children}</PageMode>
    ),
    [children, mode],
  );
}

export type FatePageProps = FatePageBaseProps &
  (
    | Readonly<{
        /**
         * Identifies the record the page shows. Pass the same `record` as on
         * `navigated`, so a refresh or an action keeps the page's state.
         * Without it, each new snapshot starts fresh.
         */
        record?: FatePageRecord | null | undefined;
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
        snapshot?: VoidFateSnapshot | null | undefined;
        status: 'navigated';
      }>
    | Readonly<{
        record?: FatePageRecord | null | undefined;
        snapshot?: VoidFateSnapshot | null | undefined;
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
