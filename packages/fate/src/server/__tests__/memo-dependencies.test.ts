import { DatabaseSync } from 'node:sqlite';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterAll, expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { alias } from '../../alias.ts';
import { isRecord } from '../../record.ts';
import type { AnyRecord } from '../../types.ts';
import { createFateServerTypes } from '../context.ts';
import {
  createViewPlan,
  createResolver,
  dataView,
  field,
  list,
  memo,
  reference,
  resolver,
  type DataView,
  type DataViewResult,
} from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import { openLiveStream } from './fixtures/live.ts';

type AppContext = { viewerId: string };
type User = { email: string; id: string; name: string };
type Post = { author: User; authorId: string; id: string; title: string };

const userView = dataView<User>('User')({
  contact: memo({
    resolve: (_: User, { email, name }: { email?: unknown; name?: unknown }) =>
      `${name} <${email ?? 'hidden'}>`,
    select: { email: true, name: true },
  }),
  // Only the user can see their own email. The memo reads its stored column.
  email: memo({
    authorize: { check: ({ id }, context?: AppContext) => context?.viewerId === id },
    resolve: (_: User, { email }) => email,
    select: { email: true },
  }),
  id: true,
  name: true,
});
const postView = dataView<Post>('Post')({
  author: userView,
  authorEmail: memo({
    resolve: (_, { email }: { email: string | null | undefined }) => email,
    select: { email: field('author.email') },
  }),
  byline: memo({
    resolve: (_: Post, { name }: { name?: unknown }) => `By ${name}`,
    select: { name: field('author.name') },
  }),
  editable: resolver({
    authorize: {
      check: ({ authorId }, context?: AppContext) => context?.viewerId === authorId,
      select: { authorId: true },
    },
    resolve: () => true,
  }),
  heading: memo({
    resolve: (_: Post, { label, title }: { label?: unknown; title?: unknown }) =>
      `${label}: ${title}`,
    select: { label: true, title: true },
  }),
  id: true,
  // There is no column for this resolver.
  label: resolver({ resolve: () => 'News' }),
  subtitle: resolver({
    resolve: ({ title }: Post) => title.toUpperCase(),
    select: () => ({ title: true }),
  }),
  summary: memo({ resolve: (_, { subtitle }) => subtitle, select: { subtitle: true } }),
  title: true,
});

const ada = { email: 'ada@example.com', id: 'ada', name: 'Ada' };
const post = { author: ada, authorId: ada.id, id: 'post-1', title: 'Hello' };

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
const posts = {
  id: 'id',
  relations: {
    author: { foreignKey: 'id', kind: 'one' as const, localKey: 'authorId', source: users },
  },
  view: postView,
};
const customSources = {
  getSource: (target: { typeName?: string }) =>
    (target.typeName === 'Post' ? posts : users) as never,
  registry: createSourceRegistry<AppContext>([
    [users, { byIds: async () => [ada] }],
    [
      posts,
      {
        byIds: async ({ plan }) => [
          Object.fromEntries(
            Object.entries(post).filter(
              ([key]) => plan.root.selectedFields.has(key) || plan.root.relations.has(key),
            ),
          ),
        ],
      },
    ],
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
  'sources fetch private policy columns for a resolver (%s)',
  async (source) => {
    for (const viewer of ['ada', 'bob']) {
      expect(await read(source, ['Post', post.id], ['editable'], viewer)).toEqual({
        editable: viewer === 'ada' ? true : null,
        id: post.id,
      });
    }
  },
);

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

test.each(sourceNames)(
  'a memo gets the authorized value of a field that is not selected (%s)',
  async (source) => {
    expect(await read(source, ['User', 'ada'], ['contact'])).toEqual({
      contact: 'Ada <hidden>',
      id: 'ada',
    });
  },
);

test('a memo on a nested record gets the authorized value', async () => {
  expect(await read('Drizzle', ['Post', 'post-1'], ['author.contact'])).toEqual({
    author: { contact: 'Ada <hidden>', id: 'ada' },
    id: 'post-1',
  });
});

test('a memo in a live update gets the authorized value', async () => {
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

test.each(sourceNames)(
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

test('a memo reads through an embedded relation (Drizzle)', async () => {
  expect(await read('Drizzle', ['Post', 'post-1'], ['byline'])).toEqual({
    byline: 'By Ada',
    id: 'post-1',
  });
});

test.each(
  [['summary'], ['summary', 'contact', 'email'], ['email', 'summary']].map((select) => ({
    select,
  })),
)(
  'computed results replace storage throughout the dependency chain for $select',
  async ({ select }) => {
    const resolve = vi.fn(() => undefined);
    const view = dataView<User>('User')({
      contact: memo({
        resolve: (_, { alias }: { alias: undefined }) => alias,
        select: { alias: field('email') },
      }),
      email: resolver({ resolve, select: { email: true } }),
      id: true,
      summary: memo({
        resolve: (_, { contact, email }: { contact: undefined; email: undefined }) => [
          email,
          contact,
        ],
        select: { contact: true, email: true },
      }),
    });
    const result = await createViewPlan({ select, view }).resolve(ada);
    expect(result.summary).toStrictEqual([undefined, undefined]);
    expect(Object.keys(result).sort()).toEqual(['id', ...select].sort());
    expect(resolve).toHaveBeenCalledTimes(1);
  },
);

test('a hidden computed field uses scoped arguments for its selection and result', async () => {
  const select = vi.fn(() => ({ name: true }));
  const view = dataView<User>('User')({
    id: true,
    label: memo({ resolve: (_, { name }) => name, select: { name: field('profile.name') } }),
    profile: resolver({
      resolve: ({ name }: User, _, args) => ({ name: args?.show && name }),
      select,
    }),
  });
  const plan = createResolver({
    ctx: 'viewer',
    select: ['label'],
    selectionArgs: { profile: { show: true } },
    view,
  });
  expect(plan.select).toEqual({ id: true, name: true });
  expect(await plan.resolve(ada)).toEqual({ id: 'ada', label: 'Ada' });
  expect(select).toHaveBeenCalledExactlyOnceWith({ args: { show: true }, context: 'viewer' });
});

test('implicit ID selection also runs the field definition', async () => {
  const view = dataView<User>('User')({ id: resolver({ resolve: () => 'public' }), name: true });
  expect(await createViewPlan({ select: ['name'], view }).resolve(ada)).toEqual({
    id: 'public',
    name: 'Ada',
  });
});

test('parent memos read the same resolved page as the response, without the extra cursor row', async () => {
  const resolve = vi.fn((user: User) => user.name.toUpperCase());
  const member = dataView<User>('User')({
    id: true,
    name: resolver({ resolve, select: { name: true } }),
  });
  const view = dataView<{ id: string; users: Array<User> }>('Team')({
    id: true,
    names: memo({ resolve: (_, { names }) => names, select: { names: field('users.name') } }),
    users: list(member),
  });
  const row = { id: 'team', users: [ada, { ...ada, id: 'bob', name: 'Bob' }] };
  const read = (select: Array<string>) =>
    createViewPlan({ select, selectionArgs: { users: { first: 1 } }, view }).resolve(row);
  expect(await read(['names'])).toEqual({ id: 'team', names: ['ADA'] });
  expect(await read(['users.id', 'names'])).toMatchObject({
    names: ['ADA'],
    users: { items: [{ node: { id: 'ada' } }], pagination: { hasNext: true } },
  });
  expect(resolve).toHaveBeenCalledTimes(2);
});

test('a failed hidden list field blocks its consuming memo', async () => {
  const resolve = vi.fn();
  const member = dataView<User>('User')({
    id: true,
    name: resolver({
      resolve: () => {
        throw new Error('failed');
      },
    }),
  });
  const view = dataView<{ id: string; users: Array<User> }>('Team')({
    id: true,
    names: memo({ resolve, select: { users: { name: true } } }),
    users: list(member),
  });
  const failure = Symbol('failure');
  const plan = createViewPlan({ fieldFailure: () => failure, select: ['names'], view });
  expect(await plan.resolve({ id: 'team', users: [ada] })).toEqual({ id: 'team', names: failure });
  expect(resolve).not.toHaveBeenCalled();
});

test('reject cycles through hidden siblings and references before reading any rows', () => {
  const view: DataView<User> = dataView<User>('User')({
    id: true,
    label: memo({ resolve: vi.fn(), select: { name: field('parent.name') } }),
    name: memo({ resolve: vi.fn(), select: { label: true } }),
    get parent() {
      return reference(view);
    },
  });
  expect(() => createViewPlan({ select: ['label'], view })).toThrow(/Circular memo dependency/);
});

test.each(sourceNames)(
  'a parent reads a hidden authorized leaf without exposing it (%s)',
  async (source) => {
    expect(await read(source, ['Post', 'post-1'], ['authorEmail', 'author.name'])).toStrictEqual({
      author: { id: 'ada', name: 'Ada' },
      authorEmail: null,
      id: 'post-1',
    });
    expect(await read(source, ['Post', 'post-1'], ['authorEmail'], 'ada')).toStrictEqual({
      authorEmail: ada.email,
      id: 'post-1',
    });
  },
);

test.each(sourceNames)(
  'a hidden resolver can select its own inputs dynamically (%s)',
  async (source) => {
    expect(await read(source, ['Post', 'post-1'], ['summary'])).toStrictEqual({
      id: 'post-1',
      summary: 'HELLO',
    });
  },
);

test('later callbacks keep seeing the resolved sibling on their source record', async () => {
  const view = dataView<User>('User')({
    contact: memo({
      authorize: ({ email }: User) => email === null,
      resolve: ({ email }: User, { name }: Pick<User, 'name'>) => email ?? name,
      select: { email: true, name: true },
    }),
    email: resolver({ authorize: () => false, resolve: ({ email }: User) => email }),
    id: true,
    name: true,
  });
  expect(await createViewPlan({ select: ['contact'], view }).resolve(ada)).toStrictEqual({
    contact: 'Ada',
    id: 'ada',
  });
});

test.each(['users.id', 'users.name'])(
  'nested array cursors use the resolved id for %s',
  async (field) => {
    const member = dataView<User>('User')({
      id: resolver({ resolve: () => 'public' }),
      name: true,
    });
    const view = dataView<{ id: string; users: Array<User> }>('Team')({
      id: true,
      users: list(member),
    });
    const plan = createViewPlan({
      select: [field],
      selectionArgs: { users: { first: 1 } },
      view,
    });
    expect(await plan.resolve({ id: 'team', users: [ada] })).toMatchObject({
      users: {
        items: [
          { cursor: 'public', node: field === 'users.id' ? { id: 'public' } : { name: 'Ada' } },
        ],
        pagination: { nextCursor: 'public' },
      },
    });
  },
);

test('reference planning detects a cycle through a list cursor dependency', () => {
  const member = dataView<User>('Member')({
    id: memo({ resolve: vi.fn(), select: { label: field('team.label') } }),
    name: true,
    get team() {
      return reference(team);
    },
  });
  const team: DataView<AnyRecord> = dataView<AnyRecord>('Team')({
    id: true,
    label: memo({ resolve: vi.fn(), select: { names: field('members.name') } }),
    members: list(member),
  });
  const view = dataView<AnyRecord>('Company')({
    id: true,
    label: memo({ resolve: vi.fn(), select: { label: field('team.label') } }),
    team: reference(team),
  });
  expect(() => createViewPlan({ select: ['label'], view })).toThrow(/Circular memo dependency/);
});

test('memo inputs must accept the resolved values of sibling fields', async () => {
  interface LabelDeps {
    email: string | null;
  }
  const bound = createFateServerTypes<AppContext>();
  const email = memo({
    authorize: { check: () => false },
    resolve: (_: User, { email }) => email.toLowerCase(),
    select: { email: true },
  });
  const view = dataView<User>('User')({
    email,
    id: true,
    label: bound.memo({
      resolve: (_: User, { email }: LabelDeps) => email?.toUpperCase() ?? 'Hidden',
      select: { email: true },
    }),
    legacy: resolver({ authorize: () => false, resolve: () => 'masked' }),
    name: resolver({ resolve: () => 1 }),
    // @ts-expect-error The email memo can return null even though the column is required.
    unsafe: memo({ resolve: (_: User, { email }) => email.toUpperCase(), select: { email: true } }),
    // @ts-expect-error An aliased resolver can change the stored type.
    unsafeAlias: bound.memo({
      resolve: (_: User, { label }) => label.toUpperCase(),
      select: { label: alias('name', true) },
    }),
    // @ts-expect-error The deprecated authorization callback can also produce null.
    unsafeLegacy: memo({
      resolve: (_, { legacy }: { legacy: string }) => legacy.toUpperCase(),
      select: { legacy: true },
    }),
  });
  expectTypeOf<DataViewResult<typeof view>['label']>().toEqualTypeOf<string>();
  dataView<{ id: string; members: ReadonlyArray<User> }>('Team')({
    id: true,
    members: list(view),
    summary: bound.memo({
      resolve: (_, { members }: { members: Array<{ email: string | null }> }) =>
        members.map(({ email }) => email),
      select: { members: { email: true } },
    }),
  });
  dataView<Post>('Post')({
    author: view,
    // @ts-expect-error A nested dependency reads the computed field too.
    byline: memo({
      resolve: (_: Post, { author }) => author.email.toUpperCase(),
      select: { author: { email: true } },
    }),
  });
  const plan = createViewPlan({ ctx: { viewerId: 'bob' }, select: ['label'], view });
  expect(await plan.resolve(ada)).toEqual({ id: 'ada', label: 'Hidden' });
});

test('whole relations are rejected at declaration and while planning untyped memos', () => {
  const post = dataView<Post>('Post')({
    author: userView,
    // @ts-expect-error An embedded record requires a field selection.
    byline: memo({ resolve: (_: Post, { author }) => author.name, select: { author: true } }),
    id: true,
  });
  const view = dataView<{ post: Post; posts: Array<Post> }>('Feed')({
    // @ts-expect-error A field path cannot end on an embedded relation.
    author: memo({ resolve: vi.fn(), select: { owner: field('post.author') } }),
    // @ts-expect-error Empty options do not select a field on a relation.
    empty: memo({ resolve: vi.fn(), select: { post: {} } }),
    link: reference(post),
    // @ts-expect-error Traversing a reference still requires a leaf field.
    linked: memo({ resolve: vi.fn(), select: { author: field('link.author') } }),
    // @ts-expect-error Lists also require a field selection.
    names: memo({ resolve: vi.fn(), select: { posts: true } }),
    // @ts-expect-error Nested selections cannot end on a whole relation either.
    nested: memo({ resolve: vi.fn(), select: { link: { author: true } } }),
    post,
    posts: list(post),
  });
  expect(() => createViewPlan({ select: ['byline'], view: post })).toThrow(/Post.byline.*author/);
  expect(() => createViewPlan({ select: ['names'], view })).toThrow(/Feed.names.*posts/);
});

test('memos can read stored columns omitted from the related view', async () => {
  const view = dataView<Post>('Post')({
    author: dataView<User>('User')({ id: true }),
    contact: memo({
      resolve: (_: Post, { author }) => author.address.toLowerCase(),
      select: { author: { address: alias('email', true) } },
    }),
    id: true,
  });
  expectTypeOf<DataViewResult<typeof view>['author']>().toEqualTypeOf<{ id: string }>();
  const plan = createViewPlan({ select: ['author.id', 'contact'], view });
  expect(await plan.resolve(post)).toEqual({
    author: { id: ada.id },
    contact: ada.email,
    id: post.id,
  });
});

test('nested memo inputs project only the selected resolved fields and preserve null', async () => {
  const author = dataView<User>('Author')({
    email: memo({
      authorize: { check: () => false },
      resolve: (_: User, { email }) => email.toUpperCase(),
      select: { email: true },
    }),
    id: true,
    name: true,
  });
  type Article = { author: DataViewResult<typeof author> | null; id: string };
  const view = dataView<Article>('Article')({
    author,
    byline: memo({
      resolve: (_: Article, { author }) => {
        expectTypeOf(author).toEqualTypeOf<{
          readonly display: string;
          readonly email: string | null;
        } | null>();
        return author;
      },
      select: { author: { display: alias('name', true), email: true } },
    }),
    id: true,
  });
  const plan = createViewPlan({ select: ['author.id', 'byline'], view });
  expect(await plan.resolve({ author: ada, id: '1' })).toEqual({
    author: { id: 'ada' },
    byline: { display: 'Ada', email: null },
    id: '1',
  });
  expect(await plan.resolve({ author: null, id: '2' })).toEqual({
    author: null,
    byline: null,
    id: '2',
  });
});

test('nested list inputs keep rows together and use the resolved page', async () => {
  type Team = { id: string; users: Array<User> };
  const view = dataView<Team>('Team')({
    id: true,
    summary: memo({
      resolve: (_: Team, { members }) => {
        expectTypeOf(members).toEqualTypeOf<
          Array<{ readonly id: string; readonly name: string }>
        >();
        return members;
      },
      select: { members: alias('users', { id: true, name: true }) },
    }),
    users: list(dataView<User>('User')({ id: true })),
  });
  const plan = createViewPlan({ maxPageSize: 1, select: ['summary'], view });
  expect(await plan.resolve({ id: 'team', users: [ada, { ...ada, id: 'bob' }] })).toEqual({
    id: 'team',
    summary: [{ id: 'ada', name: 'Ada' }],
  });
});

test('nested memo aliases cannot accidentally select fields on the root', () => {
  expect(() =>
    memo({
      resolve: vi.fn(),
      // @ts-expect-error Legacy field paths are only valid at the top level.
      select: { author: { display: field('name') } },
    }),
  ).toThrow(/alias/);
});
