import { DatabaseSync } from 'node:sqlite';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterAll, expect, test, vi } from 'vite-plus/test';
import type { SelectionArgs } from '../../types.ts';
import type { ConnectionResult } from '../connection.ts';
import { dataView, field, list, memo, reference, type DataView } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createFateServer } from '../http.ts';
import type { MutationIdempotencyOptions } from '../idempotency-types.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';

type Post = { id: string };
type User = { id: string; posts: Array<Post> };

const postView = dataView<Post>('Post')({ id: true });
const userView = dataView<User>('User')({
  id: true,
  ids: memo({ resolve: (_, deps) => deps.posts, select: { posts: field('posts.id') } }),
  postIds: memo({ resolve: (_, deps) => deps.ids, select: { ids: field('ids') } }),
  posts: list(postView),
});

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE User (id TEXT PRIMARY KEY);
  CREATE TABLE Post (id TEXT PRIMARY KEY, authorId TEXT NOT NULL);
  INSERT INTO User VALUES ('user-1');
  INSERT INTO Post VALUES
    ('post-1', 'user-1'), ('post-2', 'user-1'), ('post-3', 'user-1'), ('post-4', 'user-1');
`);
afterAll(() => sqlite.close());

const sources = createDrizzleSourceAdapter({
  db: drizzle(async (query, params) => {
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    return { rows: statement.all(...(params as Array<string>)) };
  }),
  views: [
    {
      table: sqliteTable('Post', {
        authorId: text('authorId').notNull(),
        id: text('id').primaryKey(),
      }),
      view: postView,
    },
    {
      relations: { posts: { foreignKey: 'authorId', localKey: 'id' } },
      table: sqliteTable('User', { id: text('id').primaryKey() }),
      view: userView,
    },
  ],
});

type OperationResult<Data> = { data?: Data; error?: { code: string } };
type UserResult = { posts: ConnectionResult<Post> };

const setup = (
  complexity?: number | { breadth: number; complexity: number; depth: number },
  select = ['posts.id'],
  registered = true,
) => {
  const write = vi.fn();
  const server = createFateServer({
    complexity: typeof complexity === 'number' ? { complexity } : complexity,
    maxPageSize: 2,
    mutations: {
      // Written like the custom mutation in the server guide.
      'user.touch': {
        resolve: async ({ ctx, select, selectionArgs }) => {
          write();
          return sources.resolveById({
            ctx,
            id: 'user-1',
            input: { select, selectionArgs },
            view: userView,
          });
        },
        type: 'User',
      },
    },
    roots: registered ? { users: list(userView) } : {},
    sources,
  });
  const send = async <Data>(
    operation: Record<string, unknown>,
    posts?: Record<string, unknown>,
  ) => {
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: [
            {
              id: '1',
              select,
              ...(posts && { selectionArgs: { posts } }),
              ...operation,
            },
          ],
          version: 4,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    const { results } = (await response.json()) as { results: [OperationResult<Data>] };
    return results[0];
  };
  return {
    mutate: (posts?: Record<string, unknown>) =>
      send<UserResult>({ input: {}, kind: 'mutation', name: 'user.touch' }, posts),
    read: async (posts?: Record<string, unknown>) => {
      const { data, error } = await send<Array<UserResult>>(
        { ids: ['user-1'], kind: 'byId', type: 'User' },
        posts,
      );
      return { data: data?.[0], error };
    },
    write,
  };
};

test('maxPageSize applies to a nested list in a by-ID read', async () => {
  const { read } = setup();
  expect((await read({ first: 500 })).data?.posts.items).toHaveLength(2);
  const { data } = await read();
  expect(data?.posts.items).toHaveLength(2);
  expect(data?.posts.pagination.hasNext).toBe(true);
});

test('a mutation returns a nested list page within maxPageSize', async () => {
  const { mutate } = setup();
  const { data } = await mutate({ first: 2 });
  expect(data?.posts.items).toHaveLength(2);
});

test('a mutation returns a page of a nested list without pagination arguments', async () => {
  const { mutate } = setup();
  const { data } = await mutate();
  expect(data?.posts.items).toHaveLength(2);
  expect(data?.posts.pagination.hasNext).toBe(true);
});

test('a capped mutation result can be paginated with the original page size', async () => {
  const { mutate, read, write } = setup(5);
  const first = (await mutate({ first: 500 })).data?.posts;
  expect(first).toMatchObject({
    items: [{ node: { id: 'post-1' } }, { node: { id: 'post-2' } }],
    pagination: { hasNext: true, nextCursor: 'post-2' },
  });
  expect(
    (await read({ after: first?.pagination.nextCursor, first: 500 })).data?.posts,
  ).toMatchObject({
    items: [{ node: { id: 'post-3' } }, { node: { id: 'post-4' } }],
    pagination: { hasNext: false },
  });
  expect(write).toHaveBeenCalledOnce();
});

test('malformed pagination and excessive total cost still prevent writes', async () => {
  const { mutate, write } = setup();
  for (const args of [{ first: -1 }, { first: 3.5 }, { first: 500, last: 2 }, { first: '500' }]) {
    expect((await mutate(args)).error?.code).toBe('BAD_REQUEST');
  }
  expect(write).not.toHaveBeenCalled();
  const over = setup(4);
  expect((await over.mutate({ first: 500 })).error?.code).toBe('BAD_REQUEST');
  expect(over.write).not.toHaveBeenCalled();
});

test('validates reference and mixed-list windows without invoking the application', async () => {
  const queryByOwner = vi.fn(async () => new Map());
  const account = dataView<{ id: string }>('Account')({
    feed: list({ User: userView }, { queryByOwner, typeName: 'Activity' }),
    id: true,
    profile: reference(userView),
  });
  const resolve = vi.fn(({ selectionArgs }: { selectionArgs?: SelectionArgs }) => selectionArgs);
  const server = createFateServer({
    complexity: { complexity: 1000 },
    maxPageSize: 2,
    mutations: { save: { resolve, type: 'Account' } },
    roots: { accounts: list(account) },
    sources: { getSource: (view) => ({ id: 'id', view }), registry: new Map() },
  });
  const branch = 'feed.recent:posts:User';
  const send = async (selectionArgs: SelectionArgs) => {
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: [
            {
              id: '1',
              kind: 'mutation',
              name: 'save',
              select: ['profile.posts.id', branch + '.id'],
              selectionArgs,
            },
          ],
          version: 4,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    return ((await response.json()) as { results: Array<unknown> }).results[0];
  };
  for (const key of ['feed', 'profile.posts', branch]) {
    expect(await send({ [key]: { last: -1 } })).toMatchObject({ error: { code: 'BAD_REQUEST' } });
  }
  expect(resolve).not.toHaveBeenCalled();
  expect(
    await send({
      [branch]: { before: 'b', category: 'test', last: 500 },
      feed: { first: 500 },
      'profile.posts': { before: 'p', first: 500 },
    }),
  ).toMatchObject({
    data: {
      [branch]: { before: 'b', category: 'test', last: 2 },
      feed: { first: 2 },
      'profile.posts': { before: 'p', first: 2 },
    },
  });
  expect(queryByOwner).not.toHaveBeenCalled();
});

test('page limits require a known result view without exposing it by ID', () => {
  const mutations = { save: { resolve: vi.fn(), type: 'User' } };
  const server = createFateServer({ maxPageSize: 2, mutations, roots: {}, sources });
  expect(server.manifest.types).toEqual({});
  expect(() =>
    createFateServer({
      maxPageSize: 2,
      mutations,
      roots: {},
      sources: { ...sources, registry: new Map() },
    }),
  ).toThrow(/registered mutation result view for 'User'/);
});

test.each([
  ['posts.id', undefined],
  ['postIds', { breadth: 2, complexity: 2, depth: 2 }],
] as const)(
  'replay keeps the original selection for %s when limits change',
  async (path, complexity) => {
    const resolve = vi.fn();
    const server = createFateServer({
      complexity,
      idempotency: {
        async execute<Result>({ selectionArgs }: MutationIdempotencyOptions<unknown, Result>) {
          expect(selectionArgs).toEqual({ posts: { first: 5 } });
          return { id: 'previous' } as Result;
        },
      },
      maxPageSize: 2,
      mutations: { save: { resolve, type: 'User' } },
      roots: {},
      sources,
    });
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: [
            {
              id: '1',
              kind: 'mutation',
              mutation: { id: 'save-1', scope: 'me' },
              name: 'save',
              select: [path],
              selectionArgs: { posts: { first: 5 } },
            },
          ],
          version: 4,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    expect(await response.json()).toMatchObject({ results: [{ data: { id: 'previous' } }] });
    expect(resolve).not.toHaveBeenCalled();
  },
);

test('a result-only view uses the same page default in cost and execution', async () => {
  const over = setup(4, ['posts.id'], false);
  expect((await over.mutate()).error?.code).toBe('BAD_REQUEST');
  expect(over.write).not.toHaveBeenCalled();
  expect((await setup(5, ['posts.id'], false).mutate()).data?.posts.items).toHaveLength(2);
});

test('a mutation applies the read window to lists needed only by a memo', async () => {
  const { mutate, read, write } = setup(undefined, ['postIds']);
  const result = { id: 'user-1', postIds: ['post-1', 'post-2'] };
  expect((await read()).data).toEqual(result);
  expect((await mutate()).data).toEqual(result);
  expect((await mutate({ first: 500 })).data).toEqual(result);
  expect(write).toHaveBeenCalledTimes(2);
});

test('a memo and an explicit list share one budgeted read', async () => {
  const exact = setup({ breadth: 2, complexity: 7, depth: 2 }, ['postIds']);
  expect((await exact.mutate()).data).toMatchObject({ postIds: ['post-1', 'post-2'] });
  const over = setup(6, ['postIds']);
  expect((await over.mutate()).error?.code).toBe('BAD_REQUEST');
  expect(over.write).not.toHaveBeenCalled();
  for (const select of [
    ['postIds', 'posts.id'],
    ['posts.id', 'postIds'],
  ]) {
    expect((await setup(7, select).mutate()).data?.posts.items).toHaveLength(2);
  }
});

const readAndSave = async (account: DataView<{ id: string }>, select: Array<string>) => {
  const adapter = createPrismaSourceAdapter({ views: { account } });
  const posts = [{ id: 'post-1' }, { id: 'post-2' }];
  const row = { id: 'account', name: 'Ada', posts };
  const server = createFateServer({
    context: () => ({
      prisma: {
        account: { findMany: async () => [row], findUnique: async () => row },
        profile: { findMany: async () => [{ id: 'profile' }] },
        site: { findMany: async () => [{ id: 'site', team: { id: 'team', posts } }] },
        user: { findMany: async () => [{ id: 'user-1', name: 'Ada', posts }] },
      },
    }),
    maxPageSize: 1,
    mutations: {
      save: {
        resolve: ({ ctx, select, selectionArgs }) =>
          adapter.resolveById({ ctx, id: row.id, input: { select, selectionArgs }, view: account }),
        type: 'Account',
      },
    },
    roots: { accounts: list(account) },
    sources: adapter,
  });
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: [
          { id: '1', ids: [row.id], kind: 'byId', select, type: 'Account' },
          { id: '2', kind: 'mutation', name: 'save', select },
        ],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  return response.json();
};

const activity = {
  queryByOwner: async () =>
    new Map([['account', [{ __typename: 'User' as const, cursor: 'c', id: 'user-1' }]]]),
  typeName: 'Activity',
};

test('an aliased memo on a mixed list member keeps its hidden list window', async () => {
  const account = dataView<{ id: string }>('Account')({
    feed: list({ Post: postView, User: userView }, activity),
    id: true,
  });
  const alias = 'fate_type_4_User_recent:postIds:User';
  const result = { feed: { items: [{ node: { [alias]: ['post-1'] } }] } };
  expect(await readAndSave(account, ['feed.' + alias])).toMatchObject({
    results: [{ data: [result] }, { data: result }],
  });
});

test('an implicitly selected computed ID uses the same list window on reads and writes', async () => {
  const account = dataView<{ id: string; name: string; posts: Array<Post> }>('Account')({
    id: memo({ resolve: (_, { ids }) => String(ids), select: { ids: field('posts.id') } }),
    name: true,
    posts: list(postView),
  });
  const result = { id: 'post-1', name: 'Ada' };
  expect(await readAndSave(account, ['name'])).toMatchObject({
    results: [{ data: [result] }, { data: result }],
  });
});

test('memo dependencies stay on the selected member of a mixed list', async () => {
  const user = dataView<{ id: string; name: string }>('User')({
    displayName: memo({ resolve: (_, { name }) => name, select: { name: true } }),
    id: true,
    name: true,
  });
  const team = dataView<{ displayName: string; id: string }>('Team')({
    displayName: true,
    id: true,
    name: memo({ resolve: (_, { displayName }) => displayName, select: { displayName: true } }),
  });
  const account = dataView<{ id: string }>('Account')({
    feed: list({ Team: team, User: user }, activity),
    id: true,
  });
  const alias = 'fate_type_4_User_displayName:displayName:User';
  const result = { feed: { items: [{ node: { [alias]: 'Ada' } }] } };
  expect(await readAndSave(account, ['feed.' + alias])).toMatchObject({
    results: [{ data: [result] }, { data: result }],
  });
});

test('a memo keeps its window across two mixed list boundaries', async () => {
  const site = dataView<{ id: string; team: User }>('Site')({ id: true, team: userView });
  const profile = dataView<{ id: string }>('Profile')({
    id: true,
    sites: list(
      { Post: postView, Site: site },
      {
        queryByOwner: async () =>
          new Map([['profile', [{ __typename: 'Site' as const, cursor: 's', id: 'site' }]]]),
        typeName: 'Sites',
      },
    ),
  });
  const account = dataView<{ id: string }>('Account')({
    feed: list(
      { Post: postView, Profile: profile },
      {
        queryByOwner: async () =>
          new Map([['account', [{ __typename: 'Profile' as const, cursor: 'p', id: 'profile' }]]]),
        typeName: 'Profiles',
      },
    ),
    id: true,
  });
  const sites = 'fate_type_7_Profile_sites:sites:Profile';
  const team = 'fate_type_4_Site_team:team:Site';
  const siteResult = { [team]: { postIds: ['post-1'] } };
  const result = { feed: { items: [{ node: { [sites]: { items: [{ node: siteResult }] } } }] } };
  expect(await readAndSave(account, [`feed.${sites}.${team}.postIds`])).toMatchObject({
    results: [{ data: [result] }, { data: result }],
  });
});
