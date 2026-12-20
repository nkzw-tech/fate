import Stack, { VStack } from '@nkzw/stack';
import { useListView, useView, view, ViewRef } from 'react-fate';
import type { Category, Post } from '../fate/views.ts';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import Card from '../ui/Card.tsx';
import TagBadge, { TagView } from '../ui/TagBadge.tsx';
import { UserView } from '../ui/UserCard.tsx';
import H3 from './H3.tsx';
import Link from './Link.tsx';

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
    <VStack gap key={post.id}>
      <Stack alignCenter between gap={12}>
        <Link href={`/post/${post.id}`}>
          <span className="font-medium text-blue-600 no-underline hover:underline dark:text-blue-200">
            {post.title}
          </span>
        </Link>
        <span className="text-xs text-muted-foreground">
          <fbt desc="Post like count">
            <fbt:plural count={post.likes} many="likes" showCount="yes">
              like
            </fbt:plural>
          </fbt>
        </span>
      </Stack>
      <Stack alignCenter gap wrap>
        <span className="text-xs text-muted-foreground">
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

export default function CategoryCard({ category: categoryRef }: { category: ViewRef<'Category'> }) {
  const category = useView(CategoryView, categoryRef);
  const [posts, loadNext] = useListView(CategoryPosts, category.posts);

  return (
    <Card key={category.id}>
      <VStack gap={12}>
        <Stack alignCenter between gap={12}>
          <div>
            <Link href={`/category/${category.id}`}>
              <H3>{category.name}</H3>
            </Link>
            <p className="text-sm text-muted-foreground">{category.description}</p>
          </div>
          <Badge className="text-nowrap" variant="outline">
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
          <Button onClick={loadNext} variant="ghost">
            <fbt desc="Load more posts button">Load more posts</fbt>
          </Button>
        ) : null}
      </VStack>
    </Card>
  );
}
