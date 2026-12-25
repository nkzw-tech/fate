import type { Comment } from '@app/server/src/trpc/views.ts';
import { Box, Button } from '@nkzw/design';
import { Markdown } from '@nkzw/design/markdown';
import Stack from '@nkzw/stack';
import { Link } from '@void/react';
import { X } from 'lucide-react';
import { useView, view, ViewRef } from 'react-fate';
import { useFateClient } from 'react-fate';
import AuthClient from '../user/AuthClient.tsx';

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
  const comment = useView(CommentView, commentRef);
  const { author } = comment;
  const { data: session } = AuthClient.useSession();

  return (
    <Box className="comment" key={comment.id}>
      <Stack between gap={16}>
        <p>{author?.name ?? 'Anonymous'}</p>
        {author && author.id === session?.user.id ? (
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
