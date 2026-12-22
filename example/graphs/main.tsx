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
    <article>
      <img alt="" src={`/${location}.svg`} />
      <small>{location}</small>
      <h2>{title}</h2>
      {author && (
        <p>
          By <strong>{author.name}</strong>
        </p>
      )}
    </article>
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
    <form action={save}>
      <div>
        <h2>
          <label htmlFor="name">Your byline</label>
        </h2>
        <p>Blog stores the posts. Rename yourself in Directory to update both of your bylines.</p>
      </div>
      <div>
        <input
          id="name"
          maxLength={32}
          onChange={(e) => setDraft(e.target.value)}
          required
          value={draft}
        />
        <button disabled={pending || !draft.trim() || name === draft.trim()} type="submit">
          {pending ? 'Saving…' : 'Save name'}
        </button>
        <output>{name === draft.trim() || pending ? '' : message}</output>
      </div>
    </form>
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
      <header>
        <h1>Field Notes</h1>
        <small>Japan &nbsp; / &nbsp; Vol. 01</small>
      </header>
      <section>{items.map(({ node }) => node && <PostCard key={node.id} post={node} />)}</section>
      {user && <Profile user={user} />}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <FateClient client={client}>
    <Suspense fallback="Loading posts…">
      <Journal />
    </Suspense>
  </FateClient>,
);
