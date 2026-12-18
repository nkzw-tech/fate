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
<ErrorBoundary FallbackComponent={ErrorComponent}>
  <Suspense fallback={<div>Loading…</div>}>
    <App />
  </Suspense>
</ErrorBoundary>
```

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

If the server omits an ID, fate still returns its ref in the requested order. If the client has no cached record for that ID, reading the ref throws `NOT_FOUND`. The client remembers the miss in memory until the record is written, [invalidated](/guide/actions#invalidating-records), or garbage-collected. Use `network-only` to check again immediately.

An omitted ID leaves an existing record intact. A `cache-first` request can still read cached fields and will retry missing or stale fields.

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

Set `requestMode` on `createClient` or a generated `createFateClient` to choose a default for `fate.request`, `fate.observeRequest` and React and Vue's `useRequest`. The default is `cache-first`. All modes except `cache-only` are available as client defaults.

```ts
const fate = createFateClient({ requestMode: { staleAfter: 60_000 }, url: '/fate' });
```

Pass `mode` to override the client default for one request.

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

When another component mounts with the same `network-only` or `stale-while-revalidate` request, it shares a request that's still in flight or starts a fresh one.

A `cache-first` request that's missing data also waits for a `network-only` or `stale-while-revalidate` request that's in flight, if it has the same selection, args and persist `maxAge`. If that request fails, the `cache-first` request fetches once on its own.

To limit background refreshes, pass a duration in milliseconds as the mode itself. For example, keep a saved request for a day and reuse a fresh result for a minute.

```ts
await fate.request(request, {
  mode: { staleAfter: 60_000 },
  persist: { maxAge: 86_400_000 },
});
```

The duration is a non-negative integer. Zero behaves like `stale-while-revalidate`. Missing data still waits for a fetch, and explicit invalidation takes precedence. Age is checked on a new read or mount. There is no timer or polling.

fate tracks the last full fetch of that request. A different selection, a mutation, a live event or a local write can update the displayed fields without renewing the whole request. Restoring a saved request preserves its fetch time. Data with unknown age, including an SSR snapshot, renders immediately and refreshes in the background. The default `cache-first` mode continues to ignore age.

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

Requests have no timeout by default. A timeout raises a `TimeoutError`, which `useRequest` sends to your error boundary. Retrying starts a new timeout.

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

Set `gcBufferCacheOnly: false` to reserve release buffer slots for network selections and explicit retainers. Cache-only projections still retain data while mounted. When a projection shares the exact selection of a network reader, the shared entry stays eligible for buffering. The default is `true`.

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

By default, hydration adds missing data and preserves values already in the browser cache. Data restored from [persistence](./persistence.md) is older than a snapshot from the current page load, so the snapshot replaces it, while data fetched, written or mutated since is kept. To replace existing values with the snapshot instead, pass `merge: 'replace'`:

```tsx
fate.hydrate(loaderData.fate, { merge: 'replace' });
```

With client-side routing, a long-lived browser client can hydrate each route's snapshot while other requests are still in flight. The snapshot only fills data the client doesn't have yet, and in-flight responses overwrite it when they arrive. `merge: 'replace'` throws while requests are pending.

Hydration can also run while optimistic updates are active. The snapshot merges into the confirmed data beneath them, and they still commit or roll back as usual.

Snapshots from different hydration scopes cannot be combined. Keep each user's server client and snapshot separate.

### Selective Hydration in React

If your server-rendered app uses Suspense boundaries that can hydrate at different times, pass the original snapshot to the React provider as well:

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

If the live cache changes before a boundary hydrates, that boundary first reads the original snapshot to match its server HTML. Once it hydrates, it reads the live cache and applies any changes. Request policies that fetch from the network resume after the component hydrates.

Keep the same snapshot on the provider for the lifetime of the hydrated tree. The provider retains a separate copy of the server cache so delayed boundaries can still read it. This works with preloaded SSR data that covers the rendered content.

The snapshot applies to the React request and view hooks. If you pass an explicit client to a view hook, an enclosing provider for that client supplies its snapshot. Direct reads from the client or its store still read the live cache.

## Incoming relationships

Use `client.owners` for a snapshot of the cached records that reference a target. In React, `useOwners` follows the same relationships as records arrive, change or leave the cache. For example, find the loaded pages that contain posts by a user.

```tsx
const authored = { type: 'Post', field: 'author', view: PostView } as const;
const pages = { type: 'Page', field: 'items', view: PageView } as const;

function PagesByAuthor({ user }: { user: ViewRef<'User'> }) {
  const posts = useOwners(user, authored);
  const memberships = useOwners(
    posts.map(({ owner }) => owner),
    pages,
  );
  return <>{memberships.map(({ owner }) => owner.id).join(', ')}</>;
}
```

The result contains one `{ owner, target }` pair per incoming record field and target. Pass a ref, an array of refs or `null`. A ref can be missing from the cache. Neither operation loads or retains either endpoint. Select the fields you display with `useView`. Use `client.observeOwners` for a subscription outside React.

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

The snapshot contains `data`, `error`, `isFetching`, `status`, and `refetch`. Data contains the same refs as `useRequest`. During a refresh, cached data stays available and `isFetching` is true. A failed refresh sets `error` and keeps the previous data. While that data is cached, a retry keeps the error visible until it succeeds.

Reading a snapshot does not start a request. The first subscription starts an enabled request and retains its data. The last unsubscribe releases that data. If garbage collection removes it, the next subscription loads it again.

By default, pending requests can finish after the last subscriber leaves and warm the cache. Set `cancelOnUnsubscribe: true` to cancel that observer's pending read instead. A synchronous resubscription keeps the read alive. A later subscriber restarts an interrupted read, including a refresh of cached data. Other readers sharing the same network request continue independently.

Use `enabled: false` to disable fetching, or `mode: 'cache-only'` to observe cached data without fetching missing fields. The possible statuses are:

| Status     | Meaning                                                          |
| ---------- | ---------------------------------------------------------------- |
| `disabled` | The request is not enabled.                                      |
| `missing`  | Data is missing after a cache-only read or a successful request. |
| `pending`  | The initial request is loading.                                  |
| `ready`    | Data is available.                                               |
| `error`    | The initial request failed.                                      |

`observer.getSnapshot().refetch()` returns a promise and requires an enabled request that isn't cache-only. Handle its rejected promise in the calling code.

Use `observer.invalidate()` when a notification can describe a change made after a pending read started. Notifications during that read share one trailing refresh, including when an imperative request or page prefetch started the read. Waiting for the refresh does not keep an abandoned fetch alive. The wake belongs to the selection. Releasing or cancelling a reader drops only its own interest in the queued refresh. A matching subscriber that mounts before the last matching reader leaves inherits the refresh. Once all matching readers leave or cancel, later mounts start with their own read policy.

`client.observedRequests(request)` groups subscribed network observers by selection. Omit the request to inspect all active groups. An observer's optional `meta` is local to the reader. Use `client.refetchObserved({ request, policy: 'invalidate' })` to refresh active readers, `'join'` (the default) to reuse pending work, or `'replace'` to cancel matching readers before refreshing. Keep the optional `filter` pure. It also runs for readers joining a queued refresh. Disabled, released and cache-only readers never participate.

An observer's `onSubscribe` can return a cleanup function. It runs once per subscription lifetime, regardless of the number of listeners. For each shared network read, Fate calls the first active matching `onSettled` callback once after complete normalization, or with `{ error }` on failure. Use this for selection-wide work. Individual panes should render from their snapshots. A cache hit or aborted transport has no shared completion.

## Observing network activity

Use `fate.onOperation` to drive a loading indicator across the client. Register the listener when you create the client. Return a callback to run when that operation finishes.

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

The listener runs in a microtask for each call fate makes to the transport. For `byId`, `name` is the entity type. For `query`, `list` and `mutation`, it's the procedure name. `select` is a read-only array of field paths sent to the transport for this operation, including the return selection for mutations. It contains no argument values, IDs or mutation inputs. Two components sharing a read produce one notification. Two operations in one HTTP batch produce two. A transport that needs separate reads for different aliases produces a notification for each read.

Cache hits, local mutations and live subscriptions don't trigger the listener. Background refreshes and retries do. A canceled caller only ends shared work when it's the last reader. The callback receives `{}` on success or `{ error }` on failure or cancellation. This reflects the transport outcome, even when an error boundary recovers part of the result.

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

### Collecting local records and detached children

An in-memory client type can follow the lifetime of another record with the same ID. For example, set `retainWith: ['Page']` on a local `PageStatus` type alongside its `defaults` and `view`. A retained page request keeps that status even during a failed by-ID read. The status can be collected when the page leaves the release buffer. Explicit roots, saved records and other references still keep it alive. Omit the option to keep the usual client query lifetime.

Set `gcOnUnlink: true` in `createClient` to schedule collection when a record write drops an outgoing reference. This handles long-lived windows that replace rows without unmounting. Additions and changes to order alone do not schedule collection. The first removal schedules a microtask. Further removals share one trailing collection per second. Explicit collection and release-buffer eviction still run independently and satisfy any pending sweep. Collection applies to the entire cache, so retain data that must outlive its last reference. The default is off.

### Shared polling

Pass `pollInterval: 30_000` to `observeRequest` or `usePageRequestObserver` to poll every 30 seconds. A function such as `pollInterval: () => retryDelay()` can supply a changing interval. A nonpositive value disables polling. The shortest active interval wins. Readers sharing a selection share a deadline, which resets on read completion or explicit cancellation. Hidden documents skip ticks. Releasing the last polling reader stops the timer, even if a cache-only reader remains.
