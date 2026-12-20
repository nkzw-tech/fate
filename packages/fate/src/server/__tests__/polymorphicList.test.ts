import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { initTRPC } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { alias } from '../../alias.ts';
import { createClient } from '../../client.ts';
import { createClientSource } from '../../codegen/client.ts';
import { createSchema } from '../../codegen/schema.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { clientRoot } from '../../root.ts';
import { createTRPCTransport } from '../../transport.ts';
import type { AnyRecord, ViewRef } from '../../types.ts';
import { view } from '../../view.ts';
import { viewFor } from '../../viewFor.ts';
import { withConnection } from '../connection.ts';
import { memo, dataView, list, type DataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer, type InferFateAPI } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { resolvePolymorphicList } from '../polymorphicList.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import type { SourceDefinition } from '../source.ts';
import { bindViewProcedures } from '../sourceRouter.ts';
import { openLiveStream } from './fixtures/live.ts';

test.each(['native', 'trpc'] as const)(
  'loads and paginates a mixed connection through %s',
  async (kind) => {
    type Post = { id: string; title: string };
    type User = { id: string; name: string };
    const postView = dataView<Post>('Post')({ id: true, title: true });
    const userView = dataView<User>('User')({
      id: true,
      name: true,
      privateLabel: memo<User, string>({
        authorize: () => false,
        resolve: () => 'private',
      }),
    });
    const postSource: SourceDefinition = { id: 'id', view: postView };
    const userSource: SourceDefinition = { id: 'id', view: userView };
    const posts = [
      { id: '2', title: 'Second post' },
      { id: '1', title: 'First post' },
    ];
    const users = [
      { id: '2', name: 'Bea' },
      { id: '1', name: 'Ada' },
    ];
    const findPosts = vi.fn(async ({ ids }: { ids: Array<string> }) =>
      posts.filter(({ id }) => ids.includes(id)),
    );
    const findUsers = vi.fn(async ({ ids }: { ids: Array<string> }) =>
      users.filter(({ id }) => ids.includes(id)),
    );
    const sources = {
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) =>
        ('view' in target
          ? target
          : target.typeName === 'Post'
            ? postSource
            : userSource) as SourceDefinition<Item>,
      registry: createSourceRegistry([
        [postSource, { byIds: findPosts }],
        [userSource, { byIds: findUsers }],
      ]),
    };
    const entries = [
      { __typename: 'Post', cursor: 'post-1', id: '1' },
      { __typename: 'User', cursor: 'user-1', id: '1' },
      { __typename: 'Post', cursor: 'post-2', id: '2' },
      { __typename: 'User', cursor: 'user-2', id: '2' },
    ] as const;
    const feed = list(
      { Post: postView, User: userView },
      {
        async query({ cursor, direction, take }) {
          const index = entries.findIndex((entry) => entry.cursor === cursor);
          return direction === 'backward'
            ? entries.slice(0, index < 0 ? entries.length : index).slice(-take)
            : entries.slice(index + 1, index + 1 + take);
        },
        typeName: 'FeedItem',
      },
    );
    const Root = { feed };
    const fateServer = createFateServer({ live: createLiveEventBus(), roots: Root, sources });
    const t = initTRPC.create();
    const procedures = bindViewProcedures({
      ...sources,
      createConnectionProcedure: withConnection(t.procedure),
      procedure: t.procedure,
    });
    const appRouter = t.router({ feedItem: t.router(procedures({ view: feed })) });
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      return kind === 'native'
        ? fateServer.handleRequest(request)
        : fetchRequestHandler({ endpoint: '/trpc', req: request, router: appRouter });
    });
    type API = InferFateAPI<typeof fateServer>;
    const transport =
      kind === 'native'
        ? createHTTPTransport<API>({
            fetch,
            live: false,
            mixedLists: ['feed'],
            url: 'http://test.local/fate',
          })
        : createTRPCTransport<typeof appRouter>({
            byId: {},
            client: createTRPCClient<typeof appRouter>({
              links: [httpBatchLink({ fetch, url: 'http://test.local/trpc' })],
            }),
            lists: { feed: (client) => client.feedItem.list.query },
            mixedLists: ['feed'],
          });
    const roots = { feed: clientRoot<API['lists']['feed']['output'], 'FeedItem'>('FeedItem') };
    const { types } = createSchema([], Root);
    const generated = createClientSource({
      moduleExports: { appRouter, fateServer, Root },
      moduleName: './contract.ts',
      transport: kind,
    });
    expect(generated).toContain('possibleTypes: ["Post","User"]');
    expect(generated).toContain('mixedLists: ["feed"]');
    expect(generated).toContain(
      kind === 'native'
        ? 'live: true'
        : 'transport.subscribeConnection = liveTransport.subscribeConnection',
    );
    expect(fateServer.manifest.live).toEqual({});

    const client = createClient<[typeof roots, Record<never, never>]>({ roots, transport, types });
    type PostResult = Post & { __typename: 'Post' };
    type UserResult = User & { __typename: 'User'; privateLabel: string | null };
    const PostView = view<PostResult>()({ id: true, label: alias('title', true) });
    const UserView = view<UserResult>()({
      id: true,
      label: alias('name', { args: { prefix: '@' } }),
      privateLabel: true,
    });
    const FeedView = view<PostResult | UserResult>()({
      ...viewFor('Post', PostView),
      ...viewFor('User', UserView),
    });
    const request = { feed: { args: { first: 3 }, list: FeedView } };
    const result = await client.request(request);
    expectTypeOf(result.feed).toEqualTypeOf<Array<ViewRef<'Post'> | ViewRef<'User'>>>();
    expect(result.feed.map(({ __typename, id }) => [__typename, id])).toEqual([
      ['Post', '1'],
      ['User', '1'],
      ['Post', '2'],
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(findPosts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ids: ['1', '2'],
        plan: expect.objectContaining({ selectedPaths: new Set(['id', 'title']) }),
      }),
    );
    expect(findUsers).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ids: ['1'],
        plan: expect.objectContaining({
          args: { first: 3 },
          selectedPaths: new Set(['id', 'name', 'privateLabel']),
        }),
      }),
    );
    const read = await Promise.all(
      result.feed.map(async (ref) =>
        ref.__typename === 'Post'
          ? (await client.readView(PostView, ref)).data
          : (await client.readView(UserView, ref)).data,
      ),
    );
    expect(read).toMatchObject([
      { label: 'First post' },
      { label: 'Ada', privateLabel: null },
      { label: 'Second post' },
    ]);
    await client.request(request);
    expect(fetch).toHaveBeenCalledTimes(1);
    const next = await client.request({
      feed: { args: { after: 'post-2', first: 3 }, list: FeedView },
    });
    expect(next.feed).toMatchObject([{ __typename: 'User', id: '2' }]);
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(transport.fetchList!('feed', ['unregistered:name:Tag'])).rejects.toThrow(
      /Invalid list type selection/,
    );
    expect(findPosts).toHaveBeenCalledTimes(1);
    expect(findUsers).toHaveBeenCalledTimes(2);

    const previous = await client.request({
      feed: { args: { before: 'user-2', last: 2 }, list: FeedView },
    });
    expect(previous.feed).toMatchObject([
      { __typename: 'User', id: '1' },
      { __typename: 'Post', id: '2' },
    ]);
  },
);

test('keeps mixed-list-only sources out of native by-ID reads', async () => {
  const document = dataView<{ body: string; id: string }>('Document')({ body: true, id: true });
  const publicPost = dataView<{ id: string }>('Post')({ id: true });
  const documentSource = { id: 'id', view: document };
  const postSource = { id: 'id', view: publicPost };
  const documents = vi.fn(async () => [{ body: 'Private document', id: 'secret' }]);
  const server = createFateServer({
    roots: {
      feed: list(
        { Document: document, Post: publicPost },
        { query: async () => [], typeName: 'FeedItem' },
      ),
      posts: list(publicPost),
    },
    sources: {
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) =>
        ('view' in target
          ? target
          : target.typeName === 'Document'
            ? documentSource
            : postSource) as SourceDefinition<Item>,
      registry: createSourceRegistry([
        [documentSource, { byIds: documents }],
        [postSource, { byIds: async () => [{ id: 'public' }] }],
      ]),
    },
  });
  const response = await server.handleRequest(
    new Request('http://test.local/fate', {
      body: JSON.stringify({
        operations: [
          { id: '1', kind: 'list', name: 'feed', select: ['body'] },
          { id: 'invalid', kind: 'list', name: 'feed', select: ['id.label:title:Post'] },
          { id: '2', ids: ['secret'], kind: 'byId', select: ['body'], type: 'Document' },
          { id: '3', ids: ['public'], kind: 'byId', select: ['id'], type: 'Post' },
        ],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );

  expect(await response.json()).toMatchObject({
    results: [
      { data: { items: [] }, ok: true },
      { error: { code: 'VALIDATION_ERROR' }, ok: false },
      { error: { code: 'NOT_FOUND' }, ok: false },
      { data: [{ id: 'public' }], ok: true },
    ],
  });
  expect(documents).not.toHaveBeenCalled();
  expect(server.manifest.types).toEqual({ Post: true });
});

test('discovers mixed list member views from the root declaration', () => {
  const article = dataView<{ id: string }>('Article')({ id: true });
  const Root = {
    feed: { view: list({ Article: article }, { query: async () => [], typeName: 'FeedItem' }) },
  };
  const sources = createPrismaSourceAdapter({ views: { Root } });

  expect(sources.getSource(article).view).toBe(article);
  expect(createFateServer({ roots: Root, sources }).manifest.lists).toEqual({
    feed: { type: 'FeedItem' },
  });
});

test('rejects a repeated member even when the second occurrence is the lookahead row', async () => {
  const post = dataView<{ id: string }>('Post')({ id: true });
  const sources = createPrismaSourceAdapter({ views: { post } });
  const server = createFateServer({
    context: () => ({ prisma: { post: { findMany: async () => [{ id: 'post' }] } } }),
    roots: {
      feed: list(
        { Post: post },
        {
          query: async () => [
            { __typename: 'Post' as const, cursor: 'first', id: 'post' },
            { __typename: 'Post' as const, cursor: 'second', id: 'post' },
          ],
          typeName: 'FeedItem',
        },
      ),
    },
    sources,
  });
  const transport = createHTTPTransport({
    fetch: (input, init) => server.handleRequest(new Request(input, init)),
    live: false,
    url: 'http://test.local/fate',
  });

  await expect(transport.fetchList!('feed', ['id'], { first: 1 })).rejects.toThrow(
    /repeated member/,
  );
});

test('refreshes mixed live lists through the subscriber’s scoped list query', async () => {
  const post = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
  const live = createLiveEventBus();
  const sources = createPrismaSourceAdapter({ views: { post } });
  let visible = false;
  const findMany = vi.fn(async () => [{ id: 'post', title: 'Selected title' }]);
  const server = createFateServer({
    context: () => ({ prisma: { post: { findMany } } }),
    live,
    roots: {
      feed: list(
        { Post: post },
        {
          query: async () =>
            visible ? [{ __typename: 'Post' as const, cursor: 'post', id: 'post' }] : [],
          typeName: 'FeedItem',
        },
      ),
    },
    sources,
  });
  const { control, reader } = await openLiveStream(server);
  const select = ['fate_type_4_Post_title:title:Post'];
  try {
    await control([
      { id: 'sub', kind: 'subscribeConnection', procedure: 'feed', select, type: 'FeedItem' },
    ]);
    live.connection('feed').appendNode('Post', 'post', { eventId: 'update' });
    const message = new TextDecoder().decode((await reader.read()).value);
    expect(message).toContain('id: update');
    expect(message).toContain('"event":{"type":"invalidate"}');
    expect(findMany).not.toHaveBeenCalled();

    const transport = createHTTPTransport({
      fetch: (input, init) => server.handleRequest(new Request(input, init)),
      live: false,
      url: 'http://test.local/fate',
    });
    expect((await transport.fetchList!('feed', select))?.items).toEqual([]);
    visible = true;
    expect((await transport.fetchList!('feed', select))?.items).toMatchObject([
      {
        node: {
          __typename: 'Post',
          'fate_type_4_Post_title:title:Post': 'Selected title',
          id: 'post',
        },
      },
    ]);
  } finally {
    await reader.cancel();
  }
});

test('plans mixed-list aliases only for fields the member actually declares', async () => {
  const post = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
  const query = vi.fn(async () => [{ __typename: 'Post' as const, cursor: 'p', id: '1' }]);
  const feed = list({ Post: post }, { query, typeName: 'FeedItem' });
  const findMany = vi.fn(async () => [{ id: '1', title: 'First' }]);
  const read = (select: Array<string>) =>
    resolvePolymorphicList({
      ctx: { prisma: { post: { findMany } } },
      input: { select },
      list: feed,
      sources: createPrismaSourceAdapter({ views: { post } }),
    });
  const unknown = Array.from({ length: 80 }, (_, i) => 'unknown' + i + ':missing:Post');
  expect((await read(['label:title:Post', ...unknown])).items[0].node).toMatchObject({
    'label:title:Post': 'First',
  });
  expect(findMany).toHaveBeenCalledOnce();
  findMany.mockClear();
  query.mockClear();
  await expect(
    read(Array.from({ length: 65 }, (_, i) => 'name' + i + ':title:Post')),
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(query).not.toHaveBeenCalled();
  expect(findMany).not.toHaveBeenCalled();
});

test('mixed list structure is bounded before asking for membership', async () => {
  const article = dataView<{ id: string }>('Article')({ id: true });
  const query = vi.fn(async () => []);
  const feed = list({ Article: article }, { query, typeName: 'FeedItem' });
  const sources = createPrismaSourceAdapter({ views: { article } });
  const read = (select: Array<string>) =>
    resolvePolymorphicList({ ctx: {}, input: { select }, list: feed, sources });
  await expect(read(['a.'.repeat(64) + 'id'])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(read(Array.from({ length: 4097 }, (_, i) => 'a.b.c.' + i))).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
  expect(query).not.toHaveBeenCalled();
});

test.each([true, false])(
  'mixed aliases share only compatible opted-in source rows (batchByIds %s)',
  async (batchByIds) => {
    const check = vi.fn(() => true);
    const resolve = vi.fn(
      (row: { id: string }, _deps: unknown, _ctx: unknown, args?: AnyRecord) =>
        row.id + args?.suffix,
    );
    const post = dataView<{ id: string }>('Post')({
      id: true,
      label: memo({ authorize: { check }, resolve }),
    });
    const source = { id: 'id', view: post };
    const byIds = vi.fn(async () => [{ id: '1' }]);
    const feed = list(
      { Post: post },
      { query: async () => [{ __typename: 'Post', cursor: 'p', id: '1' }], typeName: 'FeedItem' },
    );
    const read = () =>
      resolvePolymorphicList({
        ctx: {},
        input: {
          select: ['a:label', 'b:label', 'c:label'],
          selectionArgs: {
            'a:label': { suffix: 'x' },
            'b:label': { suffix: 'x' },
            'c:label': { suffix: 'y' },
          },
        },
        list: feed,
        sources: {
          getSource: () => source,
          registry: createSourceRegistry([[source, { batchByIds, byIds }]]),
        },
      });
    for (const calls of [1, 2]) {
      expect((await read()).items[0].node).toMatchObject({
        'a:label': '1x',
        'b:label': '1x',
        'c:label': '1y',
      });
      expect(byIds).toHaveBeenCalledTimes(calls * (batchByIds ? 2 : 3));
      expect(check).toHaveBeenCalledTimes(calls * 3);
      expect(resolve).toHaveBeenCalledTimes(calls * 3);
    }
  },
);

test('mixed-list members share one alias group limit before querying membership', async () => {
  const article = dataView<{ id: string; name: string }>('Article')({ id: true, name: true });
  const author = dataView<{ id: string; name: string }>('Author')({ id: true, name: true });
  const query = vi.fn(async () => []);
  const feed = list({ Article: article, Author: author }, { query, typeName: 'FeedItem' });
  const sources = createPrismaSourceAdapter({ views: { article, author } });
  const select = Array.from({ length: 32 }, (_, i) => 'display' + i + ':name');
  const read = (paths: Array<string>) =>
    resolvePolymorphicList({ ctx: {}, input: { select: paths }, list: feed, sources });
  await read(select);
  expect(query).toHaveBeenCalledOnce();
  await expect(read([...select, 'extra:name:Author'])).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
  expect(query).toHaveBeenCalledOnce();
});
