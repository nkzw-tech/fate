# Void Integration

`void-fate` is the [Void](https://void.cloud) adapter for fate. Deploy your app directly to your own Cloudflare account or to the Void platform with the same integration.

## New Project

For a new Void app, start from the Void template. It includes the client, Void routes, Drizzle setup, live transport, auth wiring, and generated fate client setup.

```sh
vp create fate -- --template void
```

Choose Vue for a server-rendered app or [Effect UI](/integrations/effect) for a single-page app.

```sh
vp create fate -- --template void --framework vue
vp create fate -- --template void --framework effect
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

A feed that requests 100 posts with 100 comments each could load 10,000 comments at once. To [limit the work](/integrations/server#limiting-request-complexity) in one request, add `complexity: { breadth: 300, complexity: 20_000, depth: 20 }` to `createFateServer`. The limits cover the entire batch. They apply when a live update triggers a read, too. Subscribing to a Void topic doesn't select any fields by itself.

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

The starter lets everyone follow posts and comments. For private posts, you need to decide both [who can read the post](/integrations/server#row-level-read-access) and [who can follow changes](/guide/live-views#authorizing-subscriptions). Void handles subscriptions on a separate route. The `onSubscribe` hook above runs your `live.authorize` check on that route and refuses all subscriptions if you haven't defined a policy. Only enable `allowAnonymousControl` on public streams.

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

Let's say a background job updates the number of likes on a post. How do we tell everyone looking at that post? Pass the same stream you used for the live route to `createVoidFatePublisher`.

```ts
import { createVoidFatePublisher } from 'void-fate/server';
import { fateStream } from './live.ts';

const publisher = createVoidFatePublisher(fateStream);

export async function notifyPostChanged(id: string) {
  await publisher.update('Post', id, { changed: ['likes'] });
}
```

Await `publisher.update` so you can handle a failed notification in the job. If your runtime passes you an environment, use `createVoidFatePublisher(fateStream.withEnv(env))`.

In a mutation, keep using `live` from `createVoidFateLive()`. The route waits for the notifications and still returns the mutation result if one fails. Calling `live` outside a route or `withContext` drops the update and logs an error once per instance.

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

Try switching accounts while the next page is loading. With `Suspense` inside `VoidFateClient`, React can disconnect the previous user's live stream and stop sending their queued mutations right away. If you put `Suspense` around the provider, the previous session can stay active until the page loads. In that case, give the boundary a React `key` for each account.

## Client State

Let's keep a comment draft in [client state](/guide/client-state). Even if the loader only fetches the post, it needs the same `clientSchema` as the layout. If the loader omits the schema, fate rejects its snapshot during server rendering.

In `src/client-state.ts`, export one set of options alongside your `schema` and [`defineMutations`](/guide/client-state#typed-mutation-helpers). Pass the generated client type to `ClientOf` so the loader can read both posts and drafts.

```ts
import type { ClientOf } from 'react-fate';
import type { createFateClient } from 'react-fate/client';

export const fateOptions = { clientSchema: schema, clientMutations: defineMutations };
export type AppClient = ClientOf<
  typeof schema,
  ReturnType<typeof defineMutations>,
  ReturnType<typeof createFateClient>
>;
```

In the [React layout](#layout), import `fateOptions` from `../src/client-state.ts` and spread it into `VoidFateClient`. Keep the schema and mutations outside the component. Changing either creates a new client.

```tsx
<VoidFateClient {...fateOptions} origin={origin} userId={userId}>
  <Suspense fallback="Loading…">{children}</Suspense>
</VoidFateClient>
```

Wrap `prefetchPage` once so each loader uses the same options. Each document request still gets a fresh client.

```ts
// src/prefetch.server.ts
import type { CloudContext } from 'void';
import { prefetchPage } from 'void-fate/server';
import { type AppClient, fateOptions } from './client-state.ts';

export function prefetchAppPage<T>(c: CloudContext, load: (fate: AppClient) => T) {
  return prefetchPage(c, load, fateOptions);
}
```

In the [post loader](#prefetching-client-navigations), import `prefetchAppPage` from `../../src/prefetch.server.ts` and use it in place of `prefetchPage`. If you use `prefetch` directly, pass `fateOptions` as its second argument. Register `AppClient` with [`ClientRegistration`](/guide/client-state#client-setup) to give the React hooks the same types.

## Persistence

With [persistence](/guide/persistence), you can reload a page and keep the comment you were writing. You can also submit the comment offline and send it when you're back online. For the second part, you'll need to [save a receipt on the server](#receipts-table) so you can retry the same comment without creating it twice.

### Client

Pass `persistence` to `VoidFateClient` in React. In Vue, create the IndexedDB storage when you create the client.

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

Sign in, open a post and reload the page. The browser saves the data in IndexedDB under `void-fate:user:<userId>`. Nothing is saved during server rendering or without a `userId`. When you switch accounts in the [layout](#layout), fate stops sending the previous user's mutations and keeps them on the device until that user signs in again.

By default, fate queues all server mutations. If you're only saving drafts and cached posts, pass `durableMutations={[]}` to send every mutation immediately. You can skip the receipts table in that case. To queue just likes, pass `durableMutations={['post.like']}`. In Vue, set `durableMutations` on `createFateClient`.

To keep posts for three days, pass an object to `persistence`. You can use the [`createPersistence` options](/guide/persistence#client-setup), choose a `name` for the IndexedDB database and set your own `key`.

```tsx
<VoidFateClient
  origin={origin}
  persistence={{ key: `app:user:${userId}`, maxAge: 3 * 24 * 60 * 60 * 1000 }}
  userId={userId}
>
  {children}
</VoidFateClient>
```

You can also [choose which types to save](/guide/persistence#filtering-server-records). For example, we can keep private messages off disk. Define `filter` outside the component so each render reuses the same client.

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

If a comment is saved but the response never reaches the browser, fate will try to post it again. The receipt lets the server return the comment it already saved. Re-export the table for your database from your schema.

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

Add `createVoidMutationIdempotency` to your fate server before you start queuing mutations in the browser. A server without a receipt store rejects queued mutations.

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

For example, if the user ID is `42`, both the browser and `scope` should use `void-fate:user:42`. If you pass your own `key` to `VoidFateClient`, build the same key on the server from the signed-in user's session. The server rejects queued mutations for a different account.

`createVoidMutationIdempotency` uses SHA-256 for new receipt fingerprints by default. To use HMAC-SHA-256, pass [`receiptKeys`](/guide/persistence#receipt-fingerprints) alongside `db`, `scope` and `table`. The same option works with all three databases.

### PostgreSQL and MySQL

On PostgreSQL and MySQL the new comment and its receipt are saved in the same transaction. If the resolver throws, neither is saved. If the browser sends the same comment again while the first request is still running, the second request waits and gets the original result.

Use `ctx.db` for writes in your resolver. That's the database connection for this transaction. Importing `db` from `void/db` in the resolver would write outside it. Give the Drizzle adapter the same connection so it can read the comment you just created.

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

On D1, the comment can be saved before its receipt. D1 can't keep a transaction open while your resolver runs, so fate reserves the mutation ID first. If a second request comes in while the first is running, the client gets an error and tries again later.

If the first request stopped after saving the comment, a retry can run the resolver again after 30 seconds. You can change that delay with `claimTimeout`. **Make sure running the mutation twice has the same effect as running it once.** For example, give the comment a unique ID on the client and use it to recognize a retry. Setting a field or deleting a record also works. Incrementing a counter or appending another comment without checking the ID can repeat the change.

### Skipping Persistence

If `post.like` increments a counter on D1, you can skip the queue for that call. Use the same option when retrying could repeat an upload, a write to KV or Durable Objects, or a call to another service. Those changes aren't part of the database transaction.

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

Let's render a post at `/post/7`. We'd like the first page to include the title and content, and to return a 404 if the post doesn't exist.

In the page loader, `prefetch` creates a new fate client for this request. We get back the value we return from the callback and a `snapshot` of the data we loaded. We can use the value to choose the HTTP status and pass the snapshot to the page.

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

Why read the post in the loader? `fate.request` gives us a ref for post `7` even if it doesn't exist. Reading that ref would throw `NOT_FOUND`. `orMissing` turns that error into `null` so we can return a 404. Other errors still throw.

Server rendering calls your fate server directly, so `prefetch` uses the request's session. If your fate server's context reads request headers, pass them as `headers` in the second argument.

### Pages

Now let's display the post. If you reload `/post/7`, `FatePage` uses the data we just loaded on the server. If you click a link to the post in the feed, it uses the browser's cache.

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

Pass the mode from `FatePage` to `useRequest`. Here's what you'll see for each `status`.

| Status        | Renders                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `found`       | On a full page load, the page from `snapshot` with `cache-first`, without fetching again. On a client navigation, the same as `navigated`. |
| `navigated`   | The page with `stale-while-revalidate`, showing `preview` while it loads.                                                                  |
| `missing`     | `missing`.                                                                                                                                 |
| `unavailable` | `unavailable`.                                                                                                                             |

Let's say you liked the post just before opening it. The loader might still have the old count. On a client navigation, `FatePage` ignores the loader's snapshot and fetches the post in the browser. [`prefetchPage`](#prefetching-client-navigations) lets us skip the extra work on the server.

If the record is missing, you'll see `missing`. Other errors go to your error boundary. You can also pass `available={false}` to show `unavailable` regardless of the status, for example while signed out.

For `preview`, we can reuse the post card from the feed. If the preview itself suspends, `FatePage` shows your `fallback` or lets the nearest `Suspense` boundary handle it.

Pass the post's ID as `record`. When you go from `/post/7` to `/post/8`, you get a new preview even if the previous post was missing. If you stay on post `7`, the page keeps its state, request mode and browser data through refreshes and actions, even when `status` changes between `found` and `navigated`.

`record` is required for `navigated` pages. Pass it for `found` pages too. Otherwise a new snapshot gives you a fresh page each time.

### Prefetching client navigations

We can start loading the post as soon as someone hovers over its link. First, replace `prefetch` with `prefetchPage` in the React page's loader. On a full page load, it runs the same callback. For a link prefetch or a visit from another page, it returns `null` and leaves the request to the browser. Keep permissions checks outside the callback.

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

Now use `postRequest` in both the page's `prefetch` function and `usePageRequest`. The React Vite plugin gives us `context.fate` when we set `transport: 'void'`. Mount one `VoidFateClient` above the pages in your router.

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

Back in the list of posts, let's tell Void to start loading a post when we hover over its link.

```tsx
import { Link } from '@void/react';

const PostLink = () => (
  <Link href="/post/7" prefetch="hover">
    Read post #7
  </Link>
);
```

Open the network tab, hover over the link and click it. You should see a single request for the post. `usePageRequest` can reuse the request even if it's still loading. The client, selected fields, variables and `persist.maxAge` need to match. If you only loaded part of the post, the page can still refresh it.

The optional `clientProps` lets Void skip the page loader on a visit. Leave it out if you need a server redirect, a permission check or more data from the loader. Always enforce permissions on the fate server.

#### How often should we refresh the post?

By default, a new prefetch makes a network request. To reuse a post you've fetched in the last 30 seconds, change the page's `prefetch` function to pass a third argument.

```tsx
export const prefetch: PagePrefetch<'/post/[id]'> = ({ context, params, signal }) =>
  context.fate.request(signal, postRequest(params.id), { mode: { staleAfter: 30_000 } });
```

fate checks the age on the first read of each visit. If the post needs an update, the prefetch waits for it. `usePageRequest` can show the cached post in the meantime. When Void discards the prefetch, fate releases its data and cancels unused requests. A page that's already using the request keeps it alive.

`usePageRequest` uses the mode from the closest `FatePage`, or the client default outside a page. Pass `{ mode }` to override it. With `network-only`, the page makes its own request. Plain `useRequest` uses the client default unless you pass a mode.

To set the [default request mode](/guide/requests#request-modes) for the app, set the `requestMode` prop on `VoidFateClient` to `{ staleAfter: 60_000 }`. Changing the interval creates a new client. Passing the same interval on each render keeps the existing client.

If the feed and the user menu load together, you can show whichever finishes first. Enable [streaming batched reads](/integrations/server#streaming-batched-reads) on `createFateServer` and pass `streaming` to `VoidFateClient`. Server-side `prefetch` still waits for the full snapshot.

#### Using your own client

If you already have a fate client, pass it to `<VoidFateClient client={client}>` to register it with the router. Your app connects persistence and closes live subscriptions. Change the provider's React `key` when the account changes so private state stays with its owner. If you don't use the react-fate Vite plugin, set `prefetch.context` to `'void-fate/prefetch-context'` in the Void React plugin.

### Hydration

If you saved a post yesterday and reload the page today, `FatePage` uses the server's copy of the post, lists and requests in place of the older data on disk. It keeps any edits or updates that arrived in the browser since the page loaded.

`FatePage` uses `FateHydrate` internally. You can use `FateHydrate` on its own to load a snapshot for part of your component tree. It uses the snapshot on the initial page load and leaves the client alone on later navigations. Use `FatePage` if you also want it to pick the request mode for you.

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

If you leave a tab open on a post and come back later, how does fate know whether to reload the comments? Void keeps track of the last update for each topic, like the comments on post `7`. It can tell whether you missed an update without saving every event.

Void owns the stream, so native `live.session` settings do not apply. For private streams, identify the connection owner and [authorize each subscription](#routes). On Void versions with `revoke`, call `await fateStream.revoke(topic, owner)` to end that owner's subscriptions to a particular topic across tabs. This leaves other topics active. Enforce session lifetime in the Void transport.

By default, Void keeps a hidden tab's stream open for one minute. Set `releaseHiddenAfter` in milliseconds on `VoidFateClient` or the generated `createFateClient`. Pass `0` to close it right away or `false` to keep it open. If you supply your own `EventSource` constructor with `eventSource`, reuse it across renders.

Pass `onLiveStatus` to either client to show one reconnect message for all live views. The callback starts with the first subscription. Replacing it on a React render keeps the same client and stream.

```tsx
<VoidFateClient
  onLiveStatus={(status) => setRetryAt(status.state === 'retrying' ? status.retryAt : null)}
>
  {children}
</VoidFateClient>
```

The shared stream reports `connecting`, `open`, `retrying`, `paused` while waiting for a hidden tab, and `closed` when the last subscription ends or the client closes. `retryAt` is a timestamp in milliseconds. See [Void’s connection status guide](https://void.cloud/guide/live#connection-status).

An open connection doesn't mean every subscription is ready. When you reconnect, fate checks the status of each topic through Void's `onStatus` callback. If you missed a comment, fate refreshes the pages of comments you've loaded. If the post changed, it refreshes the post. Older servers that can't compare topic cursors trigger a refresh every time you resubscribe.

If the server revokes access, fate stops the affected subscription and reports `FORBIDDEN` through `onLiveError`. A list can keep receiving scoped updates if it loses access only to the shared broadcast topic.

## Cloudflare Deployment

From your project root, run:

```sh
vp exec void deploy --platform cloudflare
```

Void provisions resources and deploys directly to your Cloudflare account. See the [Cloudflare integration](/integrations/cloudflare) for setup and migration instructions.
