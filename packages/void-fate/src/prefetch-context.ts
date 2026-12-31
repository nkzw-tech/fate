import type {
  CheckedRequest,
  ClientDefinitionOf,
  FateRoots,
  Request,
  RequestOptions,
} from '@nkzw/fate';
import { getPageClient, type PrefetchContextOptions, requestsFor } from './page-prefetch.ts';
import type { VoidFatePrefetchClient } from './prefetch.ts';

/** The query roots available to a Void page during prefetch. */
export type PageRoots =
  ClientDefinitionOf<VoidFatePrefetchClient> extends { roots: infer R extends FateRoots }
    ? R
    : FateRoots;
type Options = Pick<RequestOptions, 'deferred' | 'persist'> & {
  mode?: Extract<RequestOptions['mode'], object>;
};

/** Adds a typed fate request helper to the Void page prefetch context. */
export default function prefetchContext(context: PrefetchContextOptions) {
  return {
    fate: {
      async request<const R extends Request>(
        signal: AbortSignal,
        request: CheckedRequest<PageRoots, R>,
        options?: Options,
      ): Promise<void> {
        signal.throwIfAborted();
        const client = getPageClient(context);
        const reads = requestsFor(context, client, signal, options?.persist?.maxAge);
        const key = client.getRequestKey(request, options);
        if (!reads.has(key)) {
          const reader = new AbortController();
          const pending = client.request(request, {
            ...options,
            mode: options?.mode ?? 'network-only',
            signal: reader.signal,
          });
          reads.track(
            key,
            request,
            options?.mode ? pending.then(() => pending.revalidation) : pending,
            options,
            reader,
          );
        }
        await reads.pending(key);
      },
    },
  };
}

declare module 'void/routes' {
  interface PagePrefetchContext {
    fate: ReturnType<typeof prefetchContext>['fate'];
  }
}
