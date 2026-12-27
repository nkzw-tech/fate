// @vitest-environment happy-dom
import { createLiveEventBus } from '@nkzw/fate/server';
import { Effect, Fiber, Layer } from 'effect';
import { expect, test, vi } from 'vite-plus/test';
import { createShopClient } from '../client.ts';
import { mount } from '../effect-ui.ts';
import { createInventory } from '../inventory.ts';
import { nativeShop } from '../server.ts';

test('closing the shop Layer releases the live connection', async () => {
  const root = document.createElement('div');
  const handle = nativeShop(createInventory(), createLiveEventBus());
  let stream: AbortSignal | undefined;
  const client = createShopClient('http://local/fate', (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'GET') {
      stream = request.signal;
    }
    return handle(request);
  });
  const fiber = Effect.runFork(Layer.launch(mount(root, client)));
  try {
    await vi.waitFor(() => {
      expect(root.textContent).toContain('Night Signal');
      expect(stream?.aborted).toBe(false);
    });
  } finally {
    await Effect.runPromise(Fiber.interrupt(fiber));
  }
  await vi.waitFor(() => expect(stream?.aborted).toBe(true));
});

const counter = (id: string) => {
  const root = document.createElement('div');
  root.id = id;
  const handle = nativeShop(createInventory(), createLiveEventBus());
  const client = createShopClient('http://local/fate', (input, init) =>
    handle(new Request(input, init)),
  );
  return { layer: mount(root, client), root };
};

test('counters mounted in one Layer submit holds to their own shop', async () => {
  const left = counter('left');
  const right = counter('right');
  const fiber = Effect.runFork(Layer.launch(Layer.merge(left.layer, right.layer)));
  try {
    const totals = (a: number, b: number) =>
      vi.waitFor(() => {
        expect(left.root.querySelector('.total b')?.textContent).toBe('$' + a);
        expect(right.root.querySelector('.total b')?.textContent).toBe('$' + b);
      });
    await totals(62, 62);
    left.root.querySelector<HTMLButtonElement>('[aria-label="Hold Night Signal"]')!.click();
    await totals(94, 62);
    right.root.querySelector<HTMLButtonElement>('[aria-label="Hold Night Signal"]')!.click();
    await totals(94, 94);
  } finally {
    await Effect.runPromise(Fiber.interrupt(fiber));
  }
});
