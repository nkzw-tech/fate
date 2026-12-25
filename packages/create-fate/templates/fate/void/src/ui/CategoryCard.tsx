import { Badge, Button, Card } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { Link } from '@void/react';
import { useListView, useView, view, ViewRef } from 'react-fate';
import type { Category, Post } from '../fate/views.ts';
import TagBadge, { TagView } from '../ui/TagBadge.tsx';
import { UserView } from '../ui/UserCard.tsx';

const CategoryPostView = view<Post>()({
  author: UserView,
  id: true,
  likes: true,
  tags: {
    items: {
      node: TagView,
    },
  },
  title: true,
});

const CategoryPost = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(CategoryPostView, postRef);
  const author = useView(UserView, post.author);
  const tags = post.tags?.items ?? [];

  return (
    <VStack className="related" gap={4} key={post.id}>
      <Stack alignCenter between gap={12}>
        <Link href={`/post/${post.id}`}>
          <span>{post.title}</span>
        </Link>
        <span className="muted">
          <fbt desc="Post like count">
            <fbt:plural count={post.likes} many="likes" showCount="yes">
              like
            </fbt:plural>
          </fbt>
        </span>
      </Stack>
      <Stack alignCenter gap wrap>
        <span className="muted">
          {author?.name ? (
            <fbt desc="Post author">
              by <fbt:param name="author">{author.name}</fbt:param>
            </fbt>
          ) : (
            <fbt desc="Anonymous post author">By an anonymous collaborator</fbt>
          )}
        </span>
        {tags.length ? (
          <Stack gap wrap>
            {tags.map(({ node }) => (
              <TagBadge key={node.id} tag={node} />
            ))}
          </Stack>
        ) : null}
      </Stack>
    </VStack>
  );
};

const CategoryPosts = {
  args: { first: 5 },
  items: { node: CategoryPostView },
};

export const CategoryView = view<Category>()({
  description: true,
  id: true,
  name: true,
  postCount: true,
  posts: CategoryPosts,
});

export default function CategoryCard({
  category: categoryRef,
  detail,
}: {
  category: ViewRef<'Category'>;
  detail?: boolean;
}) {
  const category = useView(CategoryView, categoryRef);
  const [posts, loadNext] = useListView(CategoryPosts, category.posts);

  return (
    <Card className="category" key={category.id}>
      <VStack gap={12}>
        <Stack alignCenter between gap={12}>
          <div>
            {detail ? (
              <h1>{category.name}</h1>
            ) : (
              <Link href={`/category/${category.id}`}>
                <h3>{category.name}</h3>
              </Link>
            )}
            <p className="muted">{category.description}</p>
          </div>
          <Badge variant="outline">
            <fbt desc="Category post count">
              <fbt:plural count={category.postCount} many="posts" showCount="yes">
                post
              </fbt:plural>
            </fbt>{' '}
          </Badge>
        </Stack>
        <VStack gap={12}>
          {posts.map(({ node }) => (
            <CategoryPost key={node.id} post={node} />
          ))}
        </VStack>
        {loadNext ? (
          <Button onClick={loadNext} variant="quiet">
            <fbt desc="Load more posts button">Load more posts</fbt>
          </Button>
        ) : null}
      </VStack>
    </Card>
  );
}
