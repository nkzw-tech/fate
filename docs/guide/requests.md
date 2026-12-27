# Requests

## Requesting Lists

The `useRequest` hook can be used to declare our data needs for a specific screen or component tree. At the root of our app, we can request a list of posts like this:

```tsx
import { useRequest } from 'react-fate';
import { PostCard, PostView } from './PostCard.tsx';

export function App() {
  const { posts } = useRequest({ posts: { list: PostView } });
  return posts.map((post) => <PostCard key={post.id} post={post} />);
}
```

This component suspends or throws errors, which bubble up to the nearest error boundary. Wrap your component tree with `ErrorBoundary` and `Suspense` components to show error and loading states:

```tsx
import { Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { useFateClient } from 'react-fate';

export function Feed() {
  const client = useFateClient();

  return (
    <ErrorBoundary
      fallbackRender={({ resetErrorBoundary }) => (
        <button onClick={() => resetErrorBoundary()}>Try again</button>
      )}
      onReset={() => client.clearFailedReads()}
    >
      <Suspense fallback={<div>Loading…</div>}>
        <App />
      </Suspense>
    </ErrorBoundary>
  );
}
```

Let's say we lost our internet connection while loading the posts. Once we're back online we can click “Try again”. Before React renders `App` again, `client.clearFailedReads()` tells fate to retry failed requests and view reads. It keeps the data we already have and any requests that are still loading. Other error boundaries keep showing their fallback until you reset them.

[Field errors](/guide/views#handling-field-errors) stored alongside partial data remain cached. Refresh the affected fields or update them with a successful write to clear those errors.

For native HTTP errors, import `FateRequestError` from `@nkzw/fate`, `react-fate` or `vue-fate`. Check `error instanceof FateRequestError` to access its `code`, `status` and `issues`. For GraphQL, use [`GraphQLRequestError`](/integrations/graphql#errors-and-partial-results).

> [!NOTE]
>
> fate batches requests made together. With tRPC, configure [HTTP Batch Link](https://trpc.io/docs/client/links/httpBatchLink) to send them in one network request.

## Requesting Objects by ID

If you want to fetch data for a single object instead of a list, you can specify the `id` and the associated `view` like this:

```tsx
const { post } = useRequest({
  post: { id: '12', view: PostView },
});
```

If you want to fetch multiple objects by their IDs, you can use the `ids` field:

```tsx
const { posts } = useRequest({
  posts: { ids: ['6', '7'], view: PostView },
});
```

What if the server only returns post `6`? You still get two refs in the order you requested them. If post `7` isn't in the cache, reading the second ref throws `NOT_FOUND`. fate remembers that result until you write the post, [invalidate it](/guide/actions#invalidating-records) or fate removes it from memory. Pass `mode: 'network-only'` to try again right away.

If you already had post `7` in the cache, you can still read it. A `cache-first` request fetches any missing or stale fields.

## Other Types of Requests

For queries such as the current user, use the root name and a view:

```tsx
const { viewer } = useRequest({
  viewer: { view: UserView },
});
```

## Request Arguments

You can pass arguments to `useRequest` calls. This is useful for pagination, filtering, or sorting. For example, to fetch the first 10 posts, you can do the following:

```tsx
const { posts } = useRequest({
  posts: {
    args: { first: 10 },
    list: PostView,
  },
});
```

Lists with different filters or sorting arguments stay separate. Loading another page extends the same list. Views that select the same objects share their cached data, and fate fetches any missing fields.

## Request Modes

`useRequest` supports different request modes to control caching and data freshness. The available modes are:

- `cache-first` (_default_): Returns data from the cache when available and fresh. Fetches missing data and data marked stale by [list invalidation](/guide/actions#invalidating-lists) or [record invalidation](/guide/actions#invalidating-records).
- `stale-while-revalidate`: Returns data from the cache and simultaneously fetches fresh data from the network.
- `{ staleAfter: 60_000 }` returns complete cached data immediately and refreshes it in the background once its last full fetch is at least 60 seconds old.
- `network-only`: Always fetches data from the network, bypassing the cache.
- `cache-only` (React): Observes cached data without fetching or suspending. Returns `undefined` when the selection is missing.

Let's say we want to refresh our list of posts when someone returns to the app after a minute. We can make this the default for the entire app by setting `requestMode` on `createFateClient` or `createClient`.

```ts
const fate = createFateClient({ requestMode: { staleAfter: 60_000 }, url: '/fate' });
```

This applies to `fate.request`, `fate.observeRequest` and `useRequest` in React and Vue. You can use any of the modes above except `cache-only` as the default.

If we want to refresh the posts every time we open the feed, we can override the default for this request.

```tsx
const { posts } = useRequest(
  {
    posts: { list: PostView },
  },
  {
    mode: 'stale-while-revalidate',
  },
);
```

### How often does fate refresh the list?

When another component mounts with the same `network-only` or `stale-while-revalidate` request, it shares a request that's still in flight or starts a fresh one.

If a `cache-first` request is missing data, it can wait for either of those requests, too. The selection, arguments and `persist.maxAge` have to match. If the shared request fails, the `cache-first` request tries once on its own.

You can keep the posts on disk for a day and still refresh them after a minute.

```ts
await fate.request(request, {
  mode: { staleAfter: 60_000 },
  persist: { maxAge: 86_400_000 },
});
```

Open the feed again after 30 seconds and you'll see the cached posts. Come back after two minutes and you'll see the same posts while fate fetches an update. Leave the feed open and nothing happens at the one-minute mark. fate checks the age when you read the data or mount the component.

`staleAfter` takes a non-negative integer in milliseconds. Passing `0` works like `stale-while-revalidate`. Missing data still has to load, and invalidating the list tells fate to refresh it even if you just fetched it.

What if someone likes a post? The like count can change without telling us whether there are new posts. That's why fate measures the time since it last fetched the whole request. Other requests, mutations, live updates and local writes don't restart the clock. Restoring a saved request keeps its original fetch time. If fate doesn't know when the data was fetched, as with server-rendered data, it shows what it has and refreshes in the background. `cache-first` ignores age.

For screens that also work offline, switch the same hook to `cache-only`:

```tsx
const result = useRequest(
  { viewer: { view: ViewerView } },
  { mode: isOnline ? 'network-only' : 'cache-only' },
);
const viewer = useView(ViewerView, result?.viewer);
```

Cache-only results stay subscribed to cache changes. Their refs read selected fields, including deferred fields, from the cache. Switching offline bypasses a pending Suspense gate immediately, so the component can keep its local state and render its offline UI. The existing network modes keep their required result type; modes that can be `cache-only` return an optional result.

## Refreshing Requests

To refresh posts already displayed by `useRequest`, call `useRefetch` with the same request:

```tsx
import { useRefetch } from 'react-fate';
import { PostView } from './PostCard.tsx';

export function RefreshButton() {
  const refetch = useRefetch({ posts: { list: PostView } });

  return <button onClick={() => refetch().catch(reportError)}>Refresh posts</button>;
}
```

`refetch()` fetches fresh data while the current posts stay visible. Its promise resolves with the new result or rejects on failure. Replace `reportError` with your app's error handler. Vue has the same [refresh API](/guide/vue#refreshing-requests).

## Timeouts and Cancellation

You can limit how long a request waits by passing a `timeout` in milliseconds:

```tsx
const { posts } = useRequest({ posts: { list: PostView } }, { timeout: 10_000 });
```

Requests have no timeout by default. When a network request times out, `useRequest` sends a `TimeoutError` to your error boundary. Retrying starts a new timeout.

In React, a `cache-only` read that times out while restoring saved data continues to return the cached result or `undefined`. It stays subscribed, so the result can still appear if another reader loads it. With `client.observeRequest`, you can inspect the timeout in `getSnapshot().error`.

To cancel a request, pass an `AbortSignal` and call `abort()` when the result is no longer needed:

```tsx
const controller = new AbortController();
const request = client.request({ posts: { list: PostView } }, { signal: controller.signal });

controller.abort();

try {
  await request;
} catch (error) {
  // Handle cancellation or a failed request.
}
```

Cancellation rejects with `signal.reason`, usually an `AbortError`. If callers share a request, cancelling one does not cancel the others.

You can also use `timeout` and `signal` with `useRefetch` and Vue requests. Keep the signal stable when passing it to a hook. These options apply to the request, including its background refresh, rather than later pagination or mutation calls.

## Cache Lifetime

fate keeps a screen's data in memory while its `useRequest` is mounted. After you leave, it keeps the 10 most recently released requests so navigating back can reuse their data.

You can change that number when creating the client:

```tsx
const fate = createClient({
  gcReleaseBufferSize: 20,
  roots,
  transport,
  types,
});
```

Set `gcReleaseBufferSize` to `0` to release data as soon as a screen unmounts. If data has been collected, the next request fetches it again.

If you type “fate” into a search box, you probably don't want to keep the suggestions for “f”, “fa” and “fat” around. Pass `retention: 'mounted'` to skip the buffer for this request.

```tsx
const suggestions = useRequest(searchRequest(query), { retention: 'mounted' });
```

When you type the next letter or leave the page, fate can free the previous suggestions the next time it collects unused data. Other components can still keep the same records in memory, and requests with the default settings still use the buffer. You can use `retention` with any request mode, including `cache-only`. It doesn't affect what fate fetches or saves to disk.

You can use this option with `useRequest` in React and Vue, `usePageRequest` in Void, and `client.observeRequest`. An observer releases its hold when the last subscriber leaves.

Outside a component, use `retain` when you need to keep a request's data in memory:

```tsx
const request = { posts: { list: PostView } };
const retained = fate.retain(request);

try {
  const { posts } = await fate.request(request);
  // Use posts while this request is retained.
} finally {
  retained.dispose();
}
```

Use `fate.retain(request, { retention: 'mounted' })` to skip the release buffer when you call `dispose()`.

## SSR and Hydration

Create a separate fate client for each server request and load the route's data before rendering:

```tsx
const fate = createFateClient();
await fate.request({ post: { id: '12', view: PostView } });

return {
  fate: fate.dehydrate(),
};
```

Pass the snapshot through your framework's loader or server component props. In the browser, hydrate the client before rendering:

```tsx
const fate = createFateClient();
fate.hydrate(loaderData.fate);

hydrateRoot(
  document,
  <FateClient client={fate}>
    <App />
  </FateClient>,
);
```

`cache-first` requests can now use the server's data without refetching. Await preloading before calling `dehydrate`.

Generated clients set a hydration scope automatically. When creating a client manually, set `hydrationScope` and change it when deploying incompatible data models:

```tsx
const fate = createClient({
  hydrationScope: 'storefront-v2',
  // ...
});
```

Let's say you open a post you read yesterday. The [saved copy](/guide/persistence) on your device still has the old title. Calling `hydrate` replaces it with the title from the server. If you've already edited the title in this tab, fate keeps your edit.

By default, fate fills in missing data and keeps what you've fetched or changed in the browser since the page loaded. To replace those values with the server's data, pass `merge: 'replace'`.

```tsx
fate.hydrate(loaderData.fate, { merge: 'replace' });
```

You can call `hydrate` again as you navigate between pages. If a request is still loading, its response takes precedence when it arrives. `merge: 'replace'` throws while requests are pending.

If you've liked a post optimistically, you'll keep seeing your like. fate applies the server's data underneath the optimistic update, so the mutation can still succeed or roll back as usual.

Snapshots from different hydration scopes cannot be combined. Keep each user's server client and snapshot separate.

### Selective Hydration in React

Let's say the server rendered a post with three likes. Before React finishes hydrating the `LikeButton` inside a `Suspense` boundary, a live update brings the count to four. To make sure the first render matches the HTML, pass the same data to `hydrate` and `FateClient`.

```tsx
const state = loaderData.fate;
const fate = createFateClient();
fate.hydrate(state);

hydrateRoot(
  document,
  <FateClient client={fate} hydrationState={state}>
    <App />
  </FateClient>,
);
```

React first renders the button with three likes, then updates it to four. Requests that need to fetch new data can do so once the component has hydrated.

Keep the same snapshot on the provider for the lifetime of the hydrated tree. The provider retains a separate copy of the server cache so delayed boundaries can still read it. This works with preloaded SSR data that covers the rendered content.

The snapshot applies to the React request and view hooks. If you pass an explicit client to a view hook, an enclosing provider for that client supplies its snapshot. Direct reads from the client or its store still read the live cache.

## Observing Request State

Outside React or Vue components, `fate.observeRequest(request, options)` provides request state through `getSnapshot()` and `subscribe(listener)`:

```ts
const observer = fate.observeRequest(request, { mode: 'stale-while-revalidate' });
const unsubscribe = observer.subscribe(() => {
  console.log(observer.getSnapshot());
});

// Stop observing when the consumer is disposed.
unsubscribe();
```

The snapshot contains `data`, `error`, `isFetching`, `status`, and `refetch`. Data contains the same refs as `useRequest`. During a refresh, cached data stays available and `isFetching` is true. A failed refresh sets `error` and keeps the previous data.

If you use `isFetching` to show a spinner, you might see it briefly even when the posts are already cached. It tells you when the observer is working on a request. You can't use it to tell whether fate fetched every field from the server or whether the server has applied a pending mutation.

After a known change, use [record invalidation](/guide/actions#invalidating-records) to mark cached fields stale. The next `cache-first` request refreshes the fields it selects. Use [optimistic reconciliation](/integrations/server#optimistic-reconciliation) to identify pending mutations already reflected in a server snapshot.

Reading a snapshot does not start a request. The first subscription starts an enabled request and retains its data; the last unsubscribe releases it. Use `enabled: false` to disable fetching, or `mode: 'cache-only'` to observe cached data without fetching missing fields. The possible statuses are:

| Status     | Meaning                                                          |
| ---------- | ---------------------------------------------------------------- |
| `disabled` | The request is not enabled.                                      |
| `missing`  | Data is missing after a cache-only read or a successful request. |
| `pending`  | The initial request is loading.                                  |
| `ready`    | Data is available.                                               |
| `error`    | The initial request failed.                                      |

`observer.getSnapshot().refetch()` returns a promise and requires an enabled request that isn't cache-only. Handle its rejected promise in the calling code.

## Observing network activity

What if we want to show a single loading indicator at the top of our app? Register a listener with `fate.onOperation` when you create the client. We can show the indicator when the first operation starts and hide it when the last one finishes.

```ts
let pending = 0;
const unsubscribe = fate.onOperation(({ kind, name, select }) => {
  if (++pending === 1) {
    loading.show();
  }
  const start = performance.now();

  return ({ error }) => {
    if (--pending === 0) {
      loading.hide();
    }
    metrics.record({ kind, name, select, duration: performance.now() - start, error });
  };
});
```

If two components share the same request for posts, `pending` goes up by one. If fate sends the posts and the current user together in one HTTP request, it goes up by two. The listener runs in a microtask for each operation sent to the transport, including separate reads for aliases, background refreshes and retries. Cache hits, local mutations and live subscriptions don't count.

For `byId`, `name` is the type, for example `Post`. For queries, lists and mutations, it's the procedure name. `select` contains the requested field paths, including the fields returned by a mutation. You can log this read-only array without logging arguments, IDs or mutation inputs.

The function you return receives `{}` on success or `{ error }` if the operation failed or was canceled. It reports what happened at the transport even if a field error boundary lets you show part of the result. Canceling one of two shared reads leaves the operation running for the other reader.

Call `unsubscribe()` to stop observing new operations. Completion callbacks for operations already started still run.

## Aliases

Use `alias(sourceField, selection)` to select one schema field under multiple
result names, with independent arguments:

```ts
const GamesView = view<User>()({
  activeGames: alias('games', {
    args: { first: 20, status: 'Active' },
    items: { node: GameView },
    pagination: { hasNext: true, nextCursor: true },
  }),
  waitingGames: alias('games', {
    args: { first: 20, status: 'Waiting' },
    items: { node: GameView },
  }),
  displayName: alias('name', true),
});

const request = { currentUser: alias('viewer', { view: GamesView }) };
```

The result uses the names you choose, while fate keeps data with the same source field and arguments shared in the cache. Different filters keep separate lists and pagination. `id` and `__typename` cannot be used as alias names.

GraphQL can request these variants in one operation. Other transports may make separate reads. Selecting multiple argument variants in a single mutation currently requires a transport with native alias support, such as GraphQL.
