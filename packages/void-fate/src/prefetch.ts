import type { FateClient, FateDehydratedState } from '@nkzw/fate';
import { createFateClient as createGeneratedFateClient } from '@nkzw/fate/client';

export type VoidFatePrefetchOptions = Readonly<{
  fetch?: typeof fetch;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  origin?: string | URL;
  rpcPath?: string;
  url?: string | URL;
  userId?: null | string;
}>;

export type VoidFatePrefetchResult<T> = Readonly<{
  /** Pass to `<FateHydrate>` or `<FatePage>` to render without fetching again. */
  snapshot: FateDehydratedState;
  /** The value returned by `load`. */
  value: T;
}>;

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
export async function prefetch<T>(
  load: (client: FateClient<any, any>) => T | PromiseLike<T>,
  options?: VoidFatePrefetchOptions,
): Promise<VoidFatePrefetchResult<Awaited<T>>> {
  const client = createVoidFateClient(options);
  try {
    const value = await load(client);
    return { snapshot: client.dehydrate(), value };
  } finally {
    client.closeLiveSubscriptions();
  }
}
