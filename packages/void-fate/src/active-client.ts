import type { FateClient } from '@nkzw/fate';

// The clients `VoidFateClient` has mounted in the browser, newest last.
const clients: Array<FateClient<any, any>> = [];

/** Makes `client` the one page prefetches use until the returned function runs. */
export function setActiveVoidFateClient(client: FateClient<any, any>): () => void {
  clients.push(client);
  return () => {
    const index = clients.lastIndexOf(client);
    if (index !== -1) {
      clients.splice(index, 1);
    }
  };
}

/** The most recently mounted `VoidFateClient`'s client, if any. */
export const getActiveVoidFateClient = (): FateClient<any, any> | null => clients.at(-1) ?? null;
