import { initTRPC } from '@trpc/server';
import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../../client.ts';
import { createSchema } from '../../codegen/schema.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { liveConnectionTopic } from '../../liveTopics.ts';
import { clientRoot } from '../../root.ts';
import { ConnectionTag, type ConnectionMetadata } from '../../types.ts';
import { view } from '../../view.ts';
import { dataView, resolver, list, type DataView } from '../dataView.ts';
import { resolveSourcePage, resolveSourceByIds, createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { createPrismaFate, createPrismaSourceAdapter } from '../prisma.ts';

type ThreadRow = { id: string; ownerId: string; title: string };
type UserRow = { id: string; name: string };
type Thread = { __typename: 'Thread'; id: string; title: string };
type User = { __typename: 'User'; id: string; threads: Array<Thread> };
type ViewerContext = { prisma: typeof prisma; userId: string };

const users: Array<UserRow> = [
  { id: 'ada', name: 'Ada' },
  { id: 'bea', name: 'Bea' },
];
const threads: Array<ThreadRow> = [
  { id: 'ada-1', ownerId: 'ada', title: 'Ada one' },
  { id: 'ada-2', ownerId: 'ada', title: 'Ada two' },
  { id: 'ada-3', ownerId: 'ada', title: 'Ada three' },
  { id: 'bea-1', ownerId: 'bea', title: 'Bea one' },
];

// One user's threads, newest first, as an app-defined cursor query.
const queryThreads = (
  ownerId: string,
  { cursor, direction, take }: { cursor?: string; direction: string; take: number },
) => {
  expect(direction).toBe('forward');
  const own = threads.filter((thread) => thread.ownerId === ownerId).toReversed();
  const start = cursor ? own.findIndex(({ id }) => id === cursor) + 1 : 0;
  return Promise.resolve(
    own.slice(start, start + take).map(({ id }) => ({
      __typename: 'Thread' as const,
      cursor: id,
      id,
    })),
  );
};

// A minimal Prisma stand-in that returns rows by id, with each user's threads.
const byIds = <Row extends { id: string }>(
  rows: Array<Row>,
  where?: { id?: { in?: Array<string> } },
) => rows.filter(({ id }) => where?.id?.in?.includes(id) ?? true);
const prisma = {
  thread: {
    findMany: async ({ where }: { where?: { id?: { in?: Array<string> } } }) =>
      byIds(threads, where),
  },
  user: {
    findMany: async ({ where }: { where?: { id?: { in?: Array<string> } } }) =>
      byIds(users, where).map((user) => ({
        ...user,
        threads: threads.filter(({ ownerId }) => ownerId === user.id),
      })),
  },
};

const threadView = dataView<ThreadRow>('Thread')({ id: true, title: true });
const ThreadView = view<Thread>()({ id: true, title: true });

// A native fate server that signs requests in by their `authorization` header.
const createViewerServer = (
  userView: DataView<UserRow>,
  live?: ReturnType<typeof createLiveEventBus>,
) => {
  const sources = createPrismaSourceAdapter<ViewerContext>({ views: { threadView, userView } });
  const server = createFateServer({
    context: ({ request }): ViewerContext => ({
      prisma,
      userId: request.headers.get('authorization')!,
    }),
    live,
    queries: {
      viewer: {
        resolve: ({ ctx, input }) =>
          sources.resolveById({ ctx, id: ctx.userId, input, view: userView }),
        type: 'User',
      },
    },
    roots: { viewer: userView },
    sources,
  });
  return { server, types: createSchema([], { viewer: userView }).types };
};

// A client signed in as `userId` that records the live topics it subscribes to.
const signIn = (
  setup: ReturnType<typeof createViewerServer>,
  userId: string,
  roots: typeof viewerRoots,
  native = false,
) => {
  const topics: Array<string> = [];
  const handlers = new Map<string, (event: any) => void>();
  const client = createClient({
    roots,
    transport: createHTTPTransport({
      fetch: (input, init) => {
        const request = new Request(input, init);
        request.headers.set('authorization', userId);
        return request.url.includes('/live')
          ? setup.server.handleLiveRequest(request)
          : setup.server.handleRequest(request);
      },
      live: native
        ? true
        : () => ({
            async subscribe({ onEvent, topic }) {
              if (onEvent) {
                handlers.set(topic, onEvent);
              }
              topics.push(topic);
              return () => {};
            },
          }),
      mixedLists: ['User.threads'],
      url: 'http://test.local/fate',
    }),
    types: setup.types,
  });
  return { client, handlers, topics };
};

const connectionOf = (value: unknown) =>
  (value as { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];

const ViewerView = view<User>()({
  id: true,
  threads: { args: { first: 2 }, items: { node: ThreadView }, pagination: { nextCursor: true } },
});
const viewerRoots = { viewer: clientRoot<User, 'User'>('User') };

// Loads `viewer { threads }`, subscribes to it live and returns the thread ids
// and topics, plus a way to load the next page.
const loadViewerThreads = async (setup: ReturnType<typeof createViewerServer>, userId: string) => {
  const { client, topics } = signIn(setup, userId, viewerRoots);
  const request = { viewer: { view: ViewerView } };
  await client.request(request);
  const read = async () =>
    (await client.readView(ViewerView, client.getRequestResult(request).viewer)).data.threads;
  const connection = await read();
  client.subscribeLiveListView(ThreadView, connectionOf(connection));
  await vi.waitFor(() => expect(topics).not.toEqual([]));
  return {
    ids: connection.items.map(({ node }) => node.id),
    loadNext: async () => {
      await client.loadConnection(ThreadView, connectionOf(connection), {
        after: connection.pagination.nextCursor,
        first: 2,
      });
      return (await read()).items.map(({ node }) => node.id);
    },
    topics,
  };
};

test('an argument-free list nested under the viewer already gets a live topic per user', async () => {
  const server = createViewerServer(
    dataView<UserRow>('User')({ id: true, name: true, threads: list(threadView) }),
  );
  const ada = await loadViewerThreads(server, 'ada');
  const bea = await loadViewerThreads(server, 'bea');

  // A nested list's topic includes its owner's id, so each viewer has their own.
  expect(ada.topics).toContain(liveConnectionTopic('User.threads', { id: 'ada' }));
  expect(bea.topics).toContain(liveConnectionTopic('User.threads', { id: 'bea' }));
});

test('a custom-query list nested under a record pages by its cursor ordering', async () => {
  const server = createViewerServer(
    dataView<UserRow>('User')({
      id: true,
      name: true,
      threads: list(
        { Thread: threadView },
        {
          async queryByOwner({ ownerIds, ...page }) {
            expect(ownerIds).toHaveLength(1);
            const [id] = ownerIds;
            return new Map([[id, await queryThreads(id, page)]]);
          },
          typeName: 'ThreadItem',
        },
      ),
    }),
  );

  // The nested list should load its first page in the query's order and page by its cursors…
  const ada = await loadViewerThreads(server, 'ada');
  expect(ada.ids).toEqual(['ada-3', 'ada-2']);
  expect(await ada.loadNext()).toEqual(['ada-3', 'ada-2', 'ada-1']);

  // …and, as a nested list, get a live topic keyed by its owner.
  const bea = await loadViewerThreads(server, 'bea');
  expect(bea.ids).toEqual(['bea-1']);
  expect(ada.topics).toContain(liveConnectionTopic('User.threads', { id: 'ada' }));
  expect(bea.topics).toContain(liveConnectionTopic('User.threads', { id: 'bea' }));
});

const entry = (id: string) => ({
  __typename: 'Thread' as const,
  cursor: 'c-' + id,
  id,
});

test.each(['forward', 'backward'])(
  'batch membership and selected rows across owners, %s',
  async (direction) => {
    const query = vi.fn();
    const queryView = dataView<UserRow>('User')({
      id: true,
      threads: list(
        { Thread: threadView },
        {
          async queryByOwner(page) {
            query(page);
            return new Map(
              page.ownerIds
                .filter((id) => id !== 'empty')
                .map((id) => {
                  const entries = [entry('shared'), entry(id), entry('extra')];
                  return [id, direction === 'forward' ? entries : entries.toReversed()];
                }),
            );
          },
          typeName: 'ThreadItem',
        },
      ),
    });
    const user = { id: 'id', view: queryView };
    const thread = { id: 'id', view: threadView };
    const byIds = vi.fn(async ({ ids }: { ids: Array<string> }) =>
      ids.toReversed().map((id) => ({ id, private: true, title: id })),
    );
    const registry = createSourceRegistry([
      [user, { byIds: async ({ ids }) => ids.map((id) => ({ id })) }],
      [
        { id: 'id', view: dataView<ThreadRow>('Unrelated')(threadView.fields) },
        { byIds: async () => [] },
      ],
      [thread, { byIds }],
    ]);
    const read = (select: Array<string>) =>
      resolveSourceByIds({
        ctx: { tenant: 'tenant' },
        ids: ['a', 'b', 'empty'],
        input: {
          select,
          selectionArgs: {
            threads:
              direction === 'forward'
                ? { after: 'cursor', first: 2 }
                : { before: 'cursor', last: 2 },
          },
        },
        registry,
        source: user,
      });
    await read(['id']);
    expect(query).not.toHaveBeenCalled();
    const result = await read(['threads.title']);
    expect(query).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ctx: { tenant: 'tenant' },
        cursor: 'cursor',
        direction,
        ownerIds: ['a', 'b', 'empty'],
        take: 3,
      }),
    );
    expect(byIds).toHaveBeenCalledOnce();
    expect(byIds.mock.calls[0][0].ids.toSorted()).toEqual(['a', 'b', 'shared']);
    for (const [index, id] of ['a', 'b', 'empty'].entries()) {
      const ids = id === 'empty' ? [] : ['shared', id];
      expect(result[index].threads).toMatchObject({
        items: (direction === 'forward' ? ids : ids.toReversed()).map((id) => ({
          cursor: 'c-' + id,
          node: { __typename: 'Thread', id, title: id },
        })),
        pagination: { [direction === 'forward' ? 'hasNext' : 'hasPrevious']: id !== 'empty' },
      });
    }
    expect(result[0]).not.toHaveProperty('threads.items.0.node.private');
    registry.set({ ...thread }, { byIds: async () => [] });
    await expect(read(['threads.title'])).rejects.toThrow(/Multiple sources/);
  },
);

test('only visible owners participate and member authorization failures abort the request', async () => {
  const member = dataView<ThreadRow>('Thread')({
    id: true,
    title: resolver({
      authorize: () => {
        throw new Error('denied');
      },
      resolve: () => 'private',
    }),
  });
  const query = vi.fn();
  const view = dataView<UserRow>('User')({
    id: true,
    threads: list(
      { Thread: member },
      {
        async queryByOwner({ ownerIds }) {
          query(ownerIds);
          return new Map([['ada', [entry('1')]]]);
        },
        typeName: 'ThreadItem',
      },
    ),
  });
  const source = { id: 'id', view };
  const registry = createSourceRegistry([
    [source, { connection: async () => users }],
    [{ id: 'id', view: member }, { byIds: async () => [{ id: '1' }] }],
  ]);
  await expect(
    resolveSourcePage({
      ctx: {},
      direction: 'forward',
      input: { fieldFailure: () => null, select: ['threads.title'] },
      registry,
      source,
      take: 2,
    }),
  ).rejects.toThrow('denied');
  expect(query).toHaveBeenCalledExactlyOnceWith(['ada']);
});

test.each(['native', 'connector'])(
  '%s live updates hydrate only a confirmed owner list member',
  async (mode) => {
    // The bus must predate the initial read or it requests a full catch-up.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    const bus = createLiveEventBus();
    clock.mockRestore();
    const listen = vi.spyOn(bus, 'listenConnection');
    const pages = vi.fn();
    let cursor: string | undefined = 'c-ada-1';
    const lookup = vi.fn(async () => cursor);
    const setup = createViewerServer(
      dataView<UserRow>('User')({
        id: true,
        threads: list(
          { Thread: threadView },
          {
            lookup,
            async queryByOwner({ ownerIds }) {
              pages();
              return new Map([[ownerIds[0], (cursor ? ['ada-1', 'ada-2'] : ['ada-2']).map(entry)]]);
            },
            typeName: 'ThreadItem',
          },
        ),
      }),
      bus,
    );
    const filtered = view<User>()({
      id: true,
      threads: { args: { category: 'open', first: 2 }, items: { node: ThreadView } },
    });
    const scope = { category: 'open', id: 'ada' };
    const { client, handlers } = signIn(setup, 'ada', viewerRoots, mode === 'native');
    const { viewer } = await client.request({ viewer: { view: filtered } });
    const read = async () => (await client.readView(filtered, viewer)).data.threads;
    const page = await read();
    const unsubscribe = client.subscribeLiveListView(ThreadView, connectionOf(page));
    const topic = liveConnectionTopic('User.threads', scope);
    const publish = () =>
      mode === 'native'
        ? bus
            .connection('User.threads', scope)
            .updateNode('Thread', 'ada-1', { changed: ['title'] })
        : handlers.get(topic)!({
            data: { changed: ['title'], id: 'ada-1', nodeType: 'Thread' },
            topic,
            type: 'updateNode',
          });
    const rows = vi.spyOn(prisma.thread, 'findMany');
    try {
      await vi.waitFor(() =>
        expect(mode === 'native' ? listen.mock.calls.length : handlers.has(topic)).toBeTruthy(),
      );
      threads[0].title = 'Renamed';
      publish();
      await vi.waitFor(async () =>
        expect((await client.readView(ThreadView, (await read()).items[0].node)).data.title).toBe(
          'Renamed',
        ),
      );
      expect(lookup).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.objectContaining({ category: 'open' }),
          changed: ['title'],
          ctx: expect.objectContaining({ userId: 'ada' }),
          id: 'ada-1',
          nodeType: 'Thread',
          ownerId: 'ada',
        }),
      );
      expect(rows.mock.calls.map(([input]) => input.where?.id?.in)).toEqual([['ada-1']]);
      expect(pages).toHaveBeenCalledTimes(1);
      cursor = 'moved';
      publish();
      await vi.waitFor(() => expect(pages).toHaveBeenCalledTimes(2));
      cursor = undefined;
      publish();
      await vi.waitFor(async () =>
        expect((await read()).items.map(({ node }) => node.id)).toEqual(['ada-2']),
      );
      expect(pages).toHaveBeenCalledTimes(3);
      // The member is visible again but no longer on the page. Only the
      // page query knows where to put it.
      cursor = 'c-ada-1';
      publish();
      await vi.waitFor(async () =>
        expect((await read()).items.map(({ node }) => node.id)).toEqual(['ada-1', 'ada-2']),
      );
      expect(pages).toHaveBeenCalledTimes(4);
    } finally {
      threads[0].title = 'Ada one';
      unsubscribe();
      rows.mockRestore();
      listen.mockRestore();
    }
  },
);

test.each(['appendNode', 'updateNode'])(
  '%s without a lookup refreshes the owner query instead of trusting the published ID',
  async (type) => {
    let visible = false;
    const setup = createViewerServer(
      dataView<UserRow>('User')({
        id: true,
        threads: list(
          { Thread: threadView },
          {
            async queryByOwner({
              ctx,
              ownerIds,
            }: {
              ctx: ViewerContext;
              ownerIds: ReadonlyArray<string>;
            }) {
              expect(ownerIds).toEqual([ctx.userId]);
              return new Map([[ctx.userId, visible ? [entry('ada-1')] : []]]);
            },
            typeName: 'ThreadItem',
          },
        ),
      }),
    );
    const { client, handlers } = signIn(setup, 'ada', viewerRoots);
    const { viewer } = await client.request({ viewer: { view: ViewerView } });
    const read = async () => (await client.readView(ViewerView, viewer)).data.threads;
    const page = await read();
    expect(page.items).toEqual([]);
    const unsubscribe = client.subscribeLiveListView(ThreadView, connectionOf(page));
    try {
      const topic = liveConnectionTopic('User.threads', { id: 'ada' });
      await vi.waitFor(() => expect(handlers.has(topic)).toBe(true));
      visible = true;
      handlers.get(topic)!({ data: { id: 'bea-1', nodeType: 'Thread' }, topic, type });
      await vi.waitFor(async () =>
        expect((await read()).items.map(({ node }) => node.id)).toEqual(['ada-1']),
      );
    } finally {
      unsubscribe();
    }
  },
);

test('tRPC procedures and custom source plans share list hydration below a relation', async () => {
  const owners = vi.fn();
  const user = dataView<UserRow>('User')({
    id: true,
    threads: list(
      { Thread: threadView },
      {
        async queryByOwner({ ownerIds }) {
          owners(ownerIds);
          return new Map(ownerIds.map((id) => [id, [entry(id + '-1')]]));
        },
        typeName: 'ThreadItem',
      },
    ),
  });
  const team = dataView<{ id: string; users: Array<UserRow> }>('Team')({
    id: true,
    users: list(user),
  });
  const t = initTRPC.create();
  const fate = createPrismaFate({ procedure: t.procedure, views: { team } });
  const ctx = { prisma };
  const input = { select: ['users.threads.title'], selectionArgs: { users: { first: 1 } } };
  const plan = fate.createPlan({ ...input, ctx, view: team });
  const result = await plan.resolve({ id: 'team', users });
  expect(result).toMatchObject({
    users: { items: [{ node: { threads: { items: [{ node: { title: 'Ada one' } }] } } }] },
  });
  const caller = t.router(fate.procedures(list(user))).createCaller(ctx);
  expect(await caller.list({ args: { first: 1 }, select: ['threads.title'] })).toMatchObject({
    items: [{ node: { threads: { items: [{ node: { title: 'Ada one' } }] } } }],
  });
  expect(owners.mock.calls).toEqual([[['ada']], [['ada']]]);
});

test('tRPC bounds owner and mixed list pages before querying membership', async () => {
  const membership = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(new Map());
  const user = dataView<UserRow>('User')({
    id: true,
    threads: list({ Thread: threadView }, { queryByOwner: membership, typeName: 'ThreadItem' }),
  });
  const feed = list({ Thread: threadView }, { query: membership, typeName: 'FeedItem' });
  const t = initTRPC.create();
  const fate = createPrismaFate({ maxPageSize: 1, procedure: t.procedure, views: { feed, user } });
  const caller = t
    .router({ feed: fate.procedures(feed).list, user: fate.procedures(user).byId })
    .createCaller({ prisma });
  await caller.feed({ args: { last: 500 }, select: ['title'] });
  await caller.user({
    ids: ['ada'],
    select: ['threads.title'],
    selectionArgs: { threads: { first: 500 } },
  });
  expect(membership).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ args: { last: 1 }, direction: 'backward', take: 2 }),
  );
  expect(membership).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ args: { first: 1 }, direction: 'forward', take: 2 }),
  );
});

test('sibling mixed lists share a budget for aliases within one read', async () => {
  const queryByOwner = vi.fn(async () => new Map());
  const feed = list({ Thread: threadView }, { queryByOwner, typeName: 'ThreadItem' });
  const owner = {
    id: 'id',
    view: dataView<{ id: string }>('Owner')({ id: true, latest: feed, pinned: feed }),
  };
  const registry = createSourceRegistry([[owner, { byIds: async () => [{ id: '1' }] }]]);
  const write = vi.fn();
  const server = createFateServer({
    mutations: {
      save: {
        resolve: ({ select }) => {
          write();
          return resolveSourceByIds({
            ctx: {},
            ids: ['1'],
            input: { select },
            registry,
            source: owner,
          });
        },
        type: 'Owner',
      },
    },
    roots: { owners: list(owner.view) },
    sources: { getSource: () => owner, registry },
  });
  const request = async (count: number, op: Record<string, unknown>) => {
    const select = ['latest', 'pinned'].flatMap((field) =>
      Array.from({ length: count }, (_, i) => field + '.t' + i + ':title'),
    );
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({ operations: [{ ...op, id: '1', select }], version: 4 }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    return response.json();
  };
  const byId = { ids: ['1'], kind: 'byId', type: 'Owner' };
  await expect(request(33, byId)).resolves.toMatchObject({
    results: [{ error: { code: 'BAD_REQUEST' } }],
  });
  await expect(request(32, byId)).resolves.toMatchObject({ results: [{ ok: true }] });
  await expect(request(33, { input: {}, kind: 'mutation', name: 'save' })).resolves.toMatchObject({
    results: [{ ok: true }],
  });
  expect(write).toHaveBeenCalledOnce();
});
