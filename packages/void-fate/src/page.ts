// Framework-agnostic helpers for server-rendered fate pages. Keep React and
// Vue specifics out of this module so each framework wrapper can share it.

import type { FateClient, FateDehydratedState } from '@nkzw/fate';

/** A snapshot from `prefetch`. Copies of it share its `id`. */
export type VoidFateSnapshot = FateDehydratedState & Readonly<{ id: string }>;

/**
 * How a page was reached:
 *
 * - `found`: the server prefetched the page and sent a snapshot.
 * - `navigated`: a client navigation. The page fetches its own data.
 * - `missing`: the server found no record for the page.
 * - `unavailable`: the page can't be shown, for example while signed out.
 */
export type FatePageStatus = 'found' | 'missing' | 'navigated' | 'unavailable';

/** The request mode a page passes to `useRequest`. */
export type FatePageMode = 'cache-first' | 'stale-while-revalidate';

/**
 * Picks the request mode for a page's children:
 *
 * - A server-rendered page (`found`) reads the hydrated snapshot without
 *   fetching again.
 * - A client navigation whose page `prefetch` already requested its data reads
 *   that request instead of starting another one.
 * - Any other client navigation draws cached data right away and refreshes it
 *   in the background.
 */
export const getFatePageMode = (status: FatePageStatus, prefetched = false): FatePageMode =>
  status === 'found' || (status === 'navigated' && prefetched)
    ? 'cache-first'
    : 'stale-while-revalidate';

/** The part of Void's client router that `FatePage` reads. */
export type FatePageRouter = Readonly<{
  /**
   * Whether the page `prefetch` for `href`'s destination is running or ran
   * within its `cacheFor` (voidzero-dev/void#1169). Older routers don't have
   * it, and their client navigations refresh in the background.
   */
  isPrefetched?: (href: string) => boolean;
  url: URL;
}>;

/** The page's URL without its hash, so following an anchor keeps the page as it is. */
export const getFatePageHref = (router: FatePageRouter): string =>
  router.url.pathname + router.url.search;

/**
 * Picks the request mode for a page rendered at the router's current URL. Call
 * it once per page and keep the result: a mode that changes while the page is
 * shown starts its request again.
 */
export const getVoidFatePageMode = (status: FatePageStatus, router: FatePageRouter): FatePageMode =>
  // Void matches `href` to its destination, so pass it as is.
  getFatePageMode(
    status,
    status === 'navigated' && (router.isPrefetched?.(router.url.href) ?? false),
  );

/** Returns whether `error` is a fate `NOT_FOUND` error. */
export const isFateNotFoundError = (error: unknown): boolean =>
  // Match the code instead of using `instanceof`, which fails when the app
  // loads more than one copy of fate.
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'NOT_FOUND';

/**
 * Runs `read` and returns `null` when the record doesn't exist. Other errors
 * are rethrown.
 *
 * A root requested by ID returns a ref even when the record is missing, and
 * reading that ref throws `NOT_FOUND`:
 *
 * ```ts
 * const { user } = await fate.request({ user: { id, view: UserView } });
 * const profile = await orMissing(() => fate.readView(UserView, user));
 * ```
 */
export async function orMissing<T>(read: () => T | PromiseLike<T>): Promise<Awaited<T> | null> {
  try {
    return await read();
  } catch (error) {
    if (isFateNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

const hydratedSnapshots = new WeakMap<FateClient<any, any>, WeakSet<FateDehydratedState>>();

/**
 * Hydrates `client` with `snapshot` unless it already did, for example during
 * a server render that runs twice or StrictMode's repeated effects.
 */
export const hydrateOnce = (client: FateClient<any, any>, snapshot: FateDehydratedState) => {
  let snapshots = hydratedSnapshots.get(client);
  if (!snapshots) {
    snapshots = new WeakSet();
    hydratedSnapshots.set(client, snapshots);
  }
  if (!snapshots.has(snapshot)) {
    client.hydrate(snapshot);
    snapshots.add(snapshot);
  }
};
