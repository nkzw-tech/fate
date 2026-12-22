import { getRequestListener } from '@hono/node-server';
import { createLiveEventBus } from '@nkzw/fate/server';
import { defineConfig } from 'vite-plus';
import { effectShop } from './effect-server.ts';
import { createInventory } from './inventory.ts';
import { nativeShop } from './server.ts';

export default defineConfig({
  plugins: [
    {
      configureServer(server) {
        const stock = createInventory();
        const live = createLiveEventBus();
        const native = nativeShop(stock, live);
        const effect = effectShop(stock, live);
        const listen = getRequestListener(
          (request) =>
            new URL(request.url).pathname.startsWith('/effect/')
              ? effect.handler(request)
              : native(request),
          { overrideGlobalObjects: false },
        );
        server.middlewares.use((req, res, next) => {
          if (/^\/(effect|native)\/fate(\/live)?(\?|$)/.test(req.url ?? '')) {
            return listen(req, res);
          }
          next();
        });
        server.httpServer?.once('close', () => void effect.dispose());
      },
      name: 'shop-servers',
    },
  ],
  server: { port: 6012, strictPort: true },
});
