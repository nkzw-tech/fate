import type { FateClient, RegisteredClient } from '@nkzw/fate';
import { createFateClient as createGeneratedFateClient } from '@nkzw/fate/client';
import type { VoidFateSnapshot } from './page.ts';

// On the server the generated client calls the fate server directly, so only
// the headers and a custom `fetch` change what a request does.
export type VoidFatePrefetchOptions = Readonly<{
  /** Replaces the direct call to your fate server. */
  fetch?: typeof fetch;
  /** Headers for each request, available to your fate server's context. */
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
}>;

export type VoidFatePrefetchResult<T> = Readonly<{
  /** Pass to `<FateHydrate>` or `<FatePage>` to render without fetching again. */
  snapshot: VoidFateSnapshot;
  /** The value returned by `load`. */
  value: T;
}>;

type GeneratedClient = RegisteredClient<ReturnType<typeof createGeneratedFateClient>>;

/** The generated fate client, or an untyped client when none is registered. */
export type VoidFatePrefetchClient = [GeneratedClient] extends [never]
  ? FateClient<any, any>
  : GeneratedClient;

// oxlint-disable-next-line quality/no-chained-type-assertions -- The Vite plugin replaces the uncallable placeholder with the generated client factory.
const createVoidFateClient = createGeneratedFateClient as unknown as (
  options?: VoidFatePrefetchOptions,
) => FateClient<any, any>;

/**
 * Loads data on the server with a fresh fate client and returns a snapshot of
 * everything `load` requested, along with its return value.
 *
 * ```ts
 * export const loader = defineHandler(async (c) => {
 *   const { snapshot, value: post } = await prefetch(async (fate) => {
 *     const { post } = await fate.request({ post: { id: c.req.param('id'), view: PostView } });
 *     return orMissing(() => fate.readView(PostView, post));
 *   });
 *   return { snapshot, status: post ? 'found' : 'missing' };
 * });
 * ```
 */
export async function prefetch<T, Client = VoidFatePrefetchClient>(
  load: (client: Client) => T | PromiseLike<T>,
  options?: VoidFatePrefetchOptions,
): Promise<VoidFatePrefetchResult<Awaited<T>>> {
  const client = createVoidFateClient(options);
  try {
    const value = await load(client as Client);
    // Void hands pages copies of their data. The ID lets a page recognize them.
    return { snapshot: { ...client.dehydrate(), id: crypto.randomUUID() }, value };
  } finally {
    client.closeLiveSubscriptions();
  }
}

/** The part of a Void page loader's context that `prefetchPage` reads. */
export type VoidFatePageRequest = object &
  Readonly<{
    /**
     * From voidzero-dev/void#1168. Older versions of Void don't have it, and
     * `prefetchPage` then prefetches every request.
     */
    isClientNavigation?: () => boolean;
  }>;

/**
 * Prefetches a page's data for a full page load, and returns `null` without
 * running `load` for a client navigation or a `Link` prefetch. The page then
 * fetches its data in the browser, started early by its `prefetch` export.
 *
 * ```ts
 * export const loader = defineHandler(async (c) => {
 *   const username = c.req.param('username');
 *   const result = await prefetchPage(c, (fate) => loadProfile(fate, username));
 *   if (!result) {
 *     return { status: 'navigated', username };
 *   }
 *   const { snapshot, value: profile } = result;
 *   return { snapshot, status: profile ? 'found' : 'missing', username };
 * });
 * ```
 */
export async function prefetchPage<T, Client = VoidFatePrefetchClient>(
  c: VoidFatePageRequest,
  load: (client: Client) => T | PromiseLike<T>,
  options?: VoidFatePrefetchOptions,
): Promise<VoidFatePrefetchResult<Awaited<T>> | null> {
  // Only ask whether this is a client navigation, which is also true for a
  // `Link` prefetch. Don't call `c.isPrefetch()`: it makes the response vary on
  // `Purpose`, so the click after a prefetch can't reuse it and runs the loader again.
  if (c.isClientNavigation?.() ?? false) {
    return null;
  }
  return prefetch(load, options);
}
