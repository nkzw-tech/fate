import { Box, Button, Card, Grid, Page, TextField } from '@nkzw/design';
import { Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  FateClient,
  useFateAction,
  useListView,
  useRequest,
  useView,
  view,
  type ViewRef,
} from 'react-fate';
import { createFateClient } from './.fate/client.generated.ts';
import type { Post } from './blog/server.ts';
import type { User } from './directory/.fate/graph.generated.ts';
import './style.css';

const client = createFateClient({ url: '/fate' });
const UserView = view<User>()({ name: true });
const PostView = view<Post>()({ author: UserView, location: true, title: true });

const Feed = { items: { node: PostView }, pagination: { hasNext: true } } as const;

function PostCard({ post }: { post: ViewRef<'Post'> }) {
  const { author: ref, location, title } = useView(PostView, post);
  const author = useView(UserView, ref);
  return (
    <Card>
      <img alt="" src={`/${location}.svg`} />
      <div className="caption">
        <small>{location}</small>
        <h2>{title}</h2>
        {author && (
          <p>
            By <strong>{author.name}</strong>
          </p>
        )}
      </div>
    </Card>
  );
}

function Profile({ user }: { user: ViewRef<'User'> }) {
  const { name } = useView(UserView, user);
  const [draft, setDraft] = useState(name);
  const [message, save, pending] = useFateAction(async () => {
    const result = await client.mutations.user.rename({
      input: { name: draft.trim() },
      view: UserView,
    });
    return result.error?.message ?? '';
  }, '');
  return (
    <Box>
      <form action={save}>
        <div>
          <h2>
            <label htmlFor="name">Your byline</label>
          </h2>
          <p>Change your name in Directory to update both bylines in Blog.</p>
        </div>
        <div>
          <TextField
            id="name"
            maxLength={32}
            onChange={(e) => setDraft(e.target.value)}
            required
            value={draft}
          />
          <Button disabled={pending || !draft.trim() || name === draft.trim()} type="submit">
            Save name
          </Button>
          <output>{name === draft.trim() || pending ? '' : message}</output>
        </div>
      </form>
    </Box>
  );
}

function Journal() {
  const { posts, user } = useRequest({
    posts: { list: Feed },
    user: { id: 'ada', view: UserView },
  });
  const [items] = useListView(Feed, posts);
  return (
    <>
      <h1>Field notes</h1>
      <Grid columns={3} gap={24}>
        {items.map(({ node }) => node && <PostCard key={node.id} post={node} />)}
      </Grid>
      {user && <Profile user={user} />}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <div data-nkzw="auto">
    <Page className="nkzw-stack" data-nkzw-gap="24" width="wide">
      <img alt="fate" height={36} src="/fate-logo.svg" width={67} />
      <FateClient client={client}>
        <Suspense fallback="Loading posts…">
          <Journal />
        </Suspense>
      </FateClient>
    </Page>
  </div>,
);
