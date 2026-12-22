import { createLiveEventBus } from '@nkzw/fate/server';
import { Effect } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing';
import { Locator, TestHost } from 'effect/ui/testing';
import { expect, test } from 'vite-plus/test';
import { catalog, createShopClient } from '../client.ts';
import { effectShop } from '../effect-server.ts';
import { createCounter } from '../effect-ui.ts';
import { createInventory } from '../inventory.ts';

test('the Effect UI command updates the pickup crate from a fate mutation', async () => {
  const inventory = createInventory();
  const server = effectShop(inventory, createLiveEventBus());
  const client = createShopClient('http://local/effect/fate', (input, init) =>
    server.handler(new Request(input, init)),
  );
  try {
    await client.request(catalog);
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(createCounter(client), {});
        yield* play.expect(Locator.text('$62')).toExist();
        yield* play.click(HtmlLocator.role('button', { name: 'Hold Night Signal' }));
        yield* play.expect(Locator.text('$94')).toExist();
      }).pipe(
        Effect.scoped,
        Effect.provide(AtomRegistry.layer),
        Effect.provide(TestHost.layer()),
        Effect.timeout('3 seconds'),
      ),
    );
    expect(inventory.all().find((album) => album.id === 'pulse')?.held).toBe(1);
  } finally {
    await server.dispose();
  }
});
