import { type LiveEventBus, FateRequestError } from '@nkzw/fate/server';
import { Context, Effect, Layer, Schema } from 'effect';
import { fateRoutes } from 'effect-fate/server';
import { HttpRouter } from 'effect/http';
import type { Change, Inventory } from './inventory.ts';
import { createShopServer, type Shop } from './server.ts';

class Stock extends Context.Service<Stock, Inventory>()('shop/Stock') {}

const changeHold = Effect.fn('changeHold')(function* (input: Change) {
  const inventory = yield* Stock;
  const result = inventory.change(input);
  if (typeof result === 'string') {
    return yield* Effect.fail(new FateRequestError('BAD_REQUEST', result));
  }
  return result;
});

// Capture just the inventory service. A live subscription can outlive a POST.
const context = Effect.gen(function* () {
  const services = Context.make(Stock, yield* Stock);
  const run = Effect.runPromiseWith(services);
  return {
    all: () => run(Effect.map(Stock, (stock) => stock.all())),
    change: (input) => run(changeHold(input)),
  } satisfies Shop;
});

export function effectShop(inventory: Inventory, live: LiveEventBus) {
  const server = createShopServer(
    live,
    Schema.toStandardSchemaV1(
      Schema.Struct({ delta: Schema.Literals([1, -1]), id: Schema.String }),
    ),
  );
  return HttpRouter.toWebHandler(
    Layer.merge(
      fateRoutes(server, { context, path: '/effect/fate' }),
      Layer.succeed(Stock, inventory),
    ),
    { disableLogger: true },
  );
}
