import type { FateClient, Request, RequestOptions } from '@nkzw/fate';

export type PrefetchContextOptions = { readonly prefetchScope: object };
type Client = FateClient<any, any>;
type Session = {
  lifetime: AbortController;
  visits: WeakMap<AbortSignal, Map<number | undefined, PageRequests>>;
};

const sessions = new WeakMap<Client, Session>();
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
    sessions.get(client)?.lifetime.abort();
    sessions.delete(client);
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
class PageRequests extends Map<string, Promise<unknown> | undefined> {
  readonly prefetch = new AbortController();
  private abandon = () => this.prefetch.abort();

  constructor(
    private client: Client,
    readonly signal: AbortSignal,
  ) {
    super();
    signal.addEventListener('abort', this.abandon, { once: true });
  }

  // Suspense can adopt the pending promises directly, including deferred fields.
  // Expiring the link still releases its retention, but must not abort the render.
  forRender() {
    this.signal.removeEventListener('abort', this.abandon);
    return this;
  }

  track(
    key: string,
    request: Request,
    pending: Promise<unknown>,
    options?: Pick<RequestOptions, 'deferred'>,
  ) {
    this.set(key, pending);
    // An eager request also covers the ordinary selection. Never replace
    // an earlier read that already has readers waiting for it.
    const ordinary = options?.deferred === 'include' ? this.client.getRequestKey(request) : key;
    const share = !this.has(ordinary);
    if (share) {
      this.set(ordinary, pending);
    }
    void pending.then(
      () => {
        this.set(key, undefined);
        if (share) {
          this.set(ordinary, undefined);
        }
        if (!this.signal.aborted) {
          this.signal.addEventListener('abort', this.client.retain(request, options).dispose, {
            once: true,
          });
        }
      },
      () => {
        this.delete(key);
        if (share) {
          this.delete(ordinary);
        }
      },
    );
  }
}

export function requestsFor(client: Client, signal: AbortSignal, maxAge?: number) {
  let session = sessions.get(client);
  if (!session) {
    session = { lifetime: new AbortController(), visits: new WeakMap() };
    sessions.set(client, session);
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
