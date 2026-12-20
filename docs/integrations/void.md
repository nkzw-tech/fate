# Void Integration

`void-fate` is the [Void](https://void.cloud) adapter for fate. Deploy your app directly to your own Cloudflare account or to the Void platform with the same integration.

## New Project

For a new Void app, start from the Void template. It includes the client, Void routes, Drizzle setup, live transport, auth wiring, and generated fate client setup.

```sh
vp create fate -- --template void
```

Use Vue instead of React with:

```sh
vp create fate -- --template void --framework vue
```

## Existing Project

`void-fate` requires Void 1.17.0 or later. Use the same version of `void` and your framework adapter (`@void/react` or `@void/vue`).

::: code-group

```sh [React]
pnpm add @nkzw/fate react-fate void-fate void @void/react
```

```sh [Vue]
pnpm add @nkzw/fate vue-fate void-fate void @void/vue
```

:::

## Vite

Use the framework adapter's Vite plugin with the Void transport:

::: code-group

```tsx [React]
import { voidReact } from '@void/react/plugin';
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  plugins: [
    voidPlugin(),
    voidReact(),
    fate({
      module: './src/fate/server.ts',
      transport: 'void',
    }),
  ],
});
```

```ts [Vue]
import { voidVue } from '@void/vue/plugin';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    voidPlugin(),
    voidVue(),
    fate({
      module: './src/fate/server.ts',
      transport: 'void',
    }),
  ],
});
```

:::

The default routes are `/fate` for requests and `/fate-live` for live updates. Server rendering calls your fate server directly.

## Server Setup

Create a Void live adapter with `createVoidFateLive`, pass its `live` event bus
to `createFateServer`, and export the adapter next to your fate server.

```tsx
import { createFateServer } from '@nkzw/fate/server';
import { createDrizzleSourceAdapter } from '@nkzw/fate/server/drizzle';
import { createVoidFateLive } from 'void-fate/server';
import { db } from 'void/db';
import schema from '../db/schema.ts';
import { createContext } from './context.ts';
import { Root } from './views.ts';

const sources = createDrizzleSourceAdapter({
  db,
  schema,
  views: Root,
});

export const fateLive = createVoidFateLive();
export const { live } = fateLive;

export const fateServer = createFateServer({
  context: ({ request }) => createContext({ request }),
  live: {
    bus: live,
    authorize({ canRead, topic }) {
      return topic.kind === 'entity'
        ? topic.type === 'Post' && canRead()
        : topic.kind === 'connection' && topic.procedure === 'Post.comments' && canRead();
    },
  },
  roots: Root,
  sources,
});
```

Your app can publish live updates through the normal fate live bus:

```tsx
live.update('Post', postId, { changed: ['likes'] });
live.connection('Post.comments', { id: postId }).appendNode('Comment', commentId);
```

Pass `changed` to refresh only those fields, or omit it to refresh the whole selected view.

Void sends IDs and change metadata with live events. Each subscriber fetches the selected fields using its own credentials.

To limit the work in each Void RPC request, add `complexity: { breadth: 300, complexity: 20_000, depth: 20 }` to `createFateServer`. The [native request limits](/integrations/server#limiting-request-complexity) apply to the entire batch, including reads triggered by live events. Void topic subscriptions carry no field selections, so they have no separate selection cost.

To restrict which rows a viewer can read through the template's Drizzle adapter, see [Row-Level Read Access](/integrations/server#row-level-read-access).

## Routes

Define a live stream once in a server-only module:

```ts
// src/fate/live.ts
import { createVoidFateSubscriptionHandler } from 'void-fate/server';
import { defineLiveStream } from 'void/live';
import { fateServer } from './server.ts';

export const fateStream = defineLiveStream({
  id: 'fate',
  onSubscribe: createVoidFateSubscriptionHandler(fateServer),
});
```

Void handles subscriptions separately from fate RPCs. Install `onSubscribe` to enforce `live.authorize` on the stream. Without a policy the hook denies every topic. The starter makes posts and comments public. For private posts, [scope the source and restrict live topics](/integrations/server#row-level-read-access) together. Only enable `allowAnonymousControl` for public streams. See [Authorizing subscriptions](/guide/live-views#authorizing-subscriptions) for root lists and broadcasts.

Add one route for fate RPC requests:

```tsx
// routes/fate.ts
import { defineVoidFateRoute } from 'void-fate/server';
import { fateStream } from '../src/fate/live.ts';
import { fateLive, fateServer } from '../src/fate/server.ts';

export const { GET, POST } = defineVoidFateRoute(fateServer, fateLive, {
  stream: fateStream,
});
```

Add a second route for the live SSE transport:

```tsx
// routes/fate-live.ts
import { defineVoidFateLiveRoute } from 'void-fate/server';
import { fateStream } from '../src/fate/live.ts';

export const { GET, POST } = defineVoidFateLiveRoute(fateStream);
```

### Publishing outside a fate route

In a webhook or background job, use `createVoidFatePublisher` with the same stream as the live route. Await each publish to handle failures. If your runtime supplies an explicit environment, pass `fateStream.withEnv(env)`.

```ts
import { createVoidFatePublisher } from 'void-fate/server';
import { fateStream } from './live.ts';

const publisher = createVoidFatePublisher(fateStream);

export async function notifyPostChanged(id: string) {
  await publisher.update('Post', id, { changed: ['likes'] });
}
```

Keep using `live` from `createVoidFateLive()` in mutations. The route waits for pending publishes and preserves the mutation result if a publish fails. Calling `live` outside a route or `withContext` drops the update and logs an error once per instance.

## Layout

Wrap your app with the Void fate client for your framework. It creates and
provides the fate client through the matching adapter.

::: code-group

```tsx [React]
import { useShared } from '@void/react';
import { Suspense, type ReactNode } from 'react';
import { VoidFateClient } from 'void-fate/react';
import type { SharedData } from '../src/lib/shared.ts';

export default function Layout({ children }: { children: ReactNode }) {
  const shared = useShared<SharedData>();
  const userId = shared.auth.user?.id;
  const origin = typeof window === 'undefined' ? shared.origin : window.location.origin;

  return (
    <VoidFateClient origin={origin} userId={userId}>
      <Suspense fallback="Loading…">{children}</Suspense>
    </VoidFateClient>
  );
}
```

```vue [Vue]
<script setup lang="ts">
import { useShared } from '@void/vue';
import { computed } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import type { SharedData } from '../src/lib/shared.ts';

const shared = useShared<SharedData>();

const fate = computed(() =>
  createFateClient({
    origin: typeof window === 'undefined' ? shared.origin : window.location.origin,
    userId: shared.auth.user?.id,
  }),
);
</script>

<template>
  <FateClient :client="fate">
    <slot />
  </FateClient>
</template>
```

:::

`userId` is optional, but passing it lets the client be recreated when the
signed-in user changes. Browser requests include credentials when a `userId` is
present.

In React, put the page's `Suspense` boundary inside `VoidFateClient`. This lets React commit an account change and disconnect the previous user's live stream and mutation queue while the new page loads. If the boundary wraps the provider, React can keep the previous session active until the new page is ready. When the boundary must wrap the provider, key that boundary by account.

## Client State

Pass your [client schema and mutations](/guide/client-state) to `VoidFateClient` to make client-only data like drafts available before the first read. Define them outside the component so their identities stay stable. Changing either creates a new client.

```tsx
<VoidFateClient clientSchema={schema} clientMutations={defineMutations} persistence userId={userId}>
  {children}
</VoidFateClient>
```

The schema is part of the hydration scope. Pass the same `clientSchema` to `prefetch` and `prefetchPage`, even when the loader only requests server data. Include `clientMutations` if the loader uses them.

```ts
const result = await prefetchPage(c, (fate) => fate.request(request), { clientSchema: schema });
```

Use [`ClientOf` and `ClientRegistration`](/guide/client-state#typed-mutation-helpers) to type the hooks and loader client. Pass `ReturnType<typeof createFateClient>` from `react-fate/client` as the third argument to `ClientOf` to keep the generated server types.

## Persistence

[Persistence](/guide/persistence) keeps loaded data across page reloads and queues mutations while a user is offline. Queuing server mutations requires a table for mutation receipts and the server's idempotency store.

### Client

Pass `persistence` to `VoidFateClient`:

::: code-group

```tsx [React]
<VoidFateClient origin={origin} persistence userId={userId}>
  {children}
</VoidFateClient>
```

```vue [Vue]
<script setup lang="ts">
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import { createPersistence } from '@nkzw/fate/persistence';
import { useShared } from '@void/vue';
import { getVoidFatePersistenceKey } from 'void-fate/persistence';
import { computed, onUnmounted, watch } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import type { SharedData } from '../src/lib/shared.ts';

const shared = useShared<SharedData>();

const fate = computed(() => {
  const userId = shared.auth.user?.id;
  return createFateClient({
    origin: typeof window === 'undefined' ? shared.origin : window.location.origin,
    persistence:
      userId && typeof indexedDB !== 'undefined'
        ? createPersistence({
            key: getVoidFatePersistenceKey(userId),
            storage: createIndexedDBStorage({ name: 'void-fate' }),
          })
        : undefined,
    userId,
  });
});

watch(fate, (_, previous) => previous.persistence?.dispose());
onUnmounted(() => fate.value.persistence?.dispose());
</script>

<template>
  <FateClient :client="fate">
    <slot />
  </FateClient>
</template>
```

:::

The client saves data in IndexedDB for the signed-in user, under the key `void-fate:user:<userId>`. Nothing is saved without a `userId` or during server rendering. When the [layout](#layout) commits a user change, the previous session stops delivering mutations. That user's saved data and queued mutations stay on the device for their next sign-in.

To keep drafts and cached reads on disk while sending all server mutations immediately, pass `durableMutations={[]}`. This requires no receipts table. To queue only certain mutations, list their generated names, such as `durableMutations={['post.like']}`. In Vue, set the same option on `createFateClient`. Omitting the list keeps all server mutations eligible for persistence.

To change the defaults, pass options instead of `true`. They are the same as for [`createPersistence`](/guide/persistence#client-setup), plus `name` for the IndexedDB database and an optional `key`:

```tsx
<VoidFateClient
  origin={origin}
  persistence={{ key: `app:user:${userId}`, maxAge: 3 * 24 * 60 * 60 * 1000 }}
  userId={userId}
>
  {children}
</VoidFateClient>
```

Use [`filter`](/guide/persistence#filtering-server-records) to keep selected server record types in memory. Define the function outside the component so renders reuse the same client.

```tsx
import type { ServerTypeName } from '@nkzw/fate';

const filter = (type: ServerTypeName) => type !== 'PrivateMessage';

function App({ children, userId }: { children: React.ReactNode; userId: string }) {
  return (
    <VoidFateClient persistence={{ filter }} userId={userId}>
      {children}
    </VoidFateClient>
  );
}
```

### Receipts Table

Durable mutations need a table for their receipts. Re-export it from your schema for your database:

::: code-group

```ts [D1]
// db/schema.ts
export { fateMutationReceipts } from 'void-fate/schema-d1';
```

```ts [PostgreSQL]
// db/schema.ts
export { fateMutationReceipts } from 'void-fate/schema-pg';
```

```ts [MySQL]
// db/schema.ts
export { fateMutationReceipts } from 'void-fate/schema-mysql';
```

:::

Then run `vp exec void db generate`, and review and commit the migration.

### Server

Once persistence is on, the client sends mutations durably, and a server without an idempotency store rejects them. Add `createVoidMutationIdempotency` to your fate server:

```ts
// src/fate/server.ts
import { createFateServer } from '@nkzw/fate/server';
import { createVoidMutationIdempotency, getVoidFatePersistenceKey } from 'void-fate/server';
import { db } from 'void/db';
import { fateMutationReceipts } from '../../db/schema.ts';
import type { AppContext } from './context.ts';

export const fateServer = createFateServer({
  idempotency: createVoidMutationIdempotency<AppContext>({
    db,
    scope: (ctx) => (ctx.sessionUser ? getVoidFatePersistenceKey(ctx.sessionUser.id) : ''),
    table: fateMutationReceipts,
  }),
  // context, live, mutations, roots, sources...
});
```

`scope` must return exactly the client's persistence key for the signed-in user. If you pass a custom `key` to `VoidFateClient`, return the same value here. The server rejects mutations from any other scope.

`createVoidMutationIdempotency` uses SHA-256 for new receipt fingerprints by default. To use HMAC-SHA-256, pass [`receiptKeys`](/guide/persistence#receipt-fingerprints) alongside `db`, `scope` and `table`. The same option works with all three databases.

### PostgreSQL and MySQL

On PostgreSQL and MySQL, each durable mutation runs in a database transaction with its receipt. A retry waits for the first attempt to finish and then returns its saved result, and a mutation that throws leaves no changes behind.

The resolver's `ctx.db` is that transaction. Resolvers must write through `ctx.db`, not the `db` imported from `void/db`. When you read results through the Drizzle source adapter, give it the context's database so it sees the mutation's writes:

```ts
const source = createDrizzleSourceAdapter<AppContext>({
  db: (ctx) => ctx.db,
  schema,
  views: Root,
});
```

To build the transaction context differently, pass `transactionContext: (ctx, transaction) => ...`.

On MySQL, persistence keys can be up to 512 characters.

### D1

D1 cannot hold a transaction open while a resolver runs. Instead, the store claims the mutation, runs the resolver, and then saves its receipt. A retry that arrives while the first attempt is still running gets an error, and the client tries again later.

If a request stops after the resolver ran but before the receipt was saved, a retry 30 seconds later runs the resolver again. On D1, a durable mutation must be safe to run twice. Setting a field, deleting a record, or inserting a record with a client-generated ID are safe. Adding to a count, appending without an ID, or sending a message are not. Adjust the delay with `claimTimeout`.

### Skipping Persistence

Writes outside your database aren't part of the receipt, so a retry can repeat them. Pass `persist: false` for mutations that upload to Void storage, write to KV or Durable Objects, call other services, or, on D1, aren't safe to repeat:

```tsx
await fate.mutations.post.like({
  input: { id: post.id },
  persist: false,
});
```

The same option works with `fate.actions`. See [Skipping Persistence](/guide/persistence#skipping-persistence).

### Cleaning Up Receipts

Receipts stay until a day after their mutation expires. About one in 100 new mutations also deletes expired receipts. To clean up on a schedule instead, add a cron job and pass `pruneProbability: 0` to `createVoidMutationIdempotency`:

```ts
// crons/fate-mutation-receipts.ts
import { defineScheduled } from 'void';
import { deleteExpiredFateMutationReceipts } from 'void-fate/server';
import { db } from 'void/db';
import { fateMutationReceipts } from '../db/schema.ts';

export const cron = '0 4 * * *';

export default defineScheduled(() =>
  deleteExpiredFateMutationReceipts({ db, table: fateMutationReceipts }),
);
```

## Server Rendering

Prefetch a page's data in its loader with `prefetch`. It creates a fresh fate client for the request, runs your callback, and returns a `snapshot` of everything it loaded along with the callback's return value:

```ts
// pages/post/[id].server.ts
import type { InferProps } from 'void';
import { defineHandler } from 'void';
import { type FatePageStatus, orMissing, prefetch } from 'void-fate/server';
import { PostView } from '../../src/ui/PostCard.tsx';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async (c) => {
  const id = c.req.param('id');
  const { snapshot, value: post } = await prefetch(async (fate) => {
    const { post } = await fate.request({ post: { id, view: PostView } });
    return orMissing(() => fate.readView(PostView, post));
  });

  if (!post) {
    c.status(404);
  }

  const status: FatePageStatus = post ? 'found' : 'missing';
  return { id, snapshot, status };
});
```

A root requested by ID returns a ref even when the record doesn't exist, and reading that ref throws a `NOT_FOUND` error. `orMissing` runs a read and returns `null` for missing records instead. Other errors are rethrown.

Server rendering calls your fate server directly, so `prefetch` uses the request's session. If your fate server's context reads request headers, pass them as `headers` in the second argument.

### Pages

`FatePage` renders a page from the loader's snapshot on a full page load, and from the browser's own data on client navigations:

```tsx
// pages/post/[id].tsx
import { useRequest } from 'react-fate';
import { type FatePageMode, FatePage } from 'void-fate/react';
import { PostCard, PostView } from '../../src/ui/PostCard.tsx';
import type { Props } from './[id].server.ts';

function Post({ id, mode }: { id: string; mode: FatePageMode }) {
  const { post } = useRequest({ post: { id, view: PostView } }, { mode });
  return <PostCard detail post={post} />;
}

export default function PostPage({ id, snapshot, status }: Props) {
  return (
    <FatePage
      missing={<NotFound />}
      preview={<PostPreview id={id} />}
      record={id}
      snapshot={snapshot}
      status={status}
      unavailable={<SignIn />}
    >
      {(mode) => <Post id={id} mode={mode} />}
    </FatePage>
  );
}
```

Pass the request mode to `useRequest`. `FatePage` renders depending on `status`:

| Status        | Renders                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `found`       | On a full page load, the page from `snapshot` with `cache-first`, without fetching again. On a client navigation, the same as `navigated`. |
| `navigated`   | The page with `stale-while-revalidate`, showing `preview` while it loads.                                                                  |
| `missing`     | `missing`.                                                                                                                                 |
| `unavailable` | `unavailable`.                                                                                                                             |

A snapshot that arrives with a client navigation may be older than the browser's data, for example after a mutation, so `FatePage` doesn't use it: client navigations fetch in the browser, and the loader's `prefetch` is wasted work there. If the page reads a missing record, `FatePage` shows `missing`, and other errors reach your app's error boundary.

Pass `available={false}` to show `unavailable` for any status, for example while signed out.

`preview` is usually drawn from data already in the cache, such as the post's card from a list. If it suspends, `FatePage` shows `fallback`, or the nearest `Suspense` boundary when you don't pass one. `FatePage` never draws its own loading UI.

`navigated` pages require `record`, which identifies the record the page shows. When it changes, the page starts fresh. Moving from one post to another shows the preview again and clears an earlier `missing` state. While `record` stays the same, the page keeps its state and its request mode, even when a refresh or an action brings a new snapshot or changes the status between `found` and `navigated`. The new snapshot isn't used, and the page keeps showing the browser's data. Pass `record` on `found` pages too: without it, `FatePage` identifies the page by its snapshot, so each new snapshot starts the page fresh.

### Prefetching client navigations

For React pages that read from fate in the browser, use `prefetchPage` in the loader. It runs the same callback as `prefetch` on a full load and returns `null` for a client navigation or link prefetch. Keep any authorization checks outside the callback.

```ts
// pages/post/[id].server.ts
import { defineHandler, type InferProps } from 'void';
import { orMissing, prefetchPage } from 'void-fate/server';
import { PostView } from '../../src/ui/PostCard.tsx';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async (c) => {
  const id = c.req.param('id');
  const result = await prefetchPage(c, async (fate) => {
    const { post } = await fate.request({ post: { id, view: PostView } });
    return orMissing(() => fate.readView(PostView, post));
  });
  if (!result) {
    return { id, snapshot: null, status: 'navigated' } as const;
  }
  if (!result.value) {
    c.status(404);
    return { id, snapshot: null, status: 'missing' } as const;
  }
  return { id, snapshot: result.snapshot, status: 'found' } as const;
});
```

Use the same request in the page's `prefetch` export and in `usePageRequest`. The React Vite plugin supplies `context.fate` when you set `transport: 'void'`. Mount one `VoidFateClient` above the pages in your router.

```tsx
// pages/post/[id].tsx
import { FatePage, usePageRequest } from 'void-fate/react';
import type { PageClientProps, PagePrefetch } from 'void/routes';
import { PostCard, PostView } from '../../src/ui/PostCard.tsx';
import type { Props } from './[id].server.ts';

const postRequest = (id: string) => ({ post: { id, view: PostView } });

export const prefetch: PagePrefetch<'/post/[id]'> = ({ context, params, signal }) =>
  context.fate.request(signal, postRequest(params.id));

export const clientProps: PageClientProps<'/post/[id]'> = ({ params }) => ({
  id: params.id,
  snapshot: null,
  status: 'navigated',
});

function Post({ id }: { id: string }) {
  const { post } = usePageRequest(postRequest(id));
  return <PostCard detail post={post} />;
}

export default function PostPage(props: Props) {
  return (
    <FatePage
      {...props}
      missing={<NotFound />}
      preview={<PostPreview id={props.id} />}
      record={props.id}
      unavailable={<SignIn />}
    >
      <Post id={props.id} />
    </FatePage>
  );
}
```

Set `requestMode` on `VoidFateClient` to choose a [default request mode](/guide/requests#request-modes), for example by passing `{ staleAfter: 60_000 }`. Equivalent inline values keep the same client. Changing the policy creates a new client.

`usePageRequest` inherits the nearest `FatePage` mode and uses the client default outside a page. Pass `{ mode }` to override the inherited mode. During a Void prefetch visit, the hook shares the visit's revalidation unless the effective mode is `network-only`. Plain `useRequest` uses the client default unless you pass a mode.

If your app already owns a fate client, pass it to `<VoidFateClient client={client}>`. This registers that same instance with the router. Your app remains responsible for connecting persistence and closing live subscriptions. Change the provider’s React `key` when the account changes so private local state stays with its owner. Without the react-fate Vite plugin, set `prefetch.context` to `'void-fate/prefetch-context'` in the Void React plugin.

When Void releases a prefetch, fate cancels pending requests that the page did not use. A request shared with a page keeps running.

A new prefetch normally makes a network request. To reuse a recent result, pass `{ mode: { staleAfter: 30_000 } }` as the third argument to `context.fate.request`. Each visit checks the age on its first read. If the data needs refreshing, the prefetch waits for the refresh while `usePageRequest` can display cached data.

The optional `clientProps` export lets Void skip the page loader on a visit. Omit it when you need a server redirect, permissions check or other loader data. Always enforce permissions in the fate server.

The browser shares pending and completed requests for the same client, selection, variables and `persist.maxAge` during the visit. A partial prefetch still lets the page revalidate. Void releases the prefetched data when it discards the prefetch, and mounted readers keep their own data alive.

### Hydration

On a full page load, the page's snapshot takes precedence over data `VoidFateClient` restored from disk, which is older. The snapshot replaces restored fields, lists and requests, and keeps anything the browser fetched, wrote or mutated since the page loaded.

`FatePage` hydrates the snapshot with `FateHydrate`, which you can also use on its own for a part of your tree that reads a snapshot. `FateHydrate` doesn't pick a request mode: requests inside it read the snapshot on a full page load, and on client navigations it leaves the client as it is. Prefer `FatePage`, which passes its children the right mode for each case.

### Security

- Render through `VoidFateClient`, which gives each server render its own fate client. A client shared between requests would mix data between users.
- The snapshot contains everything `load` fetched with the request's session and the `headers` you pass `prefetch`, and is sent to the browser. Only forward the requesting user's own credentials.
- Don't prerender or cache pages that call `prefetch` with a session, for example with ISR. The cached HTML and snapshot would show one user's data to others.

## Custom Paths

The default route pair is `/fate` and `/fate-live`. If your Void app uses
different paths, update your route filenames and configure the matching client paths.

::: code-group

```tsx [React]
<VoidFateClient livePath="/custom-fate-live" origin={origin} rpcPath="/custom-fate" userId={userId}>
  {children}
</VoidFateClient>
```

```vue [Vue]
<script setup lang="ts">
const fate = computed(() =>
  createFateClient({
    livePath: '/custom-fate-live',
    origin,
    rpcPath: '/custom-fate',
    userId,
  }),
);
</script>

<template>
  <FateClient :client="fate">
    <slot />
  </FateClient>
</template>
```

:::

Make sure your route filenames match the paths passed to the client.

## Live Transport

Void distributes live updates across requests and connected clients. It tracks a cursor per topic without storing event history.

Void owns the stream, so native `live.session` settings do not apply. For private streams, identify the connection owner and [authorize each subscription](#routes). On Void versions with `revoke`, call `await fateStream.revoke(topic, owner)` to end that owner's subscriptions to a particular topic across tabs. This leaves other topics active. Enforce session lifetime in the Void transport.

Pass `eventSource` to `VoidFateClient` or the generated `createFateClient` to supply your own `EventSource` constructor. Keep the constructor stable across renders. Use `releaseHiddenAfter` to change how long Void keeps a hidden tab's stream open. The default is 60,000 milliseconds. Pass `0` to release it immediately or `false` to keep it open.

Pass `onLiveStatus` to either client to show one reconnect message for all live views. The callback starts with the first subscription. Replacing it on a React render keeps the same client and stream.

```tsx
<VoidFateClient
  onLiveStatus={(status) => setRetryAt(status.state === 'retrying' ? status.retryAt : null)}
>
  {children}
</VoidFateClient>
```

The shared stream reports `connecting`, `open`, `retrying`, `paused` while waiting for a hidden tab, and `closed` when the last subscription ends or the client closes. `retryAt` is a timestamp in milliseconds. See [Void’s connection status guide](https://void.cloud/guide/live#connection-status).

An open stream can still have individual topics retrying or refused. When a subscription resumes, fate uses Void's per-topic `onStatus` callback to refresh the record or loaded list window if Void reports missed events. With an older server that cannot compare topic cursors, the client requests a refresh on every successful resubscription.

If the server revokes access, fate stops the affected subscription and reports `FORBIDDEN` through `onLiveError`. A list can keep receiving scoped updates if it loses access only to the shared broadcast topic.

## Cloudflare Deployment

From your project root, run:

```sh
vp exec void deploy --platform cloudflare
```

Void provisions resources and deploys directly to your Cloudflare account. See the [Cloudflare integration](/integrations/cloudflare) for setup and migration instructions.
