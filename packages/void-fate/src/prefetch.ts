import type { ClientSchema, FateClient, RegisteredClient } from '@nkzw/fate';
import { createFateClient } from '@nkzw/fate/client';
import type { VoidClientOptions } from '@nkzw/fate/codegen';
import { type ClientSchemaOptions, createVoidFateClient } from './client.ts';
import type { VoidFateSnapshot } from './page.ts';

/** Configures the client used to load fate data before rendering a Void page. */
export type VoidFatePrefetchOptions<S extends ClientSchema = ClientSchema> = Readonly<
  Pick<VoidClientOptions, 'fetch' | 'headers'> & ClientSchemaOptions<S>
>;

/** The result of prefetching a request, including the snapshot used to hydrate the page. */
export type VoidFatePrefetchResult<T> = Readonly<{
  /** Pass to `<FateHydrate>` or `<FatePage>` to render without fetching again. */
  snapshot: VoidFateSnapshot;
  /** The value returned by `load`. */
  value: T;
}>;

type GeneratedClient = RegisteredClient<ReturnType<typeof createFateClient>>;

/** The generated fate client, or an untyped client when none is registered. */
export type VoidFatePrefetchClient = [GeneratedClient] extends [never]
  ? FateClient<any, any>
  : GeneratedClient;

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
export async function prefetch<
  T,
  Client = VoidFatePrefetchClient,
  const S extends ClientSchema = ClientSchema,
>(
  load: (client: Client) => T | PromiseLike<T>,
  options?: VoidFatePrefetchOptions<S>,
): Promise<VoidFatePrefetchResult<Awaited<T>>> {
  const client = createVoidFateClient(createFateClient, options);
  try {
    const value = await load(client as Client);
    // Void hands pages copies of their data. The ID lets a page recognize them.
    return { snapshot: { ...client.dehydrate(), id: crypto.randomUUID() }, value };
  } finally {
    client.closeLiveSubscriptions();
  }
}

/** Load a document snapshot, skipping the server read for Void navigations and link prefetches. */
export async function prefetchPage<
  T,
  Client = VoidFatePrefetchClient,
  const S extends ClientSchema = ClientSchema,
>(
  context: { isClientNavigation?(): boolean; readonly req?: unknown },
  load: (client: Client) => T | PromiseLike<T>,
  options?: VoidFatePrefetchOptions<S>,
) {
  // Older Void loaders cannot distinguish visits from document requests.
  return context.isClientNavigation?.() ? null : prefetch(load, options);
}
