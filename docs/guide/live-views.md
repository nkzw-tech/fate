# Live Views

Use `useLiveView` to keep a view up to date when its data changes on the server:

```tsx
import { useLiveView, ViewRef } from 'react-fate';

export const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useLiveView(PostView, postRef);

  return (
    <Card>
      <h2>{post.title}</h2>
      {/* Updates automatically! */}
      <p>{post.likes} likes</p>
    </Card>
  );
};
```

It takes the same view and ref as `useView`. Only the selected fields are available, and components update when those fields change.

## How Live Updates Work

fate uses one live connection per client, shared by its mounted live views. When the server sends an update, fate writes it to the cache and updates components that select the changed fields.

For example, a change to `likes` updates `PostCard` without re-rendering a component that only selects `title`. Deleting an object also removes references to it from lists and other objects.

## Client Setup

Configure the native transport and point the client at your fate endpoint:

```tsx
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';

export function App() {
  const fate = useMemo(
    () =>
      createFateClient({
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            credentials: 'include',
          }),
        url: `${env('SERVER_URL')}/fate`,
      }),
    [],
  );

  return <FateClient client={fate}>{/* Components go here */}</FateClient>;
}
```

If you sign in with a token, you can use the same `headers` function for requests and live updates. The native client sends cookies and your headers when it opens the stream, and calls the function again whenever it reconnects. If you provide your own `fetch`, make sure it supports streaming GET requests as well as JSON POST requests. A custom `eventSource` handles its own authentication.

This example uses native HTTP. For a GraphQL server, see [GraphQL Live Views](/integrations/graphql#live-views).

## Server Setup

Pass an event bus to `createFateServer` so your mutations can tell fate which objects changed:

```tsx
import { createFateServer, createHonoFateHandler, createLiveEventBus } from '@nkzw/fate/server';
import type { AppContext } from './context.ts';
import { sources } from './sources.ts';
import { Root } from './views.ts';

export const live = createLiveEventBus();

export const fate = createFateServer<AppContext>({
  live, // All topics in this example are public.
  roots: Root,
  sources,
});

app.all('/fate/*', createHonoFateHandler(fate));
```

Once this is in place, components can switch from `useView` to `useLiveView` without changing their view definitions or return types.

### Limiting live updates

Let's say we show 20 posts in a feed and use `useLiveView` for each one. That's 20 subscriptions sharing one connection. We can limit how many views one client subscribes to and how much work the server does for all connected clients.

```tsx
export const fate = createFateServer<AppContext>({
  live: {
    bus: live,
    maxConcurrentReads: 8,
    maxConnections: 1000,
    maxQueueSize: 500,
    maxSubscriptions: 100,
  },
  roots: Root,
  sources,
});
```

These settings apply to the native HTTP server. Void manages its own connections.

| Option               | Default                                             | What happens at the limit?                                                                                                                                      |
| -------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxSubscriptions`   | 250 per connection, including pending subscriptions | The server refuses the new subscription with `BAD_REQUEST`. The client calls `onLiveError` and keeps the last data on screen. Other subscriptions keep working. |
| `maxConnections`     | Unlimited                                           | This server instance returns HTTP 503 for new streams.                                                                                                          |
| `maxQueueSize`       | 1,000 events per connection                         | The server disconnects a client that falls behind.                                                                                                              |
| `maxConcurrentReads` | 16 across all connections                           | Further reads wait. Each connection can run up to two reads at once.                                                                                            |

Set a timeout on your data source. A slow read still counts toward the limit until it finishes, even if the reader closes the tab.

Two edits to the same post or list arrive in order. Updates to unrelated posts can arrive in either order. When a view also selects related records, fate processes those updates in order, which can delay later ones. The server keeps sending heartbeats while it waits.

## Native live connections

When you open the feed, the native client waits for the server's `ready` event and sends the waiting subscriptions together in one POST. If the connection drops, it sends the active subscriptions again when it reconnects. If the batch is too large (HTTP 413), fate splits it into smaller batches. The server checks access for each subscription.

If you're writing your own client, use the secret from `ready` as the connection ID in each POST body. Each new stream gets a new secret. The server rejects connection IDs in the URL. Keep the stream contents and subscription request bodies out of your logs.

## Authorizing subscriptions

If a post is private, even a notification that someone deleted it can tell you something about the post. Passing just the event bus allows anyone to subscribe. Let's use `live.authorize` to let readers follow posts they can see and subscribe to their own threads.

```ts
export const fate = createFateServer({
  context: ({ request }) => createContext({ request }),
  live: {
    bus: live,
    authorize({ canRead, ctx, topic }) {
      if (topic.kind === 'entity') {
        return topic.type === 'Post' && canRead();
      }
      if (topic.kind === 'connection') {
        return topic.procedure === 'User.threads' && topic.args.id === ctx.userId;
      }
      return false;
    },
  },
  roots: Root,
  sources,
});
```

When you subscribe, fate passes the kind of update you requested to `authorize`.

- For a single post (`entity`), `topic` includes the type and ID as a string. Calling `canRead()` asks the viewer's source for just that ID.
- For a list (`connection`), you get the procedure and its arguments without pagination. In our example we check that the threads belong to the signed-in user. For a nested list, `canRead()` only checks the owner. Check any additional permissions or filters yourself. Root lists have no owner, so `canRead()` returns `false`.
- A broadcast (`global`) like `live.connection('posts').invalidate()` can reach every filtered list of posts. Give broadcasts their own access check, even if you've already allowed `live.connection('posts', {})`. `canRead()` returns `false` for broadcasts.

Only `true` grants access. Return `false` to refuse a subscription. If a source is temporarily unavailable and the check throws, the native HTTP client retries the subscription and refreshes the data when it reconnects. A failed broadcast check pauses updates for that list until the retry succeeds.

With the built-in bus, you can let someone follow a specific list without receiving broadcasts. A custom native bus needs `listenScopedConnection` to do this. Otherwise fate refuses that subscription.

fate checks access when you subscribe and reconnect. It only looks up a record when you call `canRead()` and shares that lookup within a single POST. It doesn't run `authorize` for every event. Keep checking permissions in your sources, too. See the [private posts example](/integrations/server#row-level-read-access) for comments, counts and writes.

## Live session lifetime

What if someone signs out in another tab? Expiring the browser cookie won't close an open stream. By default, fate keeps using the context from when the stream opened. For private native HTTP streams, add `session` alongside `authorize`.

```ts
const fate = createFateServer({
  context: ({ request }) => createContext({ request }),
  live: {
    bus: live,
    session({ ctx }) {
      const { session } = ctx;
      if (!session) {
        return null;
      }
      return {
        key: session.id,
        expiresAt: session.expiresAt.getTime(),
        signal: session.signal,
      };
    },
    authorize({ canRead, topic }) {
      return topic.kind === 'entity' && canRead();
    },
  },
  roots: Root,
  sources,
});
```

Check who's signed in when you create the context. The `session` callback runs synchronously. Return `null` to refuse the connection, or tell fate how long it should stay open.

- Use a `key` that changes when the user signs out, switches workspaces or loses access. A nonempty session ID works if it already distinguishes those cases. The key stays on the server.
- Set `expiresAt` to the time the session ends in milliseconds since the Unix epoch. Renewing a session takes effect on the next connection. If fate learns of an earlier deadline for the same key, it closes the old stream.
- To close the stream right away, pass an `AbortSignal` as `signal`. On sign-out or a change in permissions, abort the signal you passed when the connection opened. Notify every server with an open stream for that session. Otherwise, the user can keep receiving data and notifications until the session expires.

For each subscription POST, fate creates a new context and checks that the session still matches. It uses that context for `authorize`. Reading a post for a live update still uses the original context, so there's no extra session lookup for each like or comment.

When the session expires or you revoke it, fate drops pending updates, even if the database is still loading a post. The browser can reconnect with its current credentials. HTTP 401 stops retries. Closing the stream leaves cached posts visible, so dispose of the previous account's client when switching accounts.

This option applies to native HTTP. [Void](/integrations/void#live-transport) and [GraphQL](/integrations/graphql#live-views) manage their own subscriptions.

## Live List Views

`useLiveListView` mirrors `useListView`, but subscribes to live connection events for the connection it receives:

```tsx
import { useLiveListView, useLiveView, ViewRef } from 'react-fate';

export function PostCard({ post: postRef }: { post: ViewRef<'Post'> }) {
  const post = useLiveView(PostView, postRef);
  const [comments, loadNext] = useLiveListView(CommentConnectionView, post.comments);

  return (
    <>
      {comments.map(({ node }) => (
        <CommentCard comment={node} key={node.id} />
      ))}
      {loadNext ? <button onClick={loadNext}>Load more</button> : null}
    </>
  );
}
```

The hook returns the same tuple as `useListView`: items, `loadNext`, and `loadPrevious`. Live events append, prepend, insert, or delete edges from one connection without deleting the underlying records.

Let's say there are 20 comments and you've only loaded the first three. If someone adds a comment at the end, you'll see it when you load that page. If the comment is already on screen because you added it yourself, receiving the same item again keeps it in place.

When a live item has no cursor, fate continues from the nearest cursor it has. If there's no cursor and you can't load another page in that direction, fate shows the item right away.

For a chat or activity feed, use `append: 'visible'` to show new messages immediately.

```tsx
const MessageConnectionView = {
  args: { first: 30 },
  items: {
    node: MessageView,
  },
  live: {
    append: 'visible',
  },
};
```

Emit connection events on the server when list membership changes:

```tsx
live.connection('Post.comments', { id: postId }).prependNode('Comment', comment.id);
live.connection('Post.comments', { id: postId }).deleteEdge('Comment', comment.id);
```

For root lists, use the generated root procedure name:

```tsx
live.connection('posts', { categoryId }).prependNode('Post', post.id);
```

If the changed list cannot be described precisely, invalidate the active connection and fate will refetch it:

```tsx
live.connection('posts', { categoryId }).invalidate();
```

Pass the list's filters, such as `categoryId`, when emitting events. Pagination arguments like `first` and `after` don't affect which list receives an event.

What if you broadcast a new post with `live.connection('posts').prependNode('Post', post.id)`? The built-in bus and Void refetch each list with a filter or owner ID so the server can check whether the post belongs there. An unfiltered list can insert the post directly. If you implement a custom bus, send an `invalidate` event when you can't tell whether the new post matches.

For a list with `queryByOwner`, you can [update a single row in place](/integrations/server#updating-one-thread-in-place) when a change preserves its membership and position.

### Refreshing all comment filters for one post

Let's say you can search the comments on a post. When someone adds a comment, we know which post it belongs to, but we don't know what everyone is searching for. We can opt into owner invalidations for `Post.comments` on the server.

```ts
export const fate = createFateServer({
  live: { authorize, bus: live, ownerInvalidations: ['Post.comments'] },
  roots: Root,
  sources,
});
```

After saving the comment, call `live.invalidateOwner('Post.comments', postId)`. Each active live list for that post refetches with its own filters, including the list without a search term. Lists on other posts stay put. Calling `live.connection('Post.comments', { id: postId }).invalidate()` still refreshes only the unfiltered list.

Each participating list listens to one extra topic on the same stream. For a filtered list, fate also asks `authorize` about `{ kind: 'connection', procedure: 'Post.comments', args: { id: postId } }` when you subscribe. Only allow this if the viewer may know about changes across all filters. Returning `false` leaves the filtered subscription active.

With Void, regenerate the client after changing `ownerInvalidations`. For a list from another graph, enable it on both servers. To enable owner invalidation on a custom bus, implement `invalidateOwner` and listen to `liveOwnerTopic(procedure, ownerId)` from `@nkzw/fate/server` only when fate passes `ownerId` to your subscription handler.

The built-in buses always provide `invalidateOwner`. If you also accept custom buses that omit it, replace `ReturnType<typeof createLiveEventBus>` with `LiveEventBus` from `@nkzw/fate/server`. For the Void wrapper, replace `ReturnType<typeof createVoidFateLive>` with `VoidFateLive` from `void-fate/server`.

## Emitting Events

After a mutation changes an object, emit an update event for that object:

```tsx
export const postRouter = router({
  ...fate.procedures({
    view: postDataView,
  }),
  like: procedure.input(likeInput).mutation(async ({ ctx, input }) => {
    const post = await ctx.prisma.post.update({
      data: {
        likes: {
          increment: 1,
        },
      },
      where: { id: input.id },
    });

    live.update('Post', input.id);

    return post;
  }),
});
```

This tells fate that the `Post` changed. Every active live view for that post refreshes using the selection it subscribed with.

If you know which fields changed, pass them with `changed` to reduce the amount of data sent to each subscriber:

```tsx
live.update('Post', input.id, { changed: ['likes'] });
```

With this version, a live view that selected `likes` refreshes only `likes`, while a live view that only selected unrelated fields is skipped entirely.

If a mutation changes a related object, emit for the object whose live view should refresh. For example, adding a comment usually changes the post's `commentCount` and `comments` list, so emit for the `Post`:

```tsx
export const commentRouter = router({
  add: procedure.input(addCommentInput).mutation(async ({ ctx, input }) => {
    const comment = await ctx.prisma.comment.create({
      data: {
        content: input.content,
        postId: input.postId,
      },
    });

    live.update('Post', input.postId, { changed: ['commentCount', 'comments'] });

    return comment;
  }),
});
```

For deletions, emit a delete event for the deleted object if clients may be subscribed to it:

```tsx
live.delete('Comment', input.id);
```

If deleting the object also changes another object, emit an update for that object too:

```tsx
live.update('Post', postId, { changed: ['commentCount', 'comments'] });
```

## Changes before the first subscription

Suppose someone edits a post after the server renders the page but before the browser starts listening. With the built-in native event bus, fate checks for changes as soon as the listener is in place. If the title changed, fate reads the post again. A quiet topic normally needs no second read.

The server records the time before it reads the data. Keep the whole snapshot from `client.dehydrate()` when you send it to the browser. A live list checks the oldest page it still shows, and a newer read of one field doesn't make the other fields fresh.

The built-in bus keeps a bounded history in one server process. If the read predates that history, or the browser only has data from disk, fate refreshes the view. For a custom bus, implement `hasPublishedSince(topic, since)` and return `true` if the topic changed at or after `since` (Unix milliseconds) or you can't tell. fate checks only topics the viewer can subscribe to.

This check requires the read and the subscription to share a clock and publication history. Native subscriptions relayed from another graph keep their existing reconnect behavior. With Void, the first check requires a version of `void/live` that supports `since`. Earlier versions ignore it.

## Reconnecting

Let's say you loaded three pages of comments before losing your connection. Someone adds a comment while you're offline. When the native server accepts your subscriptions again, the default event bus asks fate to refresh those three pages and the fields you're reading on the post. This works even if you disconnected before the first update arrived.

You'll see the latest comments. If you also need to know about every edit that happened while you were away, use a custom bus that replays events from `lastEventId`. Pass an `eventId` when you send each event so fate can tell the server where to resume.

```tsx
live.update('Post', input.id, {
  changed: ['likes'],
  eventId: `post:${input.id}:${Date.now()}`,
});
```

Custom buses can opt into the same refresh by setting `recoverOnReconnect: true`. If your bus replays events, leave this option unset or set it to `false` when extending `createLiveEventBus()`.

[Void subscriptions](/integrations/void#live-transport) use topic cursors to skip refreshes when no events were missed.

## Error Handling

When a record is deleted, fate ends its live view subscription. The HTTP transport also ends the subscription when a refetch or live event returns `FORBIDDEN` or `NOT_FOUND` for that record. Subscribe again to watch a recreated record or regain live updates after access is restored.

As long as someone is still reading the view, native HTTP and GraphQL retry temporary connection failures. Each transport shares one timer across those retries. The wait increases up to 30 seconds and varies a little so clients don't all reconnect at once. Leaving the last view cancels pending retries.

Native HTTP retries interrupted registrations on the same stream when possible, including a per-operation `UNAUTHORIZED`. A missing connection opens a fresh stream. If the server refuses the stream itself with HTTP 401, fate ends its subscriptions. Start a new subscription after signing in again.

Live errors leave the last cached data visible. Pass `onLiveError` to report them to your logger or monitoring system:

```tsx
const fate = createFateClient({
  fetch: (input, init) =>
    fetch(input, {
      ...init,
      credentials: 'include',
    }),
  onLiveError(error) {
    captureException(error);
  },
  url: `${env('SERVER_URL')}/fate`,
});
```

These errors don't go to the component's error boundary.
