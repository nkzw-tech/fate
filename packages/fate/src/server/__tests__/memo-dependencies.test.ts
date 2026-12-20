import { DatabaseSync } from 'node:sqlite';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterAll, expect, test, vi } from 'vite-plus/test';
import { isRecord } from '../../record.ts';
import type { AnyRecord } from '../../types.ts';
import { dataView, field, list, memo, resolver } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import { openLiveStream } from './fixtures/live.ts';

type AppContext = { viewerId: string };
type User = { email: string; id: string; name: string };
type Post = { author: User; id: string; title: string };

const userView = dataView<User>('User')({
  contact: memo({
    resolve: (_: User, { email, name }: { email?: unknown; name?: unknown }) =>
      `${name} <${email ?? 'hidden'}>`,
    select: { email: true, name: true },
  }),
  // Only the user can see their own email. The memo reads its stored column.
  email: memo({
    authorize: ({ id }: User, context?: AppContext) => context?.viewerId === id,
    resolve: (_: User, { email }: { email?: unknown }) => email ?? null,
    select: { email: true },
  }),
  id: true,
  name: true,
});
const postView = dataView<Post>('Post')({
  author: userView,
  byline: memo({
    resolve: (_: Post, { name }: { name?: unknown }) => `By ${name}`,
    select: { name: field('author.name') },
  }),
  heading: memo({
    resolve: (_: Post, { label, title }: { label?: unknown; title?: unknown }) =>
      `${label}: ${title}`,
    select: { label: true, title: true },
  }),
  id: true,
  // There is no column for this resolver.
  label: resolver({ resolve: () => 'News' }),
  title: true,
});

const ada = { email: 'ada@example.com', id: 'ada', name: 'Ada' };
const post = { author: ada, id: 'post-1', title: 'Hello' };

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE User (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL);
  CREATE TABLE Post (id TEXT PRIMARY KEY, title TEXT NOT NULL, authorId TEXT NOT NULL);
  INSERT INTO User VALUES ('ada', 'Ada', 'ada@example.com');
  INSERT INTO Post VALUES ('post-1', 'Hello', 'ada');
`);
afterAll(() => sqlite.close());

const drizzleSources = createDrizzleSourceAdapter<AppContext>({
  db: drizzle(async (query, params) => {
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    return { rows: statement.all(...(params as Array<string>)) };
  }),
  views: [
    {
      table: sqliteTable('User', {
        email: text('email').notNull(),
        id: text('id').primaryKey(),
        name: text('name').notNull(),
      }),
      view: userView,
    },
    {
      relations: { author: { foreignKey: 'id', localKey: 'authorId' } },
      table: sqliteTable('Post', {
        authorId: text('authorId').notNull(),
        id: text('id').primaryKey(),
        title: text('title').notNull(),
      }),
      view: postView,
    },
  ],
});

// Like Prisma, return only the selected fields and reject unknown ones.
const pick = (row: AnyRecord, select: AnyRecord): AnyRecord => {
  const values = new Map<string, unknown>(Object.entries(row));
  return Object.fromEntries(
    Object.entries(select).map(([name, selection]) => {
      const value = values.get(name);
      if (value === undefined) {
        throw new Error(`Unknown field \`${name}\` for select statement.`);
      }
      return [
        name,
        isRecord(value) && isRecord(selection) && isRecord(selection.select)
          ? pick(value, selection.select)
          : value,
      ];
    }),
  );
};
const prismaDelegate = (row: AnyRecord) => ({
  findMany: async ({ select }: { select: AnyRecord }) => [pick(row, select)],
});
const prismaSources = createPrismaSourceAdapter<AppContext>({
  prisma: () => ({ post: prismaDelegate(post), user: prismaDelegate(ada) }),
  views: { postView, userView },
});

const users = { id: 'id', view: userView };
const posts = { id: 'id', view: postView };
const customSources = {
  getSource: (target: { typeName?: string }) =>
    (target.typeName === 'Post' ? posts : users) as never,
  registry: createSourceRegistry<AppContext>([
    [users, { byIds: async () => [ada] }],
    [posts, { byIds: async () => [post] }],
  ]),
};

const sources = { custom: customSources, Drizzle: drizzleSources, Prisma: prismaSources };
type SourceName = keyof typeof sources;
const sourceNames = ['Drizzle', 'Prisma', 'custom'] as const;

const setup = (source: SourceName, viewerId: string) => {
  const live = createLiveEventBus();
  const onError = vi.fn<(error: unknown) => void>();
  const server = createFateServer({
    context: () => ({ viewerId }),
    live,
    onError,
    roots: { posts: list(postView), users: list(userView) },
    sources: sources[source],
  });
  return { live, onError, server };
};

const read = async (
  source: SourceName,
  [type, id]: [type: 'Post' | 'User', id: string],
  select: Array<string>,
  viewerId = 'bob',
) => {
  const { onError, server } = setup(source, viewerId);
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: [{ id: '1', ids: [id], kind: 'byId', select, type }],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const { results } = (await response.json()) as { results: [{ data?: Array<unknown> }] };
  // Surface the source's own error instead of the generic one sent to the client.
  expect(onError.mock.calls.map(([error]) => String(error))).toEqual([]);
  return results[0].data?.[0];
};

test.each(sourceNames)(
  'a memo gets the authorized value of a selected field (%s)',
  async (source) => {
    expect(await read(source, ['User', 'ada'], ['contact', 'email'])).toEqual({
      contact: 'Ada <hidden>',
      email: null,
      id: 'ada',
    });
  },
);

test.each(sourceNames)('a memo reads its own stored column (%s)', async (source) => {
  expect(await read(source, ['User', 'ada'], ['email'], 'ada')).toEqual({
    email: 'ada@example.com',
    id: 'ada',
  });
});

test.fails.each(sourceNames)(
  'a memo gets the authorized value of a field that is not selected (%s)',
  async (source) => {
    expect(await read(source, ['User', 'ada'], ['contact'])).toEqual({
      contact: 'Ada <hidden>',
      id: 'ada',
    });
  },
);

test.fails('a memo on a nested record gets the authorized value', async () => {
  expect(await read('Drizzle', ['Post', 'post-1'], ['author.contact'])).toEqual({
    author: { contact: 'Ada <hidden>', id: 'ada' },
    id: 'post-1',
  });
});

test.fails('a memo in a live update gets the authorized value', async () => {
  const { live, server } = setup('Drizzle', 'bob');
  const { control, reader } = await openLiveStream(server);
  try {
    const response = await control([
      { entityId: 'ada', id: 'live', kind: 'subscribe', select: ['contact'], type: 'User' },
    ]);
    expect(response.status).toBe(200);
    live.update('User', 'ada');
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('Ada <hidden>');
  } finally {
    await reader.cancel();
  }
});

test.each(sourceNames)('a memo reads a selected field without a column (%s)', async (source) => {
  expect(await read(source, ['Post', 'post-1'], ['heading', 'label'])).toEqual({
    heading: 'News: Hello',
    id: 'post-1',
    label: 'News',
  });
});

test.fails.each(sourceNames)(
  'a memo reads a field without a column that is not selected (%s)',
  async (source) => {
    expect(await read(source, ['Post', 'post-1'], ['heading'])).toEqual({
      heading: 'News: Hello',
      id: 'post-1',
    });
  },
);

test('a memo reads through an embedded relation (Prisma)', async () => {
  expect(await read('Prisma', ['Post', 'post-1'], ['byline'])).toEqual({
    byline: 'By Ada',
    id: 'post-1',
  });
});

test.fails('a memo reads through an embedded relation (Drizzle)', async () => {
  expect(await read('Drizzle', ['Post', 'post-1'], ['byline'])).toEqual({
    byline: 'By Ada',
    id: 'post-1',
  });
});
