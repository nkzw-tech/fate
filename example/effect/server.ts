import {
  createFateServer,
  createFateFetchHandler,
  createLiveEventBus,
  dataView,
  FateRequestError,
  list,
  type ReadSchema,
  type SourceRegistry,
} from '@nkzw/fate/server';
import type { Change, Inventory, Release } from './inventory.ts';

const album = dataView<Release>('Album')({
  artist: true,
  copies: true,
  held: true,
  id: true,
  price: true,
  title: true,
});
const source = { id: 'id', view: album };
export type Shop = {
  all: () => Promise<Array<Release>>;
  change: (input: Change) => Promise<Release>;
};
const registry: SourceRegistry<Shop> = new Map();
registry.set(source, {
  batchByIds: true,
  byIds: async ({ ctx, ids }) => (await ctx.all()).filter((row) => ids.includes(row.id)),
  connection: async ({ ctx, cursor, direction, take }) => {
    const rows = await ctx.all();
    const index = rows.findIndex((row) => row.id === cursor);
    if (direction === 'backward') {
      const end = index < 0 ? rows.length : index;
      return rows.slice(Math.max(0, end - take), end);
    }
    return rows.slice(index + 1, index + 1 + take);
  },
});

export function createShopServer(live: ReturnType<typeof createLiveEventBus>, input: ReadSchema) {
  return createFateServer({
    context({ adapterContext }: { adapterContext?: Shop }) {
      if (!adapterContext) {
        throw new Error('Missing inventory service.');
      }
      return adapterContext;
    },
    live,
    mutations: {
      changeHold: {
        input,
        resolve: async ({ ctx, input }: { ctx: Shop; input: Change }) => {
          const updated = await ctx.change(input);
          live.update('Album', updated.id, { changed: ['held'] });
          return updated;
        },
        type: 'Album',
      },
    },
    roots: { albums: list(album) },
    sources: { getSource: () => source, registry },
  });
}

// This handler and its imports also work without Effect.
export function nativeShop(inventory: Inventory, live: ReturnType<typeof createLiveEventBus>) {
  const server = createShopServer(live, {
    parse(value) {
      if (
        !value ||
        typeof value !== 'object' ||
        !('id' in value) ||
        typeof value.id !== 'string' ||
        !('delta' in value) ||
        (value.delta !== 1 && value.delta !== -1)
      ) {
        throw new Error('Expected an album ID and a change of one copy.');
      }
      return { delta: value.delta, id: value.id };
    },
  });
  const handle = createFateFetchHandler(server);
  const shop: Shop = {
    all: async () => inventory.all(),
    change: async (input) => {
      const result = inventory.change(input);
      if (typeof result === 'string') {
        throw new FateRequestError('BAD_REQUEST', result);
      }
      return result;
    },
  };
  return (request: Request) => handle(request, shop);
}
