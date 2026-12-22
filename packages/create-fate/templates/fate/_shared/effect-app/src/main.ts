import './App.css';
import { Effect, Layer } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import { BrowserHost } from 'effect/ui/html';
import { App } from './App.ts';

BrowserHost.mount(App, {}, document.getElementById('app')!).pipe(
  Layer.provide(AtomRegistry.layer),
  Layer.launch,
  Effect.runFork,
);
