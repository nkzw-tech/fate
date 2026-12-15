import type {
  CheckedRequest,
  ClientDefinitionOf,
  FateRoots,
  Request,
  RequestOptions,
} from '@nkzw/fate';
import { getPageClient, type PrefetchContextOptions, requestsFor } from './page-prefetch.ts';
import type { VoidFatePrefetchClient } from './prefetch.ts';

export type PageRoots =
  ClientDefinitionOf<VoidFatePrefetchClient> extends { roots: infer R extends FateRoots }
    ? R
    : FateRoots;
type Options = Pick<RequestOptions, 'deferred' | 'persist'>;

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
        const reads = requestsFor(client, signal, options?.persist?.maxAge);
        const key = client.getRequestKey(request, options);
        if (!reads.has(key)) {
          reads.track(
            key,
            request,
            client.request(request, { ...options, mode: 'network-only' }),
            options,
          );
        }
        await reads.get(key);
      },
    },
  };
}

declare module 'void/routes' {
  interface PagePrefetchContext {
    fate: ReturnType<typeof prefetchContext>['fate'];
  }
}
