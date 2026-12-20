import { DatabaseSync } from 'node:sqlite';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterAll, expect, test, vi } from 'vite-plus/test';
import type { ConnectionResult } from '../connection.ts';
import { dataView, list } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createFateServer } from '../http.ts';

type Post = { id: string };
type User = { id: string; posts: Array<Post> };

const postView = dataView<Post>('Post')({ id: true });
const userView = dataView<User>('User')({ id: true, posts: list(postView) });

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

const setup = () => {
  const write = vi.fn();
  const server = createFateServer({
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
    roots: { users: list(userView) },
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
              select: ['posts.id'],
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
  expect((await read({ first: 3 })).error?.code).toBe('BAD_REQUEST');
  const { data } = await read();
  expect(data?.posts.items).toHaveLength(2);
  expect(data?.posts.pagination.hasNext).toBe(true);
});

test('a mutation returns a nested list page within maxPageSize', async () => {
  const { mutate } = setup();
  const { data } = await mutate({ first: 2 });
  expect(data?.posts.items).toHaveLength(2);
});

test.fails('a mutation returns a page of a nested list without pagination arguments', async () => {
  const { mutate } = setup();
  const { data } = await mutate();
  expect(data?.posts.items).toHaveLength(2);
  expect(data?.posts.pagination.hasNext).toBe(true);
});

test.fails('a mutation that selects a page above maxPageSize is refused before it runs', async () => {
  const { mutate, write } = setup();
  expect((await mutate({ first: 3 })).error?.code).toBe('BAD_REQUEST');
  expect(write).not.toHaveBeenCalled();
});
