import {
  clientRoot,
  createClient,
  createHTTPTransport,
  mutation,
  view,
  type InferFateAPI,
} from '@nkzw/fate';
import type { Release } from './inventory.ts';
import type { createShopServer } from './server.ts';

type Album = Release & { __typename: 'Album' };
type API = InferFateAPI<ReturnType<typeof createShopServer>>;
export const AlbumView = view<Album>()({
  artist: true,
  copies: true,
  held: true,
  id: true,
  price: true,
  title: true,
});
export const catalog = { albums: { list: AlbumView } };
export const roots = { albums: clientRoot<Array<Album>, 'Album'>('Album') };
type Hold = API['mutations']['changeHold'];
const mutations = { changeHold: mutation<Album, Hold['input'], Hold['output']>('Album') };
export function createShopClient(url: string, fetch?: typeof globalThis.fetch) {
  return createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: createHTTPTransport<API>({ fetch, url }),
    types: [{ type: 'Album' }],
  });
}

export type Client = ReturnType<typeof createShopClient>;

export function summary(albums: ReadonlyArray<Release>) {
  const held = albums.filter((album) => album.held > 0);
  const total = held.reduce((sum, album) => sum + album.held * album.price, 0);
  const count = held.reduce((sum, album) => sum + album.held, 0);
  return { count, held, total };
}
