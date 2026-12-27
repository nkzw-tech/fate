import { Effect, Layer, Fiber } from 'effect';
import type { Client } from './client.ts';
import { mount } from './effect-ui.ts';
export function launch(root: HTMLElement, client: Client) {
  root.replaceChildren();
  const fiber = Effect.runFork(Layer.launch(mount(root, client)));
  import.meta.hot?.dispose(() => Effect.runPromise(Fiber.interrupt(fiber)));
}
