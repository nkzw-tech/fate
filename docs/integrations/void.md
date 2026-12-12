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

For an existing Void project, add the packages directly:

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
  live,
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

To restrict which rows a viewer can read through the template's Drizzle adapter, see [Row-Level Read Access](/integrations/server#row-level-read-access).

## Routes

Define a live stream once in a server-only module:

```ts
// src/fate/live.ts
import { defineLiveStream } from 'void/live';

export const fateStream = defineLiveStream({
  allowAnonymousControl: true,
  id: 'fate',
});
```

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

## Layout

Wrap your app with the Void fate client for your framework. It creates and
provides the fate client through the matching adapter.

::: code-group

```tsx [React]
import { useShared } from '@void/react';
import type { ReactNode } from 'react';
import { VoidFateClient } from 'void-fate/react';
import type { SharedData } from '../src/lib/shared.ts';

export default function Layout({ children }: { children: ReactNode }) {
  const shared = useShared<SharedData>();
  const userId = shared.auth.user?.id;
  const origin = typeof window === 'undefined' ? shared.origin : window.location.origin;

  return (
    <VoidFateClient origin={origin} userId={userId}>
      {children}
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

## Persistence

[Persistence](/guide/persistence) keeps loaded data across page reloads and queues mutations while a user is offline. A Void app needs three pieces: the client setting, a table for mutation receipts, and the server's idempotency store.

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

The client saves data in IndexedDB for the signed-in user, under the key `void-fate:user:<userId>`. Nothing is saved without a `userId` or during server rendering. When the user changes, the previous session stops delivering mutations. That user's saved data and queued mutations stay on the device for their next sign-in.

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
| `navigated`   | The page, showing `preview` while it loads. See [Client Navigations](#client-navigations) for its mode.                                    |
| `missing`     | `missing`.                                                                                                                                 |
| `unavailable` | `unavailable`.                                                                                                                             |

A snapshot that arrives with a client navigation may be older than the browser's data, for example after a mutation, so `FatePage` doesn't use it: client navigations fetch in the browser, and the loader's `prefetch` is wasted work there. To skip it, have your loader return `status: 'navigated'` without prefetching, along with the IDs the page needs, as [`prefetchPage`](#client-navigations) does. If the page reads a missing record, `FatePage` shows `missing`, and other errors reach your app's error boundary.

Pass `available={false}` to show `unavailable` for any status, for example while signed out.

`preview` is usually drawn from data already in the cache, such as the post's card from a list. If it suspends, `FatePage` shows `fallback`, or the nearest `Suspense` boundary when you don't pass one. `FatePage` never draws its own loading UI.

`navigated` pages require `record`, which identifies the record the page shows. When it changes, the page starts fresh. Moving from one post to another shows the preview again and clears an earlier `missing` state. While `record` stays the same, the page keeps its state, and at the same URL its request mode, even when a refresh or an action brings a new snapshot or changes the status between `found` and `navigated`. The new snapshot isn't used, and the page keeps showing the browser's data. Pass `record` on `found` pages too: without it, `FatePage` identifies the page by its snapshot, so each new snapshot starts the page fresh.

### Client Navigations

A server prefetch only helps the first page load. On a client navigation, the browser already has a fate client and most of the data, so running the loader's fate requests on the server again makes the click slower. Instead, the loader returns only what the URL says, and the page's [`prefetch` export](https://void.cloud/guide/pages-routing/loaders#prefetching-client-data) starts the page's fate request in the browser as soon as a `Link` is hovered, pressed or followed.

::: warning TODO: minimum Void version
This flow needs `void` and `@void/react` **TODO: version**, the first releases with [voidzero-dev/void#1168](https://github.com/voidzero-dev/void/pull/1168) (`c.isClientNavigation()`) and [voidzero-dev/void#1169](https://github.com/voidzero-dev/void/pull/1169) (page `prefetch` exports, `prefetch.context` and `router.isPrefetched()`).
:::

Export the page's request and its options from one module, so the page, its `prefetch` and its loader all use the same request key. Give them the same `persist` options too: requests that keep data for different durations aren't shared.

```ts
// src/requests/post.ts
import { PostView } from '../ui/PostCard.tsx';

export const postRequest = (id: string) => ({ post: { id, view: PostView } }) as const;

export const postRequestOptions = { persist: { maxAge: 24 * 60 * 60 * 1000 } } as const;
```

In the loader, use `prefetchPage`. On a full page load, it prefetches like `prefetch`. On a client navigation or a `Link` prefetch of the page, it returns `null` without running your callback, and the loader returns `navigated`:

```ts
// pages/post/[id].server.ts
import type { InferProps } from 'void';
import { defineHandler } from 'void';
import { orMissing, prefetchPage } from 'void-fate/server';
import { postRequest, postRequestOptions } from '../../src/requests/post.ts';
import { PostView } from '../../src/ui/PostCard.tsx';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async (c) => {
  const id = c.req.param('id');
  const result = await prefetchPage(c, async (fate) => {
    const { post } = await fate.request(postRequest(id), postRequestOptions);
    return orMissing(() => fate.readView(PostView, post));
  });

  if (!result) {
    return { id, status: 'navigated' as const };
  }

  const { snapshot, value: post } = result;
  if (!post) {
    c.status(404);
    return { id, snapshot, status: 'missing' as const };
  }
  return { id, snapshot, status: 'found' as const };
});
```

`prefetchPage` calls `c.isClientNavigation()`, which is also `true` for a `Link` prefetch, so the click reuses the prefetched page data. It never calls `c.isPrefetch()`, which would make the click run the loader again.

In the page, export `prefetch` next to the component. Void calls it in the browser when it prefetches the page and when a visit to the page starts:

```tsx
// pages/post/[id].tsx
import { useRequest } from 'react-fate';
import { type FatePageMode, FatePage } from 'void-fate/react';
import type { PagePrefetch } from 'void/routes';
import { postRequest, postRequestOptions } from '../../src/requests/post.ts';
import { PostCard } from '../../src/ui/PostCard.tsx';
import type { Props } from './[id].server.ts';

export const prefetch: PagePrefetch<'/post/[id]'> = ({ context, params }) =>
  context.fate.request(postRequest(params.id), postRequestOptions);

function Post({ id, mode }: { id: string; mode: FatePageMode }) {
  const { post } = useRequest(postRequest(id), { ...postRequestOptions, mode });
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
      {(mode) => <Post id={props.id} mode={mode} />}
    </FatePage>
  );
}
```

`context.fate` comes from `void-fate/prefetch-context`. Set it as the prefetch context in your Vite config, and import its types once so `PagePrefetch` knows about `context.fate`:

```tsx
// vite.config.ts
import { voidReact } from '@void/react/plugin';
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  plugins: [
    voidPlugin(),
    voidReact({ prefetch: { context: 'void-fate/prefetch-context' } }),
    fate({
      module: './src/fate/server.ts',
      transport: 'void',
    }),
  ],
});
```

```ts
// src/env.d.ts
import type {} from 'void-fate/prefetch-context';
```

`context.fate.request` sends the request through your app's `<VoidFateClient>` with `network-only`, so each prefetch refreshes data that an earlier visit cached. It keeps the data from garbage collection for a minute, so a page opened in that time finds it, and the page keeps the data once it mounts. Void doesn't call `prefetch` again for the same page within its [`cacheFor`](https://void.cloud/reference/api/pages#prefetching), and calls it again on the next hover or visit if the request fails. Prefetches use the most recently mounted `<VoidFateClient>`, so render one for the whole app rather than nesting them.

`FatePage` picks the request mode when the page mounts, and keeps it while `record` stays the same. A `navigated` page picks again when its URL changes, to read a `prefetch` for the new URL. On a client navigation where the loader returns `navigated`, `FatePage` asks Void's `router.isPrefetched()` whether the page's `prefetch` is running or ran within its `cacheFor`. That includes the call a visit starts by itself, so most client navigations to a page that exports `prefetch` read `cache-first`:

| How the page was reached                                                                                                                      | Mode                     |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| A full page load (`found`)                                                                                                                    | `cache-first`            |
| A client navigation while the page's `prefetch` is running or within its `cacheFor`                                                           | `cache-first`            |
| A client navigation after the `prefetch` rejected or expired, to a page without a `prefetch` export, or that renders before `prefetch` starts | `stale-while-revalidate` |
| A client navigation whose `prefetch` has a `cacheFor` of `'0s'`                                                                               | `stale-while-revalidate` |
| A client navigation whose loader still returns `found`                                                                                        | `stale-while-revalidate` |

`router.refresh()` and form actions run the loader again, which `prefetchPage` treats as a client navigation, so a `found` page comes back `navigated`. `FatePage` renders both the same way at the same `record` and URL: the page keeps its state and its mode, and its fate data isn't fetched again. Refreshes don't call `prefetch` yet; Void plans to have `router.refresh()` call it, which will refresh the page's fate data too. Until then, keep fate data current with mutations, live updates or `useRefetch`.

::: warning TODO: minimum fate version
Until a `cache-first` read can join an in-flight `network-only` read of the same request ([nkzw-tech/fate#49](https://github.com/nkzw-tech/fate/pull/49)), a page that renders while its prefetch is still loading sends a second request. With **TODO: the fate release that includes #49**, `cache-first` reads the prefetch's request instead of starting another one, and shows its data as soon as it arrives.
:::

In the other cases, `stale-while-revalidate` shows cached data right away and refreshes it in the background. A `'0s'` `cacheFor` uses up the prefetch as the visit starts, so `router.isPrefetched()` is already false when the page renders, and the page fetches its data a second time.

Void runs `prefetch` for the page that the URL matches in the browser, before middleware. If middleware renders another page, or the same page with other params, `router.isPrefetched()` is false, so the page reads `stale-while-revalidate` and the prefetch is wasted. Use [`routing.rewrites`](https://void.cloud/guide/edge/rewrites#client-navigation), which Void applies in the browser, for pages that export `prefetch`.

To keep loaders from prefetching on client navigations by accident, ban the plain `prefetch` helper in page loaders:

```ts
// vite.config.ts
export default defineConfig({
  lint: {
    overrides: [
      {
        files: ['pages/**/*.server.ts'],
        rules: {
          'no-restricted-imports': [
            'error',
            {
              paths: ['void-fate', 'void-fate/server'].map((name) => ({
                importNames: ['prefetch'],
                message:
                  'Use prefetchPage(c, load) so client navigations skip the server prefetch.',
                name,
              })),
            },
          ],
        },
      },
    ],
  },
});
```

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

Void distributes live updates across requests and connected clients. Missed events are not replayed after a reconnect.

## Cloudflare Deployment

From your project root, run:

```sh
vp exec void deploy --platform cloudflare
```

Void provisions resources and deploys directly to your Cloudflare account. See the [Cloudflare integration](/integrations/cloudflare) for setup and migration instructions.
