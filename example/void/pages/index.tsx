import { Button } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { Link, useShared } from '@void/react';
import { CircleMinus, CirclePlus } from 'lucide-react';
import { Activity, useState } from 'react';
import { ConnectionRef, useListView, useRequest, ViewRef } from 'react-fate';
import type { SharedData } from '../src/lib/shared.ts';
import CategoryCard, { CategoryView } from '../src/ui/CategoryCard.tsx';
import CreatePost from '../src/ui/CreatePost.tsx';
import EventCard, { EventView } from '../src/ui/EventCard.tsx';
import { PostCard, PostView } from '../src/ui/PostCard.tsx';
import UserCard, { UserCardView } from '../src/ui/UserCard.tsx';

const PostConnectionView = {
  args: { first: 3 },
  items: {
    node: PostView,
  },
  pagination: {
    hasNext: true,
  },
};

const PostFeed = ({
  posts: postsRef,
  user,
}: {
  posts: ConnectionRef<'Post'>;
  user: ViewRef<'User'> | null;
}) => {
  const [showPostEditor, setShowPostEditor] = useState(false);
  const [posts, loadNext] = useListView(PostConnectionView, postsRef);

  return posts.length || user ? (
    <VStack gap={16}>
      <Stack alignCenter between gap={16}>
        <h2>Latest posts</h2>
        {user && (
          <Button
            aria-expanded={showPostEditor}
            aria-label="Create post"
            icon={showPostEditor ? <CircleMinus /> : <CirclePlus />}
            iconOnly
            onClick={() => setShowPostEditor(!showPostEditor)}
          />
        )}
      </Stack>
      <VStack gap={32}>
        <Activity mode={showPostEditor ? 'visible' : 'hidden'}>
          <CreatePost user={user} />
        </Activity>
        {posts.map(({ node }) => (
          <PostCard key={node.id} post={node} />
        ))}
        {loadNext ? (
          <Stack center>
            <Button onClick={loadNext} variant="quiet">
              Load more posts
            </Button>
          </Stack>
        ) : null}
      </VStack>
    </VStack>
  ) : null;
};

const CategoryFeed = ({ categories }: { categories: Array<ViewRef<'Category'>> }) =>
  categories.length ? (
    <VStack gap={16}>
      <h2>Explore by theme</h2>
      <VStack gap={24}>
        {categories.map((category) => (
          <CategoryCard category={category} key={category.id} />
        ))}
      </VStack>
    </VStack>
  ) : null;

const EventFeed = ({ events }: { events: Array<ViewRef<'Event'>> }) =>
  events.length ? (
    <VStack gap={16}>
      <h2>Events</h2>
      <VStack gap={24}>
        {events.map((event) => (
          <EventCard event={event} key={event.id} />
        ))}
      </VStack>
    </VStack>
  ) : null;

export default function HomePage() {
  const { auth } = useShared<SharedData>();
  const user = auth.user;
  const { categories, events, posts, viewer } = useRequest({
    categories: { list: CategoryView },
    events: { list: EventView },
    posts: { list: PostConnectionView },
    viewer: { view: UserCardView },
  });

  return (
    <VStack as="main" gap={32}>
      <div className="feed">
        <div className="intro">
          <h1>A modern data client for the web.</h1>
          <Stack alignCenter gap={12} wrap>
            {!user && (
              <>
                <Link className="nkzw-button" href="/login">
                  Login
                </Link>
                <span className="muted">Sign in to post comments.</span>
              </>
            )}
          </Stack>
        </div>
        {viewer && <UserCard viewer={viewer} />}
      </div>
      <div className="feed">
        <PostFeed posts={posts} user={viewer} />
        <VStack gap={24}>
          <CategoryFeed categories={categories} />
          <EventFeed events={events} />
        </VStack>
      </div>
    </VStack>
  );
}
