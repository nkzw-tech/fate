import type { CheckedRequest, Request, RequestOptions, RequestResult } from '@nkzw/fate';
import { useCallback } from 'react';
import { useFateClient } from './context.tsx';
import type { Roots } from './useRequest.tsx';

/**
 * Returns a stable function that refreshes a request without fetching during render.
 *
 * @example
 * const refresh = useRefetch({ posts: { list: PostView } });
 */
export function useRefetch<const R extends Request>(
  request: CheckedRequest<Roots, R>,
  options?: Omit<RequestOptions, 'mode'>,
): () => Promise<RequestResult<Roots, R>> {
  const client = useFateClient();
  const key = client.getRequestKey(request, options);
  const maxAge = options?.persist?.maxAge;
  const timeout = options?.timeout;
  const signal = options?.signal;
  return useCallback(
    () =>
      client.request(request, {
        deferred: options?.deferred,
        mode: 'network-only',
        persist: maxAge === undefined ? undefined : { maxAge },
        signal,
        timeout,
      }),
    // Equivalent inline selections share the same request identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, key, maxAge, timeout, signal],
  );
}
