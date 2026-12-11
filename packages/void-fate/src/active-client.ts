import type { FateClient } from '@nkzw/fate';

// The clients `VoidFateClient` has mounted in the browser, in mount order.
const clients = new Set<FateClient<any, any>>();

/** Makes `client` the one page prefetches use until the returned function runs. */
export function setActiveVoidFateClient(client: FateClient<any, any>): () => void {
  clients.add(client);
  return () => {
    clients.delete(client);
  };
}

/** The most recently mounted `VoidFateClient`'s client, if any. */
export const getActiveVoidFateClient = (): FateClient<any, any> | null =>
  [...clients].at(-1) ?? null;
