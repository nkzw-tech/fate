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

/** Load a document snapshot, skipping the server read for Void navigations and link prefetches. */
export async function prefetchPage<T, Client = VoidFatePrefetchClient>(
  context: { isClientNavigation?(): boolean; readonly req?: unknown },
  load: (client: Client) => T | PromiseLike<T>,
  options?: VoidFatePrefetchOptions,
) {
  // Older Void loaders cannot distinguish visits from document requests.
  return context.isClientNavigation?.() ? null : prefetch(load, options);
}
