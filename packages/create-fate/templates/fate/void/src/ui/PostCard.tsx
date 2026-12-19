import Stack, { VStack } from '@nkzw/stack';
import { useShared } from '@void/react';
import { cx } from 'class-variance-authority';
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
import { Button } from '../ui/Button.tsx';
import Card from '../ui/Card.tsx';
import TagBadge, { TagView } from '../ui/TagBadge.tsx';
import { Badge } from './Badge.tsx';
import CommentCard, { CommentView } from './CommentCard.tsx';
import H3 from './H3.tsx';
import Link from './Link.tsx';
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
        <Button onClick={loadNext} variant="ghost">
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
      <span className="text-sm font-medium text-foreground">
        <fbt desc="Comment add label">Add a comment</fbt>
      </span>
      <textarea
        className="squircle min-h-20 w-full border border-gray-200/80 bg-gray-100/50 p-3 text-sm placeholder-gray-500 transition outline-none focus:border-gray-500 focus:ring-2 focus:ring-gray-200 disabled:opacity-50 dark:border-neutral-800 dark:bg-neutral-900/40 dark:placeholder-gray-400"
        disabled={isPending}
        onChange={(event) => setCommentText(event.target.value)}
        onKeyDown={maybeSubmitComment}
        placeholder={fbs('Share your thoughts...', 'Placeholder text for comment input')}
        value={commentText}
      />
      {anyServerError ? (
        <p className="text-sm text-destructive">
          {anyServerError instanceof Error ? (
            anyServerError.message
          ) : (
            <fbt desc="Error text">Something went wrong. Please try again.</fbt>
          )}
        </p>
      ) : null}
      <Stack end gap>
        <Button disabled={commentingIsDisabled} size="sm" type="submit" variant="secondary">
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
              <H3>{post.title}</H3>
            </Link>
            <Stack alignCenter gap wrap>
              {category ? (
                <Link href={`/category/${category.id}`}>
                  <Badge className="bg-blue-50 text-blue-600 transition hover:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-200 dark:hover:bg-blue-900/60">
                    {category.name}
                  </Badge>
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
            <Stack
              alignCenter
              className="squircle bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-800 dark:bg-neutral-800 dark:text-white"
              gap
            >
              <span>👍</span>
              <span>
                {post.likes} {post.likes === 1 ? 'like' : 'likes'}
              </span>
            </Stack>
            <Button action={handleLike} disabled={likeIsPending} size="sm" variant="outline">
              <fbt desc="Like button">Like</fbt>{' '}
            </Button>
            {detail && (
              <Button
                action={() => handleLike({ slow: true })}
                disabled={likeIsPending}
                size="sm"
                variant="outline"
              >
                <fbt desc="Like button with a slow request">Like (Slow)</fbt>{' '}
              </Button>
            )}
            {detail && (
              <Button
                action={() => handleLike({ error: 'callSite' })}
                className={cx(
                  'w-32 transition-colors duration-150',
                  likeResult?.error ? 'border-red-500 text-red-500 hover:text-red-500' : '',
                )}
                disabled={likeIsPending}
                size="sm"
                variant="outline"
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
                size="sm"
                variant="outline"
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
                size="sm"
                variant="outline"
              >
                <fbt desc="Like button that can be pressed many times">Like (Many)</fbt>{' '}
              </Button>
            )}
            <Button
              action={handleUnlike}
              disabled={unlikeIsPending || post.likes === 0}
              size="sm"
              variant="outline"
            >
              <fbt desc="Unlike button">Unlike</fbt>{' '}
            </Button>
          </Stack>
        </Stack>
        <p className="text-sm leading-relaxed text-foreground/90 lg:text-base">{post.content}</p>
        <p className="text-sm text-muted-foreground">- {author?.name ?? 'Unknown author'}</p>
        <VStack gap={16}>
          <h4 className="text-base font-semibold text-foreground">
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
