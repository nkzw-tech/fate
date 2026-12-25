import type { Comment as InlineComment, Post } from '@app/server/src/router.ts';
import { Avatar, Button, Card } from '@nkzw/design';
import { MarkdownEditor } from '@nkzw/design-editor';
import { Markdown } from '@nkzw/design/markdown';
import Stack, { VStack } from '@nkzw/stack';
import { Link } from '@void/react';
import { fbs } from 'fbtee';
import { Heart } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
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
import AuthClient from '../user/AuthClient.tsx';
import CommentCard, { CommentView } from './CommentCard.tsx';
import { UserView } from './UserCard.tsx';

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
  commentCount: true,
  comments: defer(CommentConnectionView),
  content: true,
  id: true,
  likes: true,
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
          <fbt desc="Load more comments button">Load more comments</fbt>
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
  const { data: session } = AuthClient.useSession();
  const user = session?.user;
  const [commentText, setCommentText] = useState('');

  const [addCommentResult, handleAddComment, addCommentIsPending] = useFateAction(async () => {
    const content = commentText.trim();

    if (!content) {
      return;
    }

    const result = await fate.mutations.comment.add({
      input: { content, postId: post.id },
      insert: { into: post.comments, position: 'after' },
      optimistic: {
        author: user
          ? {
              id: user.id,
              name: user.name ?? 'Anonymous',
            }
          : null,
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

  const label = fbs('Add a comment', 'Comment add label');
  const commentingIsDisabled = addCommentIsPending || commentText.trim().length === 0;

  const anyServerError = error || addCommentResult?.error;

  return (
    <VStack action={handleAddComment} as="form" gap>
      <div className="nkzw-form-field">
        <span className="nkzw-label">{label}</span>
        <MarkdownEditor
          action={handleAddComment}
          aria-label={label}
          onChange={setCommentText}
          placeholder={fbs('Share your thoughts...', 'Placeholder text for comment input')}
          readOnly={addCommentIsPending}
          toolbar={false}
          value={commentText}
        />
      </div>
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
          <fbt desc="Post comment button">Post comment</fbt>
        </Button>
      </Stack>
    </VStack>
  );
};

export function PostCard({ detail, post: postRef }: { detail?: boolean; post: ViewRef<'Post'> }) {
  const fate = useFateClient();
  const post = useLiveView(PostView, postRef);
  const author = useView(UserView, post.author);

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
    <Card className="post">
      <VStack gap={16}>
        <Stack alignCenter className="author" gap={8}>
          <Avatar decorative name={author?.name ?? '?'} size="small" />
          {author?.name ?? 'Unknown author'}
        </Stack>
        <VStack gap={12}>
          {detail ? (
            <h1>{post.title}</h1>
          ) : (
            <Link href={`/post/${post.id}`}>
              <h3>{post.title}</h3>
            </Link>
          )}
        </VStack>
        <Markdown className="post-body" headingOffset={detail ? 1 : 3}>
          {post.content ?? ''}
        </Markdown>
        <Stack alignCenter gap={12} wrap>
          <Stack alignCenter className="likes" gap={4}>
            <Heart aria-hidden size={16} />
            <span>
              <fbt desc="Like count">
                <fbt:plural count={post.likes} many="Likes" showCount="yes">
                  Like
                </fbt:plural>
              </fbt>
            </span>
          </Stack>
          <Button action={() => handleLike()} disabled={likeIsPending} size="small">
            <fbt desc="Like button">Like</fbt>
          </Button>
          {detail && (
            <Button action={() => handleLike({ slow: true })} disabled={likeIsPending} size="small">
              <fbt desc="Like button with a slow request">Like (Slow)</fbt>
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
              <fbt desc="Like button that triggers a network error">Like (Network Error)</fbt>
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
              <fbt desc="Like button that can be pressed many times">Like (Many)</fbt>
            </Button>
          )}
          <Button action={handleUnlike} disabled={unlikeIsPending || post.likes === 0} size="small">
            <fbt desc="Unlike button">Unlike</fbt>
          </Button>
        </Stack>
        <VStack className="discussion" gap={16}>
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
