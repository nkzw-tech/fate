import { once } from 'node:events';
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { FateRequestError } from '@nkzw/fate';
import { createLiveEventBus } from '@nkzw/fate/server';
import { Effect, Stream } from 'effect';
import { mutate, toStream } from 'effect-fate';
import { expect, test } from 'vite-plus/test';
import { AlbumView, catalog, createShopClient } from '../client.ts';
import { effectShop } from '../effect-server.ts';
import { createInventory } from '../inventory.ts';
import { nativeShop } from '../server.ts';

test.each(['effect', 'native'] as const)(
  'hold an album on %s and see it on the other server',
  async (server) => {
    const inventory = createInventory();
    const live = createLiveEventBus();
    const effect = effectShop(inventory, live);
    const native = nativeShop(inventory, live);
    const ready = Promise.withResolvers<void>();
    const http = createServer(
      getRequestListener(
        async (req) => {
          const res = await (req.url.includes('/effect/') ? effect.handler(req) : native(req));
          if (req.method === 'POST' && req.url.endsWith('/live') && res.ok) {
            ready.resolve();
          }
          return res;
        },
        { overrideGlobalObjects: false },
      ),
    );
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    try {
      const address = http.address();
      expect.assert(address && typeof address !== 'string');
      const url = 'http://127.0.0.1:' + address.port;
      const writer = createShopClient(url + '/' + server + '/fate');
      const reader = createShopClient(
        url + (server === 'native' ? '/effect/fate' : '/native/fate'),
      );
      const { albums } = await reader.request(catalog);
      const ref = albums[0];
      const row = reader.observeView(AlbumView, ref, { live: true });
      const updates = Effect.runPromise(
        toStream(row).pipe(Stream.take(2), Stream.runCollect, Effect.timeout('3 seconds')),
      );
      await Promise.race([updates, ready.promise]);
      const change = (delta: 1 | -1) =>
        mutate(() =>
          writer.mutations.changeHold({ input: { delta, id: 'drift' }, view: AlbumView }),
        );
      await Effect.runPromise(change(-1));
      expect(await updates).toMatchObject([{ data: { held: 1 } }, { data: { held: 0 } }]);
      const failure = await Effect.runPromise(Effect.flip(change(-1)));
      expect(failure).toMatchObject({ _tag: 'Rejected', error: { code: 'BAD_REQUEST' } });
      const invalid = await writer.mutations.changeHold({
        input: { delta: 1, id: 'missing' },
        view: AlbumView,
      });
      expect(invalid.error).toBeInstanceOf(FateRequestError);
    } finally {
      http.close();
      http.closeAllConnections();
      await effect.dispose();
    }
  },
);
