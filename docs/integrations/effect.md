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

Open `client/src/App.ts` and find `PostView`. When you like a post, the mutation returns that view. The Atom observing the post picks up the new count from fate. The same view receives updates when someone likes the post in another tab.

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

An Atom is a value that Effect UI can subscribe to. In [effect-ui.ts](https://github.com/nkzw-tech/fate/blob/main/example/effect/effect-ui.ts) we make one Atom for the request and one per album.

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
- `toAtom` removes the subscription when the Atom is released. Create the Atoms once per client and scope the registry to the app or session.

For background work, `toStream(client.observeRequest(catalog))` gives you the current snapshot and subsequent changes. Ending the Stream releases its subscription. A slow consumer can skip intermediate snapshots, so use it when you care about the latest state.
