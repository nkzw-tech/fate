import type { FateServer } from '@nkzw/fate/server';
import { Effect, Layer } from 'effect';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';

/** Add the native request and live endpoints to an Effect HTTP router.
 * The optional context Effect runs once per HTTP request, before fate builds ctx.
 */
export function fateRoutes<Context, E = never, R = never>(
  server: FateServer<unknown, Context>,
  {
    context,
    path = '/fate',
  }: {
    context?: Effect.Effect<NoInfer<Context>, E, R>;
    path?: `/${string}`;
  } = {},
) {
  const endpoint = (live: boolean) =>
    Effect.gen(function* () {
      const req = yield* HttpServerRequest.HttpServerRequest;
      // toWeb returns Web requests unchanged. Preserve middleware edits and
      // both cancellation signals without cloning or buffering the body.
      const signal = yield* Effect.abortSignal;
      const web = yield* HttpServerRequest.toWeb(req, { signal });
      const request =
        web === req.source
          ? new Request(req.url.startsWith('/') ? new URL(web.url).origin + req.url : req.url, {
              body: web.body,
              headers: req.headers,
              method: req.method,
              signal: AbortSignal.any([web.signal, signal]),
              ...(web.body && { duplex: 'half' }),
            })
          : web;
      const services = context ? yield* context : undefined;
      const response = yield* Effect.promise(() =>
        live
          ? server.handleLiveRequest(request, services)
          : server.handleRequest(request, services),
      );
      return HttpServerResponse.fromWeb(response);
    });
  const subscription = endpoint(true);
  return Layer.mergeAll(
    HttpRouter.add('POST', path, endpoint(false)),
    HttpRouter.add('GET', `${path}/live`, subscription),
    HttpRouter.add('POST', `${path}/live`, subscription),
  );
}
