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

The native transport sends cookies and the configured `headers` when it opens the stream. It calls your headers function again on reconnect. A custom `fetch` must support a streaming GET as well as JSON POST requests. If you supply an `eventSource` constructor, it handles stream authentication itself.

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

If a client falls behind, fate closes its connection after 1,000 queued events. You can change the limit with `maxQueueSize`. Set `maxConnections` to limit simultaneous native streams per server instance. When full, the server refuses additional streams with HTTP 503. By default there is no connection limit.

Each stream allows 250 active or pending subscriptions by default. Set `maxSubscriptions` to change this limit. If a stream is full, fate rejects only the new subscription with `BAD_REQUEST`. Existing subscriptions keep receiving updates. The native client reports the refusal through `onLiveError` and leaves the last data in the store.

A native server runs up to 16 live event reads at once across all streams. Set `maxConcurrentReads` to match the capacity of your data source. Each stream can use up to two slots. A slot stays occupied until the read settles, even if the client disconnects. Configure timeouts on the underlying data source.

Independent updates can arrive out of order. Updates to the same record or list stay in order. Nested selections may touch other records, so they run in stream order and can delay later updates. Heartbeats continue while reads are pending. These settings apply to native HTTP streams. Void manages its own live connections.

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

Once this is in place, components can switch from `useView` to `useLiveView` without changing their view definitions or return types.

## Native live connections

Each native HTTP stream receives a fresh secret in its initial `ready` event. The client sends it in the body of each subscription request. The server rejects connection IDs in the stream URL. Keep live response bodies and control request bodies out of logs.

The native client sends subscriptions waiting for the first `ready` event in one control POST. It batches active subscriptions again on reconnect. If the server rejects an oversized batch with HTTP 413, the client splits it and retries smaller batches. Each subscription still gets its own authorization decision.

## Authorizing subscriptions

Even when a viewer cannot read a row, a live event can reveal that it changed or that an ID left a list. Use `live.authorize` to decide who may receive those events. Passing a bare bus leaves access unrestricted. For a complete example covering comments, counts, writes and topics, see [private posts](/integrations/server#row-level-read-access).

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

- `entity` carries a type and string ID. `canRead()` requests just the ID through the viewer's source.
- `connection` carries the procedure and its arguments without pagination. For a nested list, `canRead()` checks its owner. Check any additional filters or list permissions yourself. Root lists have no owner, so `canRead()` returns false.
- `global` covers broadcasts such as `live.connection('posts').invalidate()`. Authorize them separately from a specific list, including `live.connection('posts', {})`. A broadcast can reach every filter of that procedure. `canRead()` returns false.

Only an explicit `true` grants access. Unknown topics and failed checks are refused. The built-in bus can deliver a scoped list without broadcasts. A custom native bus must implement `listenScopedConnection` for this case or fate refuses the subscription.

fate checks subscriptions on registration and reconnect. Source checks are lazy and shared for the same record within one control request. Events incur no additional policy calls. Keep enforcing read access in your sources.

## Live session lifetime

For private native HTTP streams, add `session` alongside `authorize`. Without `session`, the stream keeps using its opening context for subscriptions and event reads until the connection closes. A cookie expiring in the browser does not close an open stream.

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

The application authenticates the request in `context`. The synchronous `session` callback returns `null` to refuse access or describes the authenticated session.

- **`key`** identifies the session and its authorization scope on the server. Use a nonempty string that changes when the session, workspace or permissions change. A session ID works if it already distinguishes these scopes. fate never sends this key to the browser.
- **`expiresAt`** is the absolute deadline in Unix milliseconds. A renewal takes effect on a new connection. A shorter deadline for the same key closes the old stream when fate learns of it.
- **`signal`** is an optional `AbortSignal` from your application. Abort the signal supplied at connection time on sign-out or permission changes. In a deployment with multiple servers, notify each server holding affected streams. Without this notification, existing subscriptions can continue receiving records and metadata until expiry.

fate builds fresh context once per control POST and uses it for `authorize`. A missing or different session cannot change the stream's subscriptions. Event reads keep the opening context, so delivery adds no session lookup or policy call. Expiry and revocation close the stream and discard pending updates, including results of reads still in flight.

The browser can reconnect with current credentials. A refused connection (HTTP 401) stops native EventSource retries. Closing a stream leaves cached data visible. Dispose the previous account's client when switching accounts.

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

By default, new items at an unloaded end of a list wait for pagination. If a live item has no cursor, fate resumes from the nearest available cursor. If the list has no cursor and can't load in that direction, fate shows the item immediately. Appending or prepending an item already on screen keeps it in place, including items added by a mutation.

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

## Reconnecting

After a disconnect, the default native SSE bus asks fate to refresh each active view once the server accepts its subscription again. fate reads the selected fields for a record or refreshes the loaded pages of a list. It does this even if the stream disconnected before the first event arrived.

A refresh restores the current data. If you need every intermediate event, use a custom bus that replays events from `lastEventId`. Pass an `eventId` when emitting so fate can send the last received ID when it resubscribes.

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

Native HTTP and GraphQL retry temporary connection failures while a view has readers. Retries share one timer per transport and back off with jitter up to 30 seconds. Removing the last reader cancels pending retries.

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
