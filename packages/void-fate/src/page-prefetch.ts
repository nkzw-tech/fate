import type { FateClient, Request, RequestOptions } from '@nkzw/fate';

export type PrefetchContextOptions = { readonly prefetchScope: object };
type Client = FateClient<any, any>;
type Session = {
  lifetime: AbortController;
  visits: WeakMap<AbortSignal, Map<number | undefined, PageRequests>>;
};

// A supplied client can serve more than one router at the same time.
const sessions = new WeakMap<object, WeakMap<Client, Session>>();
const providers = new WeakMap<object, Set<Client>>();

export function registerPageClient({ prefetchScope }: PrefetchContextOptions, client: Client) {
  let clients = providers.get(prefetchScope);
  if (!clients) {
    clients = new Set();
    providers.set(prefetchScope, clients);
  }
  clients.add(client);
  return () => {
    clients.delete(client);
    const scoped = sessions.get(prefetchScope);
    const session = scoped?.get(client);
    scoped?.delete(client);
    session?.lifetime.abort();
  };
}

// Context factories run once. Look up the live provider on each call.
export function getPageClient({ prefetchScope }: PrefetchContextOptions) {
  const clients = providers.get(prefetchScope);
  const client = clients?.size === 1 && clients.values().next().value;
  if (!client) {
    throw new Error('void-fate: Page prefetching requires one mounted VoidFateClient per router.');
  }
  return client;
}

// The page and the context can arrive in either order. Retain only successful
// reads. Releasing a failed read could GC stale data before React commits.
class PageRequests {
  private readonly entries = new Map<
    string,
    { promise: Promise<unknown>; reader: AbortController | undefined } | undefined
  >();

  constructor(
    private client: Client,
    readonly signal: AbortSignal,
  ) {
    signal.addEventListener(
      'abort',
      () => {
        for (const entry of this.entries.values()) {
          entry?.reader?.abort();
        }
      },
      { once: true },
    );
  }

  has(key: string) {
    return this.entries.has(key);
  }

  pending(key: string) {
    return this.entries.get(key)?.promise;
  }

  // Suspense adopts this pending promise directly. Only this read outlives
  // the link. Other prefetches for the same visit remain cancellable.
  get(key: string) {
    const entry = this.entries.get(key);
    if (entry) {
      entry.reader = undefined;
      return entry.promise;
    }
  }

  track(
    key: string,
    request: Request,
    pending: Promise<unknown>,
    options?: Pick<RequestOptions, 'deferred'>,
    reader?: AbortController,
  ) {
    const entry = { promise: pending, reader };
    this.entries.set(key, entry);
    // An eager request also covers the ordinary selection. Never replace
    // an earlier read that already has readers waiting for it.
    const ordinary = options?.deferred === 'include' ? this.client.getRequestKey(request) : key;
    const share = !this.has(ordinary);
    if (share) {
      this.entries.set(ordinary, entry);
    }
    void pending.then(
      () => {
        this.entries.set(key, undefined);
        if (share) {
          this.entries.set(ordinary, undefined);
        }
        if (!this.signal.aborted) {
          this.signal.addEventListener('abort', this.client.retain(request, options).dispose, {
            once: true,
          });
        }
      },
      () => {
        this.entries.delete(key);
        if (share) {
          this.entries.delete(ordinary);
        }
      },
    );
  }
}

export function requestsFor(
  { prefetchScope }: PrefetchContextOptions,
  client: Client,
  signal: AbortSignal,
  maxAge?: number,
) {
  let scoped = sessions.get(prefetchScope);
  if (!scoped) {
    scoped = new WeakMap();
    sessions.set(prefetchScope, scoped);
  }
  let session = scoped.get(client);
  if (!session) {
    session = { lifetime: new AbortController(), visits: new WeakMap() };
    scoped.set(client, session);
  }
  let policies = session.visits.get(signal);
  if (!policies) {
    policies = new Map();
    session.visits.set(signal, policies);
  }
  let reads = policies.get(maxAge);
  if (!reads) {
    reads = new PageRequests(client, AbortSignal.any([signal, session.lifetime.signal]));
    policies.set(maxAge, reads);
  }
  return reads;
}
