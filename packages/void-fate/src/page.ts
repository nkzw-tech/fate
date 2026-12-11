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

const hydratedSnapshots = new WeakMap<FateClient<any, any>, WeakSet<FateDehydratedState>>();

/**
 * Hydrates `client` with `snapshot` unless it already did. The snapshot's
 * values win over older cached ones, and data it doesn't contain is kept.
 */
export const hydrateOnce = (client: FateClient<any, any>, snapshot: FateDehydratedState) => {
  let snapshots = hydratedSnapshots.get(client);
  if (!snapshots) {
    snapshots = new WeakSet();
    hydratedSnapshots.set(client, snapshots);
  }
  if (!snapshots.has(snapshot)) {
    client.hydrate(snapshot, { merge: 'prefer-snapshot' });
    snapshots.add(snapshot);
  }
};
