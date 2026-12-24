import { VStack } from '@nkzw/stack';
import { useParams } from '@void/react';
import { useRequest } from 'react-fate';
import { PostCard, PostView } from '../../src/ui/PostCard.tsx';

export default function PostPage() {
  const { id } = useParams<'/post/[id]'>();

  if (!id) {
    throw new Error('fate: Post ID is required.');
  }

  const { post } = useRequest({
    post: { id, view: PostView },
  });

  return (
    <VStack as="main" gap={32}>
      <PostCard detail key={id} post={post} />
    </VStack>
  );
}
