import { Box, Button } from '@nkzw/design';
import { Markdown } from '@nkzw/design/markdown';
import Stack from '@nkzw/stack';
import { Link, useShared } from '@void/react';
import { X } from 'lucide-react';
import { useFateClient, useView, view, ViewRef } from 'react-fate';
import type { Comment } from '../fate/views.ts';
import type { SharedData } from '../lib/shared.ts';

export const CommentView = view<Comment>()({
  author: {
    id: true,
    name: true,
    username: true,
  },
  content: true,
  id: true,
});

export const CommentViewWithPostCount = view<Comment>()({
  ...CommentView,
  post: { commentCount: true },
});

export default function CommentCard({
  comment: commentRef,
  link,
  post,
}: {
  comment: ViewRef<'Comment'>;
  link?: boolean;
  post: { commentCount: number; id: string; title: string };
}) {
  const fate = useFateClient();
  const { auth } = useShared<SharedData>();
  const comment = useView(CommentView, commentRef);
  const { author } = comment;
  const canDelete = auth.user?.id === author?.id;

  return (
    <Box className="comment" key={comment.id}>
      <Stack between gap={16}>
        <p>{author?.name ?? 'Anonymous'}</p>
        {canDelete ? (
          <Button
            action={async () => {
              await fate.mutations.comment.delete({
                delete: true,
                input: { id: comment.id },
                optimistic: {
                  post: { commentCount: post.commentCount - 1, id: post.id },
                },
                view: view<Comment>()({
                  id: true,
                  post: { commentCount: true },
                }),
              });
            }}
            aria-label="Delete comment"
            icon={<X />}
            iconOnly
            size="small"
            variant="quiet"
          />
        ) : null}
      </Stack>
      <Markdown headingOffset={4}>{comment.content}</Markdown>
      {link && <Link href={`/post/${post.id}`}>{post.title}</Link>}
    </Box>
  );
}
