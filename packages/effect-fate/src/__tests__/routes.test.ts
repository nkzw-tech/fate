import { createFateServer, createLiveEventBus } from '@nkzw/fate/server';
import { Effect, Fiber } from 'effect';
import { Headers, HttpRouter, HttpClientRequest, HttpServerRequest } from 'effect/http';
import { expect, test } from 'vite-plus/test';
import { fateRoutes } from '../server.ts';

const empty = {
  roots: {},
  sources: {
    getSource: () => {
      throw new Error('No sources');
    },
    registry: new Map(),
  },
};

test.each(['node', 'web'])(
  'closing a %s request while context is loading cancels the live handshake',
  async (kind) => {
    const started = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<void>();
    const server = createFateServer({
      context: async ({ request }) => {
        started.resolve(request.signal);
        await release.promise;
        return {};
      },
      live: { bus: createLiveEventBus(), maxConnections: 1 },
      ...empty,
    });
    const url = 'http://localhost/fate/live';
    const request =
      kind === 'web'
        ? HttpServerRequest.fromWeb(new Request(url))
        : HttpServerRequest.fromClientRequest(HttpClientRequest.get(url));
    const fiber = Effect.runFork(
      HttpRouter.toHttpEffect(fateRoutes(server)).pipe(
        Effect.flatten,
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        Effect.scoped,
      ),
    );
    const signal = await started.promise;
    await Effect.runPromise(Fiber.interrupt(fiber));
    release.resolve();
    expect(signal.aborted).toBe(true);
    const next = await server.handleLiveRequest(new Request(url));
    await next.body?.cancel();
    expect(next.status).toBe(200);
  },
);

test.each([
  ['/fate', 'https://example.com/fate?graph=directory'],
  ['/fate/live', '/fate/live?graph=directory'],
])('a Web POST to %s follows middleware and request scope', async (path, url) => {
  const started = Promise.withResolvers<Request>();
  const done = Promise.withResolvers<Response>();
  const handle = (request: Request) => {
    started.resolve(request);
    return done.promise;
  };
  const server = createFateServer(empty);
  const request = HttpServerRequest.fromWeb(
    new Request('https://example.com' + path, {
      body: 'payload',
      headers: { 'x-language': 'en' },
      method: 'POST',
    }),
  );
  const fiber = Effect.runFork(
    HttpRouter.toHttpEffect(
      fateRoutes({ ...server, handleLiveRequest: handle, handleRequest: handle }),
    ).pipe(
      Effect.flatten,
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        request.modify({
          headers: Headers.set(request.headers, 'x-language', 'fr'),
          url,
        }),
      ),
      Effect.scoped,
    ),
  );
  const web = await started.promise;
  expect(await web.text()).toBe('payload');
  await Effect.runPromise(Fiber.interrupt(fiber));
  done.resolve(new Response());
  expect(web.url).toBe('https://example.com' + path + '?graph=directory');
  expect(web.headers.get('x-language')).toBe('fr');
  expect(web.signal.aborted).toBe(true);
});
