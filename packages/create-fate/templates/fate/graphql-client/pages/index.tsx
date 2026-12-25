import { Box, Card } from '@nkzw/design';
import { ConnectionRef, useListView, useRequest, useView, view, ViewRef } from 'react-fate';
import type { Post, User } from '../src/fate/graphql.ts';

const UserView = view<User>()({
  id: true,
  name: true,
  username: true,
});

const PostView = view<Post>()({
  author: UserView,
  title: true,
});

const PostConnectionView = {
  args: { first: 10 },
  items: {
    node: PostView,
  },
  pagination: {
    hasNext: true,
  },
};

const UserName = ({ user: userRef }: { user: ViewRef<'User'> }) => {
  const user = useView(UserView, userRef);

  return user.name ?? user.username ?? user.id;
};

const PostItem = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);

  return (
    <Card>
      <h3>{post.title}</h3>
      {post.author ? (
        <p>
          <UserName user={post.author} />
        </p>
      ) : null}
    </Card>
  );
};

const Viewer = ({ viewer: viewerRef }: { viewer: ViewRef<'User'> }) => {
  return (
    <Box as="section">
      <h2>
        <fbt desc="index: Viewer">Viewer</fbt>
      </h2>
      <p>
        <UserName user={viewerRef} />
      </p>
    </Box>
  );
};

const PostList = ({ posts: postsRef }: { posts: ConnectionRef<'Post'> }) => {
  const [posts] = useListView(PostConnectionView, postsRef);

  return (
    <section className="nkzw-stack" data-nkzw-gap="16">
      <h2>
        <fbt desc="index: Posts">Posts</fbt>
      </h2>
      {posts.map(({ node }) => (
        <PostItem key={node.id} post={node} />
      ))}
    </section>
  );
};

export default function HomePage() {
  const { posts, viewer } = useRequest({
    posts: { list: PostConnectionView },
    viewer: { view: UserView },
  });

  return (
    <main className="nkzw-stack" data-nkzw-gap="32">
      <header className="nkzw-stack">
        <div className="intro">
          <h1>
            <fbt desc="index: Use fate with an existing GraphQL server">
              Use fate with an existing GraphQL server
            </fbt>{' '}
          </h1>
        </div>
        <p>
          <fbt desc="GraphQL client setup instructions">
            Replace <code>src/fate/schema.graphql</code> with your server schema and point{' '}
            <code>VITE_GRAPHQL_URL</code> at your API.
          </fbt>
        </p>
      </header>

      {viewer ? <Viewer viewer={viewer} /> : null}
      <PostList posts={posts} />
    </main>
  );
}
