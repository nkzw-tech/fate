# Effect and Effect UI

Two people work the pickup counter at Side B, a record shop. One puts the last copy of _Night Signal_ on hold. Both counters should show “All held” and disable the Hold button, even if one uses React and the other uses Effect UI.

Try the [record shop example](https://github.com/nkzw-tech/fate/tree/main/example/effect) from the root of the fate repository after installing dependencies.

```sh
vp run dev:effect
```

Open both counters at `http://localhost:6012/compare.html`. Hold a copy on the left, then add the second copy on the right. Switch either server to **Plain fate** and release a copy. Both buttons become available again. The two servers share the same in-memory inventory and live event bus. Restart the demo to reset the shop.

The optional `effect-fate` package works with Effect 4.2.1 or later in the 4.x series. You can use either half independently.

| If you use                            | Start with                                                              |
| ------------------------------------- | ----------------------------------------------------------------------- |
| An Effect server and React            | Mount the fate routes. Keep using `react-fate` in the browser.          |
| An existing fate server and Effect UI | Connect the client to Effect UI with `toAtom`.                          |
| Effect on both sides                  | Combine the two. The browser still uses the native fate HTTP transport. |

## Starting a new app

Choose **Effect HTTP** as the template and **Effect UI** as the framework in `vp create fate`. You can also pass both choices on the command line.

```sh
vp create fate -- my-feed --template effect --framework effect
```

Follow the generated README to start Postgres and seed the feed. In `server/src/fate/handler.ts`, `fateRoutes` serves `/fate` and `/fate/live` with Effect HTTP. Hono handles CORS and Better Auth. The starter uses an in-memory event bus for likes, so run one server process while trying live updates.

Open `client/src/App.ts` and find `PostView`. The feed creates one client per Atom registry. The `LikePost` command gets the same client with `Atom.get(feed)`. When you like a post, the mutation returns that view. The Atom observing the post picks up the new count from fate. The same view receives updates when someone likes the post in another tab.

To try Effect UI without a database, run `vp create fate -- tasks --template client-only --framework effect`. The app stores tasks in IndexedDB. Open `src/state.ts` for the schema and `src/App.ts` for the commands that add, complete and remove tasks.

## Serving fate requests with Effect

In [effect-server.ts](https://github.com/nkzw-tech/fate/blob/main/example/effect/effect-server.ts), we use a service called `Stock` to access inventory. A Layer supplies the service when the server starts.

```ts
import { Context, Layer } from 'effect';
import { fateRoutes } from 'effect-fate/server';
import { HttpRouter } from 'effect/http';
import { createInventory, type Inventory } from './inventory.ts';

class Stock extends Context.Service<Stock, Inventory>()('shop/Stock') {}

const inventory = createInventory();
```

The shop's [fate server](https://github.com/nkzw-tech/fate/blob/main/example/effect/server.ts) expects an object with two methods, `all` and `change`. In `effect-server.ts`, the `context` Effect builds those methods using `Stock`. We pass that Effect to the router alongside the server.

```ts
const app = HttpRouter.toWebHandler(
  Layer.merge(
    fateRoutes(server, { context, path: '/effect/fate' }),
    Layer.succeed(Stock, inventory),
  ),
);
```

Pass web requests to `app.handler` and call `await app.dispose()` on shutdown. By default the router handles `POST /fate` and both `GET` and `POST` on `/fate/live`. Here we set `path` to serve the shop under `/effect/fate`. If the server doesn't need a service, use `fateRoutes(server)`.

The optional `context` Effect runs per HTTP request. Its result is available as `adapterContext` in the server's `context` callback. The Effect implementation runs the hold logic with `Stock` and validates the input with `Schema.toStandardSchemaV1`. Keep services used by live subscriptions available for the lifetime of the stream.

## Reading and writing with Effect

In the browser, start with the [shop client](https://github.com/nkzw-tech/fate/blob/main/example/effect/client.ts). An Effect describes work. Creating `load` doesn't start a request. Running it does.

```ts
import { Effect } from 'effect';
import { mutate, read } from 'effect-fate';
import { AlbumView, catalog, createShopClient } from './client.ts';

const client = createShopClient('/effect/fate');
const load = read((signal) => client.request(catalog, { signal }));
const { albums } = await Effect.runPromise(load);

const hold = (id: string) =>
  mutate(() => client.mutations.changeHold({ input: { delta: 1, id }, view: AlbumView }));
```

`albums` contains view references. Pass the signal through so interrupting a read cancels that caller's wait. Another caller sharing the request can still finish.

`mutate` returns the mutation result on success. If the last copy is already held, the mutation can return an error. Handle it as `Rejected` and read `error.error`. If the call throws or its promise rejects, handle `CallFailed` and inspect `error.cause`. A permission error can also reach `CallFailed`, so check the cause before offering to retry.

### Following an offline edit

The sample shop runs in memory. To save holds offline, first configure [client persistence and server deduplication](https://fate.technology/guide/persistence). We want to show “Saved on this device” after a local save and confirm the hold only when the server accepts it.

Start the mutation once. In the signed-in session's scope, fork the delivery observer before waiting for the local save. Here `showStatus` updates the counter's status message.

```ts
const saveHold = (id: string, showStatus: (message: string) => void) =>
  Effect.gen(function* () {
    const pending = client.mutations.changeHold({ input: { delta: 1, id }, view: AlbumView });
    const delivery = mutate(() => pending);
    yield* Effect.forkScoped(
      Effect.match(delivery, {
        onFailure: () => showStatus('Could not confirm the hold.'),
        onSuccess: () => showStatus('Hold confirmed.'),
      }),
      { startImmediately: true },
    );
    yield* read(() => pending.locallyPersisted);
  });
```

When `saveHold` finishes successfully, we can show the local save indicator. Keep the session scope open until sign-out. Wrapping just `saveHold` in `Effect.scoped` would stop the delivery observer as soon as the local save finishes. If the save fails, keep the draft. Running `saveHold` again submits another hold. After a reload, read pending changes from `client.persistence`.

Interrupting `mutate` stops waiting for the result. Once the callback has submitted the hold, it can still reach the server, even if fate is waiting for storage when you interrupt. With `persist: false`, observe only the delivery result. The local save promise rejects because you asked fate to skip saving.

## Showing live stock in Effect UI

An Atom is a value that Effect UI can subscribe to. If you already have the client, pass an observer directly to `toAtom`.

```ts
import type { ViewRef } from '@nkzw/fate';
import { toAtom } from 'effect-fate';
import { Atom } from 'effect/reactivity';
import { UiAtom } from 'effect/ui';

const request = toAtom(client.observeRequest(catalog));
const row = Atom.family((ref: ViewRef<'Album'>) =>
  toAtom(client.observeView(AlbumView, ref, { live: true })),
);

const firstTitle = UiAtom.share(
  Atom.readable((get) => {
    const ref = get(request).data?.albums[0];
    if (!ref) {
      return 'Waiting for the catalog';
    }
    const album = get(row(ref));
    return album.status === 'ready' ? album.data.title : 'Title unavailable';
  }),
  { name: 'FirstTitle' },
);
```

Declare `reads: { firstTitle }` on an HTML component and render `h.reads.firstTitle`. The full counter reads every album, adds up the prices and runs the hold mutation from an Effect UI command.

- `observeRequest` loads and retains the catalog. The album references can stay the same when the number of holds changes.
- `observeView` watches the selected fields in fate's cache. Its snapshot is `ready`, `missing` or `error`. Keep the parent request subscribed while displaying its rows. The view observer doesn't fetch missing records. With `live: true` it also subscribes to server updates while observed.
- `toAtom` removes its subscription when the Atom is released. An ongoing request can still finish, for example if another component needs the result.

For background work, `toStream(client.observeRequest(catalog))` gives you the current snapshot and subsequent changes. Ending the Stream releases its subscription. A slow consumer can skip intermediate snapshots, so use it when you care about the latest state.

## Sharing a client with Effect UI commands

We want to try the same counter against two servers. Each counter needs its own client, and the Hold button must write through the same client that displays the stock. We can define the component once and supply the client when we mount it.

In [effect-ui.ts](https://github.com/nkzw-tech/fate/blob/main/example/effect/effect-ui.ts), we use an Effect service called `Shop`. Call `fromService(Shop)` once and group the Atoms in a plain object. Each counter gets its own client when its Layer starts.

```ts
import { Context, Layer } from 'effect';
import { fromService } from 'effect-fate';
import type { Client } from './client.ts';

class Shop extends Context.Service<Shop, Client>()('shop/Client') {}
const shop = fromService(Shop);

const ShopAtoms = {
  album: Atom.family((ref: ViewRef<'Album'>) =>
    shop.observe((client) => client.observeView(AlbumView, ref, { live: true })),
  ),
  catalog: shop.observe((client) => client.observeRequest(catalog)),
};
```

In `firstTitle`, replace `get(request)` with `get(ShopAtoms.catalog)` and `get(row(ref))` with `get(ShopAtoms.album(ref))`. Each Atom creates its observer on first use and unsubscribes when the registry releases it. Adding another request is as simple as adding another property to `ShopAtoms`.

If a read depends on another Atom, you can also pass a factory to `toAtom`, as in `toAtom((get) => get(feed).observeRequest(request))` in the feed starter. When a dependency changes, fate releases the previous subscription before observing the new value.

### Running a mutation from a button

The Hold button needs to know whether the write succeeded. The Atom already shows the updated stock. Use `command` to create an Effect UI `Command.Service`. Give each command a unique string literal so TypeScript can tell its Layer apart from other command Layers. Its Layer gets the client from `Shop` once. Each time the counter runs the command, `run` submits the mutation.

```ts
import { Schema } from 'effect';
import { command } from 'effect-fate';
import { Command, UiSchema } from 'effect/ui';

const Change = { delta: Schema.Literals([-1, 1]), id: Schema.String };
const Message = UiSchema.TaggedEnum({ Clicked: Change, Finished: { message: Schema.String } });

const ChangeHold = command('shop/ChangeHold', Shop, {
  args: Change,
  run: (client, input) => client.mutations.changeHold({ input, view: AlbumView }),
});
```

In the counter's `update` handler, map the outcome to a message. Use `h.isRunning(ChangeHold)` in the view to disable the button while the write is pending.

```ts
Clicked: ($, { delta, id }) =>
  $.run(
    ChangeHold.make({ delta, id }).pipe(
      Command.match({
        onFailure: (error) =>
          Message.Finished({
            message: error._tag === 'Rejected' ? error.message : 'Could not save.',
          }),
        onSuccess: () => Message.Finished({ message: '' }),
      }),
    ),
  ),
```

By default, `onSuccess` receives `undefined`. If the component needs the new count, add `success: Schema.Struct({ held: Schema.Number })` to the command and read `held` in `onSuccess`. The schema describes the result for Effect UI. The fate view still determines which fields the mutation returns.

`Rejected` carries the message from the mutation. `CallFailed` carries only the tag. Use `mutate` directly if you need the original error or cause.

Supply `Shop` once to both Layers. `shop.layer` creates an Atom registry with the client from `Shop`. The `ChangeHold` command gets the same client. If you mount two counters in one `Layer.merge`, use `Layer.fresh` so each counter gets its own registry and sends holds to its own shop.

```ts
export function shopLayer(client: Client) {
  return Layer.fresh(Layer.merge(shop.layer, ChangeHold.layer)).pipe(
    Layer.provide(Layer.succeed(Shop, client)),
  );
}
```

If your app already builds a registry, include `yield* shop.initialValue` in its `initialValues` and use that registry in place of `shop.layer`. You can include several services in the same registry this way.

```ts
import { AtomRegistry } from 'effect/reactivity';

const registry = Layer.unwrap(
  Effect.gen(function* () {
    return AtomRegistry.layerOptions({ initialValues: [yield* shop.initialValue] });
  }),
);
```

Keep the client stable for the lifetime of the Layer. Commands acquire the client once, even when you use `Atom.get(feed)`. When switching accounts, close the old Layer and mount a new one with its own registry.

In [effect-entry.ts](https://github.com/nkzw-tech/fate/blob/main/example/effect/effect-entry.ts) we launch the Layer returned by `mount`. When replacing a counter in the same document, wait for its scope to close first. Removing the HTML alone leaves the old counter listening for stock changes.

```ts
import { Fiber } from 'effect';
import { mount } from './effect-ui.ts';

const root = document.getElementById('root')!;
const fiber = Effect.runFork(Layer.launch(mount(root, client)));

// When leaving the counter
await Effect.runPromise(Fiber.interrupt(fiber));
```
