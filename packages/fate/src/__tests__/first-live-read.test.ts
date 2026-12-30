import { expect, test, vi } from 'vite-plus/test';
import { clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView } from '../data-view.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import type { FateOperation } from '../protocol.ts';
import { clientRoot } from '../root.ts';
import { ConnectionTag, type ConnectionMetadata } from '../types.ts';
import { view } from '../view.ts';

type Post = {
  __typename: 'Post';
  author: { __typename: 'User'; id: string; name: string };
  id: string;
  likes: number;
  profile: { name: string };
  title: string;
};
const Title = view<Post>()({ id: true, title: true });
const Likes = view<Post>()({ id: true, likes: true });
const Both = view<Post>()({ id: true, likes: true, title: true });
const request = { posts: { ids: ['1'], view: Title } };
function fixture(at: number, published = 0) {
  const times: Array<number | undefined> = [];
  let reads = 0;
  const client = createClient({
    roots: { posts: clientRoot<Array<Post>, 'Post'>('Post') },
    transport: createHTTPTransport({
      fetch: async (_, init) => {
        const { operations }: { operations: Array<FateOperation> } = JSON.parse(String(init?.body));
        reads++;
        return Response.json({
          results: operations.map(({ args, id, ids, kind, select }) => {
            const post = {
              __typename: 'Post',
              id: ids?.[0] ?? (args?.after ? '2' : '1'),
              ...(select.includes('author.name') && {
                author: { __typename: 'User', id: 'a', name: 'Ada' },
              }),
              ...(select.includes('profile.name') && { profile: { name: 'Test' } }),
              ...(select.includes('title') && { title: at >= 200 ? 'New' : 'Old' }),
              ...(select.includes('likes') && { likes: 1 }),
            };
            return {
              data:
                kind === 'list'
                  ? {
                      items: [{ cursor: post.id, node: post }],
                      pagination: {
                        hasNext: !args?.after,
                        hasPrevious: !!args?.after,
                        nextCursor: post.id,
                      },
                    }
                  : (ids?.map((id) => ({ ...post, id })) ?? [post]),
              id,
              ok: true,
              readAt: at || undefined,
            };
          }),
          version: 4,
        });
      },
      live: () => ({
        async subscribe({ onStatus, since }) {
          times.push(since);
          onStatus?.({ missed: since !== undefined && since <= published, state: 'live' });
          return () => {};
        },
      }),
      url: 'https://example.com/fate',
    }),
    types: [
      {
        fields: {
          author: { type: 'User' },
          id: 'scalar',
          likes: 'scalar',
          profile: { embedded: 'Profile' },
          title: 'scalar',
        },
        type: 'Post',
      },
      { type: 'User' },
    ],
  });
  return {
    advance: (time: number) => {
      at = time;
    },
    client,
    reads: () => reads,
    times,
  };
}

test('first subscribe catches an edit between the snapshot and hydration, then reopens without another read', async () => {
  const server = fixture(100);
  await server.client.request({ posts: { ids: ['1'], view: Both } });
  const { client, reads, times } = fixture(300, 200);
  client.hydrate(structuredClone(server.client.dehydrate()));
  const { posts } = await client.request(request);
  expect(reads()).toBe(0);
  const stop = client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([100]);
  await vi.waitFor(async () =>
    expect((await client.readView(Title, posts[0])).data.title).toBe('New'),
  );
  stop();
  await Promise.resolve();
  client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([100, 300]);
  expect(reads()).toBe(1);
});

test('a newer snapshot cannot certify a title preserved from an older one', async () => {
  const a = fixture(100);
  const b = fixture(300);
  await a.client.request(request);
  await b.client.request({ posts: { ids: ['1'], view: Both } });
  const { client, times } = fixture(400);
  client.hydrate(a.client.dehydrate());
  client.hydrate(b.client.dehydrate());
  const { posts } = await client.request(request);
  expect((await client.readView(Title, posts[0])).data.title).toBe('Old');
  client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([100]);
});

test('refreshing one row leaves the rest of the same response at their original time', async () => {
  const { advance, client, times } = fixture(100);
  const { posts } = await client.request({ posts: { ids: ['1', '2'], view: Title } });
  advance(300);
  await client.request(request, { mode: 'network-only' });
  client.subscribeLiveView(Title, posts[0]);
  client.subscribeLiveView(Title, posts[1]);
  expect(times).toEqual([300, 100]);
});

test('a newer partial response only certifies the selection it supplied', async () => {
  const { advance, client, times } = fixture(100);
  const { posts } = await client.request(request);
  advance(300);
  const newer = await client.request({ posts: { ids: ['1'], view: Likes } });
  client.subscribeLiveView(Likes, newer.posts[0]);
  client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([300, 100]);
});

test.each([true, false])(
  'shared list topics recover an edit before either cursor subscribes (newer first: %s)',
  async (newerFirst) => {
    const { advance, client, reads, times } = fixture(100, 200);
    const open = async (args: { after?: string; first: number }) => {
      const { posts } = await client.request({ posts: { args, list: Title } });
      const metadata = (posts as typeof posts & { [ConnectionTag]: ConnectionMetadata })[
        ConnectionTag
      ];
      return { metadata, post: posts[0] };
    };
    const older = await open({ after: '1', first: 1 });
    advance(300);
    const newer = await open({ first: 1 });
    const [first, second] = newerFirst ? [newer, older] : [older, newer];
    client.subscribeLiveListView(Title, first.metadata);
    const topics = times.length;
    client.subscribeLiveListView(Title, second.metadata);
    client.subscribeLiveListView(Title, second.metadata);
    await vi.waitFor(async () =>
      expect((await client.readView(Title, older.post)).data.title).toBe('New'),
    );
    expect(times).toHaveLength(topics);
    if (newerFirst) {
      expect(reads()).toBe(3);
    }
  },
);

test('every list topic uses the oldest loaded page after pagination', async () => {
  const { advance, client, times } = fixture(100);
  const { posts } = await client.request({ posts: { args: { first: 1 }, list: Title } });
  const metadata = (posts as typeof posts & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];
  advance(300);
  await client.loadConnection(Title, metadata, { after: '1', first: 1 });
  client.subscribeLiveListView(Title, metadata);
  expect(times.length).toBeGreaterThan(0);
  expect(new Set(times)).toEqual(new Set([100]));
});

test('a local initializer does not force a second server read on hydration', async () => {
  const schema = clientSchema({
    roots: { draft: { id: 'main', type: 'Draft' } },
    types: {
      Draft: {
        defaults: (id) => ({ body: '', id }),
        view: dataView<{ body: string; id: string }>('Draft')({ body: true, id: true }),
      },
    },
  });
  const server = fixture(100);
  server.client.registerClientSchema(schema);
  await server.client.request(request);
  const { client, times } = fixture(300);
  client.registerClientSchema(schema);
  client.hydrate(server.client.dehydrate());
  const { posts } = await client.request(request);
  client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([100]);
});

test('merging a legacy snapshot cannot advance the time of a previously missing field', async () => {
  const old = fixture(100);
  await old.client.request(request);
  const { client, times } = fixture(300);
  await client.request({ posts: { ids: ['1'], view: Likes } });
  const { data, scope, version } = old.client.dehydrate();
  client.hydrate({ data, scope, version });
  const { posts } = await client.request(request);
  client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([0]);
});

test('checks the selected embedded leaves after a partial read', async () => {
  const Profile = view<Post>()({ profile: { name: true } });
  const { advance, client, times } = fixture(100);
  await client.request(request);
  advance(300);
  const { posts } = await client.request({ posts: { ids: ['1'], view: Profile } });
  client.subscribeLiveView(Profile, posts[0]);
  expect(times).toEqual([300]);
});

test('older linked records contribute to the first subscription time', async () => {
  const Author = view<Post>()({ author: { name: true } });
  const { client, times } = fixture(100);
  await client.request({ posts: { ids: ['1'], view: Author } });
  const newer = fixture(300);
  const other = { posts: { ids: ['2'], view: Author } };
  await newer.client.request(other);
  client.hydrate(newer.client.dehydrate());
  const { posts } = await client.request(other);
  client.subscribeLiveView(Author, posts[0]);
  expect(times).toEqual([100]);
});

test.each([true, false])(
  'disk records need a freshness check (existing fields: %s)',
  async (existing) => {
    const { client, times } = fixture(300);
    if (existing) {
      await client.request({ posts: { ids: ['1'], view: Likes } });
    }
    client.restorePersistenceData({
      rootLists: [],
      rootRequests: [],
      store: {
        coverage: [['Post:1', ['id', 'title']]],
        lists: [],
        records: [['Post:1', { __typename: 'Post', id: '1', title: 'Old' }]],
      },
    });
    const { posts } = await client.request(request);
    client.subscribeLiveView(Title, posts[0]);
    expect(times).toEqual([0]);
  },
);

test('disk data that loses a merge cannot make the live view stale', async () => {
  const { client, times } = fixture(300);
  const { posts } = await client.request(request);
  client.restorePersistenceData({
    rootLists: [],
    rootRequests: [],
    store: {
      coverage: [['Post:1', ['id', 'title']]],
      lists: [],
      records: [['Post:1', { __typename: 'Post', id: '1', title: 'Old' }]],
    },
  });
  client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([300]);
});

test('a legacy response cannot inherit the time of a different field', async () => {
  const { advance, client, times } = fixture(300);
  await client.request({ posts: { ids: ['1'], view: Likes } });
  advance(0);
  const { posts } = await client.request(request);
  client.subscribeLiveView(Title, posts[0]);
  expect(times).toEqual([0]);
});
