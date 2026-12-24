import { Badge, Button, Card, Field, Textarea } from '@nkzw/design';
import type { Category, Comment as InlineComment } from '@nkzw/fate-server/src/trpc/router.ts';
import Stack, { VStack } from '@nkzw/stack';
import { Link } from '@void/react';
import { KeyboardEvent, Suspense, useEffect, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import {
  defer,
  type Deferred,
  temporaryId,
  useLiveListView,
  useFateAction,
  useFateClient,
  useLiveView,
  useView,
  view,
  ViewRef,
} from 'react-fate';
import type { Post } from '../state.ts';
import TagBadge, { TagView } from '../ui/TagBadge.tsx';
import AuthClient from '../user/AuthClient.tsx';
import CommentCard, { CommentView } from './CommentCard.tsx';
import { UserView } from './UserCard.tsx';

const CategorySummaryView = view<Category>()({
  id: true,
  name: true,
});

const CommentConnectionView = {
  args: { first: 3 },
  items: {
    node: CommentView,
  },
  live: {
    append: 'visible',
  },
};

export const PostView = view<Post>()({
  author: UserView,
  bookmarked: true,
  category: CategorySummaryView,
  commentCount: true,
  comments: defer(CommentConnectionView),
  content: true,
  id: true,
  likes: true,
  tags: {
    items: {
      node: TagView,
    },
  },
  title: true,
});

const PostComments = ({
  comments,
  post,
}: {
  comments: Deferred<{ items: ReadonlyArray<{ node: ViewRef<'Comment'> }> }>;
  post: { commentCount: number; id: string; title: string };
}) => {
  const [items, loadNext] = useLiveListView(CommentConnectionView, comments);

  return items.length > 0 ? (
    <VStack gap={12}>
      {items.map(({ node }) => (
        <CommentCard comment={node} key={node.id} post={post} />
      ))}
      {loadNext ? (
        <Button onClick={loadNext} variant="quiet">
          Load more comments
        </Button>
      ) : null}
    </VStack>
  ) : null;
};

const CommentInput = ({
  error,
  post,
  postRef,
}: {
  error?: unknown;
  post: {
    commentCount: number;
    comments: Deferred<{ items: ReadonlyArray<{ node: ViewRef<'Comment'> }> }>;
    id: string;
  };
  postRef: ViewRef<'Post'>;
}) => {
  const fate = useFateClient();
  const { data: session } = AuthClient.useSession();
  const user = session?.user;
  const [commentText, setCommentText] = useState('');

  const [result, addComment, isPending] = useFateAction(async () => {
    const content = commentText.trim();

    if (!content) {
      return;
    }

    const result = await fate.mutations.comment.add({
      input: { content, postId: post.id },
      insert: { into: post.comments, position: 'after' },
      invalidate: [postRef],
      optimistic: {
        author: user ? { id: user.id, name: user.name } : null,
        content,
        id: temporaryId(),
        post: { commentCount: post.commentCount + 1, id: post.id },
      },
      view: view<InlineComment>()({
        ...CommentView,
        post: { commentCount: true },
      }),
    });

    if (!result.error) {
      setCommentText('');
    }

    return result;
  }, null);

  const maybeSubmitComment = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      addComment();
    }
  };

  const commentingIsDisabled = isPending || commentText.trim().length === 0;

  const anyServerError = error || result?.error;

  return (
    <VStack action={addComment} as="form" gap>
      <Field label={'Add a comment'}>
        {(control) => (
          <Textarea
            {...control}
            disabled={isPending}
            onChange={(event) => setCommentText(event.target.value)}
            onKeyDown={maybeSubmitComment}
            placeholder={
              user?.name ? `Share your thoughts, ${user.name}!` : 'Share your thoughts...'
            }
            value={commentText}
          />
        )}
      </Field>
      {anyServerError ? (
        <p role="alert">
          {anyServerError instanceof Error
            ? anyServerError.message
            : 'Something went wrong. Please try again.'}
        </p>
      ) : null}
      <Stack end gap>
        <Button disabled={commentingIsDisabled} size="small" type="submit">
          Post comment
        </Button>
      </Stack>
    </VStack>
  );
};

export function PostCard({ detail, post: postRef }: { detail?: boolean; post: ViewRef<'Post'> }) {
  const fate = useFateClient();
  const post = useLiveView(PostView, postRef);
  const author = useView(UserView, post.author);
  const category = useView(CategorySummaryView, post.category);
  const tags = post.tags?.items ?? [];

  const [, likeAndBookmark, bookmarking] = useFateAction(fate.actions.post.likeAndBookmark, null);
  const [likeResult, likeAction, likeIsPending] = useFateAction(fate.actions.post.like, null);
  const [, unlikeAction, unlikeIsPending] = useFateAction(fate.actions.post.unlike, null);

  useEffect(() => {
    if (likeResult?.error && !likeIsPending) {
      const timeout = setTimeout(() => likeAction('reset'), 3000);
      return () => clearTimeout(timeout);
    }
  }, [likeAction, likeIsPending, likeResult]);

  // Live updates can already include our like before its response arrives.
  const optimisticLikes = (delta: number) => {
    const likes = fate.peekView(PostView, postRef)?.data.likes;
    return likes === undefined ? undefined : { likes: Math.max(0, likes + delta) };
  };

  const handleLike = (options?: { error?: 'boundary' | 'callSite'; slow?: boolean }) => {
    likeAction({
      input: { id: post.id, ...options },
      optimistic: optimisticLikes(1),
      view: PostView,
    });
  };

  const handleUnlike = () => {
    unlikeAction({
      input: { id: post.id },
      optimistic: optimisticLikes(-1),
      view: PostView,
    });
  };

  return (
    <Card>
      <VStack gap={16}>
        <Stack gap wrap>
          <Button
            onClick={() => void fate.mutations.post.bookmark({ input: { id: post.id } })}
            size="small"
            variant="quiet"
          >
            {post.bookmarked ? '★ Bookmarked' : '☆ Bookmark'}
          </Button>
          <Button
            action={() => likeAndBookmark({ input: { id: post.id }, view: PostView })}
            disabled={bookmarking}
            size="small"
            variant="quiet"
          >
            Like & bookmark
          </Button>
        </Stack>
        <Stack alignStart between gap={16} wrap>
          <VStack gap>
            <Link href={`/post/${post.id}`}>
              <h3>{post.title}</h3>
            </Link>
            <Stack alignCenter gap wrap>
              {category ? (
                <Link href={`/category/${category.id}`}>
                  <Badge>{category.name}</Badge>
                </Link>
              ) : null}
              {tags.length ? (
                <Stack gap wrap>
                  {tags.map(({ node }) => (
                    <TagBadge key={node.id} tag={node} />
                  ))}
                </Stack>
              ) : null}
            </Stack>
          </VStack>
          <Stack alignCenter gap={12} wrap>
            <Stack alignCenter gap>
              <span>👍</span>
              <span>
                {post.likes} {post.likes === 1 ? 'like' : 'likes'}
              </span>
            </Stack>
            <Button action={() => handleLike()} disabled={likeIsPending} size="small">
              Like
            </Button>
            {detail && (
              <Button
                action={() => handleLike({ slow: true })}
                disabled={likeIsPending}
                size="small"
              >
                Like (Slow)
              </Button>
            )}
            {detail && (
              <Button
                action={() => handleLike({ error: 'callSite' })}
                disabled={likeIsPending}
                fixedWidth={144}
                size="small"
                tone={likeResult?.error ? 'danger' : undefined}
              >
                {likeResult?.error ? 'Oops, try again!' : `Like (Error)`}
              </Button>
            )}
            {detail && (
              <Button
                action={() => handleLike({ error: 'boundary' })}
                disabled={likeIsPending}
                size="small"
              >
                Like (Network Error)
              </Button>
            )}
            {detail && (
              <Button
                onClick={() =>
                  fate.mutations.post.like({
                    input: { id: post.id },
                    optimistic: optimisticLikes(1),
                    view: PostView,
                  })
                }
                size="small"
              >
                Like (Many)
              </Button>
            )}
            <Button
              action={handleUnlike}
              disabled={unlikeIsPending || post.likes === 0}
              size="small"
            >
              Unlike
            </Button>
          </Stack>
        </Stack>
        <p className="post-body">{post.content}</p>
        <p className="muted">- {author?.name ?? 'Unknown author'}</p>
        <VStack gap={16}>
          <h4>
            {post.commentCount} {post.commentCount === 1 ? 'Comment' : 'Comments'}
          </h4>
          <Suspense fallback={null}>
            <PostComments comments={post.comments} post={post} />
          </Suspense>
          <ErrorBoundary
            fallbackRender={({ error }) => (
              <CommentInput error={error} post={post} postRef={postRef} />
            )}
          >
            <CommentInput post={post} postRef={postRef} />
          </ErrorBoundary>
        </VStack>
      </VStack>
    </Card>
  );
}
