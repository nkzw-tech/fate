import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../../client.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { liveConnectionTopic, liveGlobalConnectionTopic } from '../../liveTopics.ts';
import { clientRoot } from '../../root.ts';
import { ConnectionTag, type ConnectionMetadata } from '../../types.ts';
import { view } from '../../view.ts';
import { dataView, list, type DataView } from '../dataView.ts';
import { createFateServer, type FateServer } from '../http.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';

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
const createViewerServer = (userView: DataView<UserRow>, roots: Record<string, any> = {}) => {
  const sources = createPrismaSourceAdapter<ViewerContext>({ views: { threadView, userView } });
  return createFateServer({
    context: ({ request }): ViewerContext => ({
      prisma,
      userId: request.headers.get('authorization')!,
    }),
    queries: {
      viewer: {
        resolve: ({ ctx, select }: { ctx: ViewerContext; select: Array<string> }) =>
          sources.resolveById({ ctx, id: ctx.userId, input: { select }, view: userView }),
        type: 'User',
      },
    },
    roots: { ...roots, viewer: userView },
    sources,
  });
};

// A client signed in as `userId` that records the live topics it subscribes to.
const signIn = (server: FateServer<any, any>, userId: string, roots: Record<string, any>) => {
  const topics: Array<string> = [];
  const client = createClient({
    roots,
    transport: createHTTPTransport({
      fetch: (input, init) => {
        const request = new Request(input, init);
        request.headers.set('authorization', userId);
        return server.handleRequest(request);
      },
      live: () => ({
        async subscribe({ topic }) {
          topics.push(topic);
          return () => {};
        },
      }),
      mixedLists: ['threads'],
      url: 'http://test.local/fate',
    }),
    types: [
      { fields: { threads: { listOf: 'Thread' } }, type: 'User' },
      { type: 'Thread' },
      { possibleTypes: ['Thread'], type: 'ThreadItem' },
    ],
  });
  return { client, topics };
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
const loadViewerThreads = async (server: FateServer<any, any>, userId: string) => {
  const { client, topics } = signIn(server, userId, viewerRoots);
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

test.fails('a root list scoped by request context gets a live topic per signed-in user', async () => {
  const userView = dataView<UserRow>('User')({ id: true, name: true });
  const server = createViewerServer(userView, {
    threads: list(
      { Thread: threadView },
      {
        query: ({ ctx, ...page }) => queryThreads((ctx as ViewerContext).userId, page),
        typeName: 'ThreadItem',
        // @ts-expect-error Proposed: scope a list's live topics by any request context.
        liveScope: (ctx: ViewerContext) => ctx.userId,
      },
    ),
  });
  const roots = { threads: clientRoot<Thread, 'ThreadItem'>('ThreadItem') };
  const topicsFor = async (userId: string) => {
    const { client, topics } = signIn(server, userId, roots);
    const request = { threads: { list: ThreadView } };
    const result = await client.request(request);
    client.subscribeLiveListView(ThreadView, connectionOf(result.threads));
    await vi.waitFor(() => expect(topics).not.toEqual([]));
    return topics;
  };
  const ada = await topicsFor('ada');
  const bea = await topicsFor('bea');

  // Each signed-in user should get their own topic without passing their id as an argument.
  // The global topic stays shared, as it is for nested lists.
  const global = liveGlobalConnectionTopic('threads');
  expect(ada.filter((topic) => topic !== global && bea.includes(topic))).toEqual([]);
});

test.fails('a custom-query list nested under a record pages by its cursor ordering', async () => {
  const server = createViewerServer(
    dataView<UserRow>('User')({
      id: true,
      name: true,
      // @ts-expect-error Proposed: a record's list field takes a page query, like a root list.
      threads: list(
        { Thread: threadView },
        {
          // @ts-expect-error Proposed: the page query receives the record that owns the list.
          query: ({ item, ...page }) => queryThreads((item as UserRow).id, page),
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
