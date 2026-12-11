// Void's page prefetch context for fate. Set `prefetch.context` to
// 'void-fate/prefetch-context' in your Void adapter's Vite plugin options.

import type {
  CheckedRequest,
  ClientDefinitionOf,
  FateClient,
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

/**
 * How long a prefetch keeps its data from garbage collection. Once the page
 * that reads it mounts, `useRequest` keeps it instead. Void doesn't expose a
 * link's `cacheFor`, so this outlasts its 30 second default. An expired hold
 * enters fate's release buffer like any released request, so hovering many
 * links without visiting them can push out pages visited earlier.
 */
export const VOID_FATE_PREFETCH_RETAIN_MS = 60_000;

const retained = new WeakMap<FateClient<any, any>, Map<string, () => void>>();

/** Keeps `request`'s data for a while, replacing an earlier prefetch's hold on it. */
function retainPrefetch(client: FateClient<any, any>, request: Request): () => void {
  const key = client.getRequestKey(request);
  let holds = retained.get(client);
  if (!holds) {
    holds = new Map();
    retained.set(client, holds);
  }
  // Retain before releasing an earlier hold on the same request. Releasing it
  // first would drop the request into fate's release buffer, pushing out
  // another released request.
  const previous = holds.get(key);
  const handle = client.retain(request);
  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    clearTimeout(timer);
    if (holds.get(key) === release) {
      holds.delete(key);
    }
    handle.dispose();
  };
  const timer = setTimeout(release, VOID_FATE_PREFETCH_RETAIN_MS);
  holds.set(key, release);
  previous?.();
  return release;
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
    // Garbage collection between the hover and the click would otherwise drop
    // the data, and the page would fetch it again.
    const release = retainPrefetch(client, request as Request);
    // `network-only` refreshes data an earlier visit cached, and lets a failed
    // request reject so that Void retries the prefetch. Void also skips repeated
    // prefetches of the same page within `cacheFor`.
    const result = client.request(request as Request, { ...options, mode: 'network-only' });
    result.catch(release);
    return result as Promise<RequestResult<Roots, typeof request>>;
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
