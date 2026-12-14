/**
 * @vitest-environment node
 */

import { clientRoot, createClient, defer, type RequestOptions, view } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { prefetch } from '../server.ts';

// Proposal: a request option that fetches a view's deferred fields eagerly, so
// a page's loader can load one request that uses `defer` instead of splitting
// each section into its own request. Today the only way is
// `client.readDeferred`, once per deferred field. The same gap in Void's
// `prefetch` export is covered in `page-prefetch.test.tsx`.

type User = { __typename: 'User'; id: string; name: string };
type Post = { __typename: 'Post'; author: User; id: string; title: string };

const AuthorView = view<User>()({ id: true, name: true });
// The author section loads after the post renders.
const PostView = view<Post>()({ author: defer(AuthorView), id: true, title: true });
const request = { post: { id: '1', view: PostView } };

const author = { __typename: 'User', id: '7', name: 'Ada' } as const;
// Returns the author only when a read selects it.
const fetchById = vi.fn(
  async (_type: string, _ids: Array<string | number>, select: Iterable<string>) => [
    {
      __typename: 'Post',
      id: '1',
      title: 'Hello',
      ...(new Set(select).has('author.name') && { author }),
    },
  ],
);

const makeClient = () =>
  createClient({
    gcReleaseBufferSize: 0,
    roots: { post: clientRoot<Post, 'Post'>('Post') },
    transport: { fetchById },
    types: [{ fields: { author: { type: 'User' } }, type: 'Post' }, { type: 'User' }],
  });
type Client = ReturnType<typeof makeClient>;

vi.mock('@nkzw/fate/client', () => ({ createFateClient: () => makeClient() }));

// `RequestOptions` has no `deferred` key yet. The cast passes it at runtime,
// where `prefetch` forwards it to `client.request`, which ignores it today.
const includeDeferred = { deferred: 'include' } as RequestOptions;

// Reads the post and opens its deferred author, counting network reads.
async function readAuthor(client: Client) {
  fetchById.mockClear();
  const { post } = await client.request(request);
  const { data } = await client.readView(PostView, post);
  const { data: ref } = await client.readDeferred(data.author);
  const { data: user } = await client.readView(AuthorView, ref);
  return { fetches: fetchById.mock.calls.length, name: user.name };
}

test('a loader can load deferred fields eagerly only by opening each one', async () => {
  // Today's workaround: the loader knows every deferred field and opens it.
  const { snapshot } = await prefetch(async (fate: Client) => {
    const { post } = await fate.request(request);
    const { data } = await fate.readView(PostView, post);
    await fate.readDeferred(data.author);
  });
  const browser = makeClient();
  browser.hydrate(snapshot);
  expect(await readAuthor(browser)).toEqual({ fetches: 0, name: 'Ada' });
});

test.fails('a loader snapshot includes deferred fields when the request asks for them', async () => {
  const { snapshot } = await prefetch(async (fate: Client) => {
    await fate.request(request, includeDeferred);
  });
  const browser = makeClient();
  browser.hydrate(snapshot);
  // Fails today: the snapshot has only the eager fields, so opening the
  // author after hydration goes back to the network.
  expect(await readAuthor(browser)).toEqual({ fetches: 0, name: 'Ada' });
});
