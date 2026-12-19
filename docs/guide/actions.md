# Actions

fate exposes mutations in two ways.

- `fate.actions` for use with `useFateAction` or React's [`useActionState`](https://react.dev/reference/react/useActionState).
- `fate.mutations` for traditional imperative mutation calls.

fate's Vite plugin makes your server mutations available on the client. The API works the same way with native HTTP, tRPC, GraphQL, and Void.

You can also define mutations for [Client State](/guide/client-state). Components call them through the same `fate.actions` and `fate.mutations` APIs.

If you have a mutation named `post.like`, you can build a `LikeButton` component using fate Actions and an async component library.

```tsx
import { useFateAction, useFateClient } from 'react-fate';

const LikeButton = ({ post }: { post: { id: string; likes: number } }) => {
  const fate = useFateClient();
  const [result, like, isPending] = useFateAction(fate.actions.post.like, null);

  return (
    <Button action={() => like({ input: { id: post.id } })} disabled={isPending}>
      {result?.error ? 'Oops!' : 'Like'}
    </Button>
  );
};
```

With `useFateAction`, you can navigate away while the mutation is pending. You can use `like` in a form action, an async transition, or directly in an `onClick` handler. The hook tracks the mutation separately, so the transition can finish while `isPending` is still `true`.

Each hook runs its calls in order. Two buttons using separate hooks share optimistic updates through fate's cache. To share pending state and ordering too, call the hook once in their parent.

In a form, React can reset uncontrolled inputs and clear the pending state from `useFormStatus` before the mutation finishes. Use React's `useActionState` if you want the form to wait for the server response. Keep in mind that this can also delay other transitions, including navigation.

If you are not using an async component library, you can use React's `useTransition` to start the action in a transition.

```tsx
import { useActionState, useTransition } from 'react';
import { useFateClient } from 'react-fate';

const LikeButton = ({ post }: { post: { id: string; likes: number } }) => {
  const fate = useFateClient();
  const [, startTransition] = useTransition();
  const [result, like, isPending] = useActionState(fate.actions.post.like, null);

  return (
    <button
      disabled={isPending}
      onClick={() => {
        startTransition(() =>
          like({
            input: { id: post.id },
          }),
        );
      }}
    >
      {result?.error ? 'Oops!' : 'Like'}
    </button>
  );
};
```

## Optimistic Updates

Use an optimistic function to increment the cached like count while the mutation is pending. This way, two buttons clicked before either re-renders can each increment the count.

```tsx
like({
  input: { id: post.id },
  optimistic: (current) => (current.likes === undefined ? undefined : { likes: current.likes + 1 }),
  persist: false,
  view: PostView,
});
```

Views that select `likes` update immediately. Views that only select other fields, such as `title`, do not re-render. If the mutation fails, fate rolls back the optimistic update.

fate reruns pending functions in submission order when confirmed data changes. Each function receives the cached record after earlier pending updates. Keep the function synchronous and pure. Cached fields can be missing. Return `undefined` to skip the update, or return one patch containing all the fields to update. The function can also read the mutation input as its second argument. Use a view or selection to request any result fields a conditional patch might update.

An object with fixed values, such as `optimistic: { archived: true }`, reapplies those values on every replay. Use a [registered updater](/guide/persistence#actions-mutations) for offline replay. If live updates can include this mutation before its response arrives, use [versioned snapshots](/integrations/server#optimistic-reconciliation) to prevent double counting.

The live examples use [`peekView`](/guide/client-state#synchronous-reads-outside-components) to read the count at click time and apply a fixed patch. This can hide concurrent changes until the server responds.

## Inserting New Objects

Let's add a comment to a post. Pass the comments list as `insert.into` and call `temporaryId()` for each new comment. If two comments share an ID, fate treats them as the same record.

```tsx
import { temporaryId } from 'react-fate';

const content = 'New Comment text';
addComment({
  input: { content, postId: post.id },
  insert: { into: post.comments, position: 'after' },
  optimistic: {
    author: { id: user.id, name: user.name },
    content,
    id: temporaryId(),
    post: { commentCount: post.commentCount + 1, id: post.id },
  },
});
```

The comment appears immediately. When the server responds, fate replaces the temporary ID with the real one. If the mutation fails, the comment disappears and the count is restored.

`temporaryId()` returns a string and is also available from `@nkzw/fate` and `vue-fate`. If your records use numeric IDs or a custom identity field, supply your own unique temporary value.

An optimistic patch inherits `input.id` by default. That's useful when updating an existing record. When duplicating a record, pass the original ID in `input.id`. If you show the copy optimistically, set `optimistic.id` to `temporaryId()` so the copy doesn't replace the original.

Use `position: 'before'` for a newest-first list. Without `insert`, fate updates existing records but does not add them to lists. See [Controlling List Insertion Behavior](#controlling-list-insertion-behavior) for deferred lists and inserting into more than one list.

## Selecting a View with Actions

Mutations may change data that is not directly specified in the mutation result. For example, adding a comment increases the post's comment count. For such cases, you can provide a `view` to an action that specifies which fields to fetch as part of the mutation:

```tsx
addComment({
  input: { content: 'New Comment text', postId: post.id },
  view: view<Comment>()({
    ...CommentView,
    post: { commentCount: true },
  }),
});
```

The server returns the selected fields, and views that display the post's comment count update automatically.

Use `.with()` with either hook to include selected fields in `state.result`.

```tsx
const [state, addComment] = useFateAction(fate.actions.comment.add.with(CommentView), null);
```

Pass a view or a raw selection. Chaining `.with()` adds fields to the existing selection, for example `.with(CommentView).with({ post: { commentCount: true } })`.

## Mutations

Use `fate.mutations` to call a mutation outside a React Action, or when calls should run without waiting for earlier actions to finish:

```tsx
const result = await fate.mutations.comment.add({
  input: { content, postId: post.id },
});
```

The options are the same as for Actions, including `optimistic`, `insert`, `remove`, `invalidate`, and `view`. The call returns a promise. Handle pending state and errors in the calling code.

If a mutation doesn't take any input, you can omit the arguments entirely. For example, our [client counter](/guide/client-state#reading-and-updating-state) increments with `fate.mutations.counter.increment()`. You can still pass options such as `{ view: CounterView }`. Actions take an options object, so dispatch the same mutation with `increment({})`. Mutations that declare input fields still require `input`, even if every field is optional.

## Mutation Server Implementation

Define mutations in your backend and return the fields requested by the client. See [Server Integration](/integrations/server#custom-mutations) for native HTTP and tRPC, [GraphQL Integration](/integrations/graphql#mutations) for an existing GraphQL API, or [Void Integration](/integrations/void) for a Void app.

## Action & Mutation Error Handling

Expected errors, such as a validation failure or a `404`, are returned in `result.error`. You can show a message next to the button or form:

```tsx
const [result, deletePost] = useFateAction(fate.actions.post.delete, null);

if (result?.error) {
  return <p>Could not delete this post. Please try again.</p>;
}
```

Network failures, server errors, and authentication or authorization errors are thrown. Both hooks send them to the nearest error boundary while the component is mounted and skip any queued calls.

```tsx
<ErrorBoundary FallbackComponent={ErrorComponent}>
  <Suspense fallback={<div>Loading…</div>}>
    <PostPage postId={postId} />
  </Suspense>
</ErrorBoundary>
```

When calling `fate.mutations` directly, use `try`/`catch` to handle thrown errors. Both kinds of failure roll back optimistic updates. GraphQL error codes are described in [Errors and Partial Results](/integrations/graphql#errors-and-partial-results).

## Deleting Records

Pass `delete: true` to remove an object immediately. fate also removes it from lists that contain it and restores it if the mutation fails:

```tsx
const [result, deleteAction] = useFateAction(fate.actions.post.delete, null);

deleteAction({
  input: { id: post.id },
  delete: true,
});
```

## Resetting Action State

To clear an action's result without sending another mutation, dispatch `'reset'`. With React's `useActionState`, dispatch it inside a transition.

```tsx
const [result, like] = useFateAction(fate.actions.post.like, null);

const dismiss = () => like('reset');
```

## Controlling List Insertion Behavior

Choose which list should receive a new object with `insert`. For example, comments can be deferred and still used directly as an insertion target:

```tsx
const PostCommentsView = view<Post>()({
  comments: defer({
    args: { first: 20 },
    items: { node: CommentView },
  }),
  id: true,
});

// Inside a component that receives postRef:
const post = useView(PostCommentsView, postRef);

const addComment = () =>
  fate.mutations.comment.add({
    input: { content: 'New Comment text', postId: post.id },
    insert: { into: post.comments, position: 'after' },
    optimistic: {
      content: 'New Comment text',
      id: temporaryId(),
    },
    view: CommentView,
  });
```

Passing `post.comments` does not fetch the comments. If they haven't loaded yet, fate keeps the insertion until they do. You can also pass a resolved array or connection from a request or view. Use the original value from the same client, rather than a copied or filtered array.

Use an array of insertion objects to update multiple lists, with an independent position for each:

```tsx
await fate.mutations.comment.add({
  input: { content, postId: post.id },
  insert: [
    { into: post.comments, position: 'after' },
    { into: recentComments, position: 'before' },
  ],
  view: CommentView,
});
```

Only the named lists receive the new comment. Filters and sorting are still your app's choice: use `before` or `after` to match how each list is ordered. An object already in a list is updated without being duplicated or moved.

Insertions work with pagination, optimistic updates, and [offline mutations](/guide/persistence). Appended comments stay after later pages as they load; prepended comments stay before earlier pages.

### Ordering changes to a list

If several people can edit a small list, return the record that owns the list from the mutation. For example, a playlist determines which songs it contains and in what order. Select the ordered song IDs and [version the playlist on the server](/integrations/server#versioning-a-list).

```ts
const PlaylistMembership = view<Playlist>()({ id: true, songs: { id: true } });

await fate.mutations.playlist.setSongs({
  input: { id: playlist.id, songIds },
  optimistic: { songs: songIds.map((id) => ({ id })) },
  view: PlaylistMembership,
});
```

Use the same view when reading the playlist. If a newer playlist arrives while the mutation is pending, fate keeps the newer membership when the older response arrives. Selecting just IDs preserves cached song details.

Omit `insert` and `remove` for this relationship. Those options apply a separate edit when the mutation succeeds. A song's revision cannot tell fate whether a playlist already includes that edit.

When you use `insert`, fate keeps the inserted item until the server includes it in the list. Once that happens, a newer complete, versioned array can remove it by omitting it.

For large, filtered or paginated lists, [invalidate the list](#invalidating-lists) and let the server return the current page. Use [`useRefetch`](/guide/requests#refreshing-requests) if the change needs to appear immediately.

### Migrating from automatic insertion

Earlier versions appended mutation results automatically. Add an `insert` option to calls that relied on that behavior. The strings `'before'` and `'after'` still enable automatic list matching, but prefer an explicit target. `'none'` is now the default.

## Removing Items from Lists

Let's say we want to move a post from the inbox to an archive. Pass the inbox list as `remove.from` and the post's view ref as `remove.node`. Use `insert` in the same call to add the post to the archive.

```tsx
await fate.mutations.post.archive({
  input: { id: postRef.id },
  optimistic: { archived: true },
  remove: { from: inbox, node: postRef },
  insert: { into: archivedPosts, position: 'before' },
});
```

The post disappears from the inbox immediately. If the mutation fails, fate rolls back both list changes. The post itself stays in the cache. Pass an array of removal objects to remove more than one item or update several lists.

```tsx
await fate.mutations.post.archive({
  input: { id: postRef.id },
  remove: [
    { from: inbox, node: postRef },
    { from: starredPosts, node: postRef },
  ],
});
```

Use the original array, connection, or deferred list returned by the same client. A deferred list still loads when a component reads it. If it loads while the mutation is pending, fate applies the removal to the loaded items. Removals also work with [offline mutations](/guide/persistence).

If archiving the post changes which items the server would return on the first page, add the list to [`invalidate`](#invalidating-lists).

## Invalidating Lists

Archiving a post might bring the next post into the first page of the inbox. Pass the inbox list to `invalidate` to fetch the updated page on the next request.

```tsx
await fate.mutations.post.archive({
  input: { id: postRef.id },
  invalidate: [inbox],
});
```

Use the original array or connection returned by the same client. When the mutation succeeds, fate marks the list stale and keeps its current items visible. The next `cache-first` request fetches the list again. Lists with other filters keep their cached results. To refresh the list immediately, use [`useRefetch`](/guide/requests#refreshing-requests).

Refreshing the first page replaces the previously loaded pages. You can load more pages from the refreshed list.

## Invalidating Records

Let's add a comment to a post. If the mutation doesn't return the post's updated comment count, pass the post's view ref to `invalidate`.

```tsx
await fate.mutations.comment.add({
  input: { content, postId: postRef.id },
  invalidate: [postRef],
});
```

When the mutation succeeds, fate marks the post's cached fields stale. A `cache-first` request refreshes the fields it selects. If it selects only the title, the comment count stays stale until a request selects it. You can pass both view refs and lists to `invalidate` in the same call.

If a change arrives from another client, pass the same targets directly to `fate.invalidate`. For example, a notification may name a post that a link is still prefetching.

```tsx
fate.invalidate([fate.ref('Post', postId, PostView)]);
```

This marks the record stale even when only one view is named. A response that started before the notification cannot restore its old fields, even on a first load. Invalidation keeps cached values readable and starts no request. Use your normal refresh policy for visible data. Hide stale content explicitly when the viewer must check access again.
