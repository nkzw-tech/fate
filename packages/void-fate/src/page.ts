// Framework-agnostic helpers for server-rendered fate pages. Keep React and
// Vue specifics out of this module so each framework wrapper can share it.

import type { FateClient, FateDehydratedState } from '@nkzw/fate';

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
 * Picks the request mode for a page's children. Server-rendered pages read
 * the hydrated snapshot without fetching again. Client navigations draw cached
 * data right away and refresh it in the background.
 */
export const getFatePageMode = (status: FatePageStatus): FatePageMode =>
  status === 'found' ? 'cache-first' : 'stale-while-revalidate';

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

const hydratedSnapshots = new WeakMap<FateClient<any, any>, Set<FateDehydratedState | string>>();

/**
 * Hydrates `client` with `snapshot` unless it already hydrated the same
 * snapshot, including a copy of it. Snapshot fields replace cached ones unless
 * the browser wrote them after the snapshot was created.
 *
 * Pass `scheduleNotifications` to notify subscribers later, for example
 * outside of a render.
 */
export const hydrateOnce = (
  client: FateClient<any, any>,
  snapshot: FateDehydratedState,
  scheduleNotifications?: (notify: () => void) => void,
) => {
  let snapshots = hydratedSnapshots.get(client);
  if (!snapshots) {
    snapshots = new Set();
    hydratedSnapshots.set(client, snapshots);
  }
  // Page data caches hand out copies, so match snapshots by ID when they have one.
  const key = snapshot.id ?? snapshot;
  if (!snapshots.has(key)) {
    client.hydrate(snapshot, { merge: 'prefer-snapshot', scheduleNotifications });
    snapshots.add(key);
  }
};
