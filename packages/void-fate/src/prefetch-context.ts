// Void's page prefetch context for fate. Set `prefetch.context` to
// 'void-fate/prefetch-context' in your Void adapter's Vite plugin options.

import type {
  CheckedRequest,
  ClientDefinitionOf,
  FateRoots,
  Request,
  RequestOptions,
  RequestResult,
} from '@nkzw/fate';
import { getActiveVoidFateClient } from './active-client.ts';
import type { VoidFatePrefetchClient } from './prefetch.ts';

type Roots =
  ClientDefinitionOf<VoidFatePrefetchClient> extends { roots: infer R extends FateRoots }
    ? R
    : FateRoots;

/** Options for `context.fate.request`. Page prefetches always fetch from the network. */
export type VoidFatePrefetchRequestOptions = Omit<RequestOptions, 'mode'>;

/** The fate client a page's `prefetch` receives as `context.fate`. */
export type VoidFatePrefetchFate = Readonly<{
  /**
   * Fetches `request` with the app's fate client, ignoring cached data, so
   * each prefetch refreshes what the page reads. Pass the same request and
   * `persist` options as the page, so the page's read shares the prefetch.
   */
  request: <const R extends Request>(
    request: CheckedRequest<Roots, R>,
    options?: VoidFatePrefetchRequestOptions,
  ) => Promise<RequestResult<Roots, R>>;
}>;

/** The context `void-fate/prefetch-context` adds to each page's `prefetch`. */
export type VoidFatePrefetchContext = Readonly<{ fate: VoidFatePrefetchFate }>;

declare module 'void/routes' {
  interface PagePrefetchContext {
    /** The app's fate client, from `void-fate/prefetch-context`. */
    fate: VoidFatePrefetchFate;
  }
}

const fate: VoidFatePrefetchFate = {
  request: (request, options) => {
    const client = getActiveVoidFateClient();
    if (!client) {
      // Void calls `prefetch` again on the next hover or visit.
      return Promise.reject(
        new Error('void-fate: Page prefetches need a mounted `<VoidFateClient>`.'),
      );
    }
    // `network-only` refreshes data an earlier visit cached, and lets a failed
    // request reject so that Void retries the prefetch. Void also skips repeated
    // prefetches of the same page within `cacheFor`.
    return client.request(request as Request, { ...options, mode: 'network-only' }) as Promise<
      RequestResult<Roots, typeof request>
    >;
  },
};

/**
 * Returns the context Void passes to each page's `prefetch` export:
 *
 * ```ts
 * export const prefetch: PagePrefetch<'/post/[id]'> = ({ context, params }) =>
 *   context.fate.request(postRequest(params.id));
 * ```
 *
 * `context.fate` sends requests through the app's `<VoidFateClient>`, including
 * after it changes, for example when another user signs in.
 */
export default function voidFatePrefetchContext(): VoidFatePrefetchContext {
  return { fate };
}
