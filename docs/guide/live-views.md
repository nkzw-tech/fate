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
  live,
  roots: Root,
  sources,
});

app.all('/fate/*', createHonoFateHandler(fate));
```

If a client falls behind, fate closes its connection after 1,000 queued events. You can change the limit with `maxQueueSize`. Set `maxConnections` to limit simultaneous native streams per server instance. When full, the server refuses additional streams with HTTP 503. By default there is no connection limit.

```tsx
export const fate = createFateServer<AppContext>({
  live: {
    bus: live,
    maxConnections: 1000,
    maxQueueSize: 500,
  },
  roots: Root,
  sources,
});
```

Once this is in place, components can switch from `useView` to `useLiveView` without changing their view definitions or return types.

## Upgrading native live clients

Upgrade the server before the client. Each native HTTP stream receives a fresh secret in its initial `ready` event. The client uses it for subscription requests and never falls back to sending it in a URL. Treat live response bodies and control request bodies as sensitive.

Servers also accept older clients that put a connection ID in the URL. These connections use a separate namespace, but anyone with an older client's URL can still control that stream. Avoid logging these URLs and set `live: { bus, allowLegacyConnections: false }` once older clients are retired. This setting does not affect Void or GraphQL.

## Authorizing subscriptions

Even when a viewer cannot read a row, a live event can reveal that it changed or that an ID left a list. Use `live.authorize` to decide who may receive those events. Passing a bare bus leaves access unrestricted.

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

fate checks subscriptions on registration and reconnect. Source checks are lazy and shared for the same record within one control request. Events incur no additional policy calls. Keep enforcing read access in your sources. If permissions change, close affected streams to stop metadata delivery immediately.

For Void, [install the stream hook](/integrations/void#routes) as well.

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

By default, new items at an unloaded end of a list wait for pagination. For a chat or activity feed, use `append: 'visible'` to show new messages immediately:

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

An expired session (`UNAUTHORIZED`) or a shared connection error leaves the subscription open.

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
