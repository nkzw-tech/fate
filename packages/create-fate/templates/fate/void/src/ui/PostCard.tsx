import { Badge, Button, Card, Field, Textarea } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { Link, useShared } from '@void/react';
import { fbs } from 'fbtee';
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
import type { Category, Comment as InlineComment, Post } from '../fate/server.ts';
import type { SharedData } from '../lib/shared.ts';
import TagBadge, { TagView } from '../ui/TagBadge.tsx';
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
          <fbt desc="Load more comments button">Load more comments</fbt>{' '}
        </Button>
      ) : null}
    </VStack>
  ) : null;
};

const CommentInput = ({
  error,
  post,
}: {
  error?: unknown;
  post: {
    commentCount: number;
    comments: Deferred<{ items: ReadonlyArray<{ node: ViewRef<'Comment'> }> }>;
    id: string;
  };
}) => {
  const fate = useFateClient();
  const { auth } = useShared<SharedData>();
  const user = auth.user;
  const [commentText, setCommentText] = useState('');

  const [result, addComment, isPending] = useFateAction(async () => {
    const content = commentText.trim();

    if (!content) {
      return;
    }

    const result = await fate.mutations.comment.add({
      input: { content, postId: post.id },
      insert: { into: post.comments, position: 'after' },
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
      <Field label={<fbt desc="Comment add label">Add a comment</fbt>}>
        {(control) => (
          <Textarea
            {...control}
            disabled={isPending}
            onChange={(event) => setCommentText(event.target.value)}
            onKeyDown={maybeSubmitComment}
            placeholder={fbs('Share your thoughts...', 'Placeholder text for comment input')}
            value={commentText}
          />
        )}
      </Field>
      {anyServerError ? (
        <p role="alert">
          {anyServerError instanceof Error ? (
            anyServerError.message
          ) : (
            <fbt desc="Error text">Something went wrong. Please try again.</fbt>
          )}
        </p>
      ) : null}
      <Stack end gap>
        <Button disabled={commentingIsDisabled} size="small" type="submit">
          <fbt desc="Post comment button">Post comment</fbt>{' '}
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
              <fbt desc="Like button">Like</fbt>{' '}
            </Button>
            {detail && (
              <Button
                action={() => handleLike({ slow: true })}
                disabled={likeIsPending}
                size="small"
              >
                <fbt desc="Like button with a slow request">Like (Slow)</fbt>{' '}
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
                {likeResult?.error ? (
                  <fbt desc="Very short error messages">Oops, try again!</fbt>
                ) : (
                  <fbt desc="Like button that triggers an error">Like (Error)</fbt>
                )}
              </Button>
            )}
            {detail && (
              <Button
                action={() => handleLike({ error: 'boundary' })}
                disabled={likeIsPending}
                size="small"
              >
                <fbt desc="Like button that triggers a network error">
                  Like (Network Error)
                </fbt>{' '}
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
                <fbt desc="Like button that can be pressed many times">Like (Many)</fbt>{' '}
              </Button>
            )}
            <Button
              action={handleUnlike}
              disabled={unlikeIsPending || post.likes === 0}
              size="small"
            >
              <fbt desc="Unlike button">Unlike</fbt>{' '}
            </Button>
          </Stack>
        </Stack>
        <p className="post-body">{post.content}</p>
        <p className="muted">- {author?.name ?? 'Unknown author'}</p>
        <VStack gap={16}>
          <h4>
            <fbt desc="Comment headline">
              <fbt:plural count={post.commentCount} many="Comments" showCount="ifMany">
                One Comment
              </fbt:plural>
            </fbt>
          </h4>
          <Suspense fallback={null}>
            <PostComments comments={post.comments} post={post} />
          </Suspense>
          <ErrorBoundary fallbackRender={({ error }) => <CommentInput error={error} post={post} />}>
            <CommentInput post={post} />
          </ErrorBoundary>
        </VStack>
      </VStack>
    </Card>
  );
}
