# Deferred Views

Let's say a post's comments take longer to load than its title and content. Wrap `comments` in `defer` so the post can render first, and give the comments their own `Suspense` boundary:

```tsx
import { Suspense } from 'react';
import { defer, useListView, useView, view, Deferred, ViewRef } from 'react-fate';

const CommentView = view<Comment>()({
  content: true,
  id: true,
});

const CommentConnectionView = {
  args: { first: 3 },
  items: { node: CommentView },
};

const PostView = view<Post>()({
  comments: defer(CommentConnectionView),
  content: true,
  id: true,
  title: true,
});

function PostCard({ post: postRef }: { post: ViewRef<'Post'> }) {
  const post = useView(PostView, postRef);

  return (
    <article>
      <h2>{post.title}</h2>
      <p>{post.content}</p>
      <Suspense fallback={<CommentsSkeleton />}>
        <PostComments comments={post.comments} />
      </Suspense>
    </article>
  );
}

function PostComments({
  comments,
}: {
  comments: Deferred<{ items: ReadonlyArray<{ node: ViewRef<'Comment'> }> }>;
}) {
  const [items, loadNext] = useListView(CommentConnectionView, comments);

  return (
    <section>
      {items.map(({ node }) => (
        <CommentCard comment={node} key={node.id} />
      ))}
      {loadNext ? <button onClick={loadNext}>Load more</button> : null}
    </section>
  );
}
```

`title` and `content` are available when `useView(PostView, postRef)` returns. Reading the comments with `useListView` loads any missing data and suspends only `PostComments`.

`useView` and `useLiveListView` can read deferred values too. This works with every transport. GraphQL currently fetches deferred fields with separate queries, rather than streaming `@defer` responses.

## Prefetching deferred fields

If someone hovers over a link to a post, we can start loading the comments before they click. Pass `deferred: 'include'` to fetch all deferred fields in the request, including nested ones.

```ts
await fate.request({ post: { id, view: PostView } }, { deferred: 'include' });
```

Now the request waits for the comments, too. We don't have to change `PostCard` or `PostComments`. `post.comments` is still deferred, but `useListView` can read the comments from the cache. Without this option, fate waits until `PostComments` reads them to start loading them.

In a Void page prefetch, pass the same option to `context.fate.request(signal, request, { deferred: 'include' })`. When managing the cache lifetime yourself, pass the option to `fate.retain(request, { deferred: 'include' })` too.

## GraphQL streaming

For GraphQL servers with incremental delivery enabled, [streaming batched reads](/integrations/graphql#streaming-batched-reads) allows deferred follow-up requests to resolve independently within one HTTP response. This does not change when a deferred field is read or require different React hooks.
