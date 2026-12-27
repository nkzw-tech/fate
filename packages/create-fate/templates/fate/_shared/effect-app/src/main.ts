import './App.css';
import { Effect, Fiber, Layer } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import { BrowserHost } from 'effect/ui/html';
import { App, commands } from './App.ts';

const app = BrowserHost.mount(App, {}, document.getElementById('app')!).pipe(
  Layer.provide(commands),
  Layer.provide(AtomRegistry.layer),
);
const fiber = Effect.runFork(Layer.launch(app));
import.meta.hot?.dispose(() => Effect.runPromise(Fiber.interrupt(fiber)));
