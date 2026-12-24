import { Button } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { Link } from '@void/react';
import { ConnectionRef, useListView, useRequest } from 'react-fate';
import { PostCard, PostView } from '../src/ui/PostCard.tsx';
import UserCard, { UserView } from '../src/ui/UserCard.tsx';

const PostConnectionView = {
  args: { first: 3 },
  items: {
    node: PostView,
  },
  pagination: {
    hasNext: true,
  },
};

const PostFeed = ({ posts: postsRef }: { posts: ConnectionRef<'Post'> }) => {
  const [posts, loadNext] = useListView(PostConnectionView, postsRef);

  return posts.length ? (
    <VStack gap={16}>
      <h2>
        <fbt desc="Latest posts header">Latest posts</fbt>
      </h2>
      <VStack gap={32}>
        {posts.map(({ node }) => (
          <PostCard key={node.id} post={node} />
        ))}
        {loadNext ? (
          <Stack center>
            <Button onClick={loadNext} variant="quiet">
              <fbt desc="Load more posts button">Load more posts</fbt>
            </Button>
          </Stack>
        ) : null}
      </VStack>
    </VStack>
  ) : null;
};

export default function HomePage() {
  const { posts, viewer } = useRequest({
    posts: { list: PostConnectionView },
    viewer: { view: UserView },
  });

  return (
    <VStack as="main" gap={32}>
      <div className="feed">
        <div className="intro">
          <h1>
            <fbt desc="Description of fate">A modern data client for the web.</fbt>
          </h1>
          <Stack alignCenter gap={12} wrap>
            {!viewer?.id && (
              <>
                <Link className="nkzw-button" href="/login">
                  <fbt desc="Login button">Login</fbt>
                </Link>
                <span className="muted">
                  <fbt desc="Login button label">Sign in to post comments.</fbt>
                </span>
              </>
            )}
          </Stack>
        </div>
        {viewer?.id && <UserCard user={viewer} />}
      </div>
      {posts && <PostFeed posts={posts} />}
    </VStack>
  );
}
