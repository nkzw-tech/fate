import { DatabaseSync } from 'node:sqlite';
import { sql } from 'drizzle-orm';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterAll, expect, test, vi } from 'vite-plus/test';
import { dataView, list } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createFateServer, type FateServerFailure } from '../http.ts';

type User = { id: string; name: string };
type Comment = { body: string; id: string };
type Post = { author: User; comments: Array<Comment>; id: string; title: string };

const userView = dataView<User>('User')({ id: true, name: true });
const commentView = dataView<Comment>('Comment')({ body: true, id: true });
const postView = dataView<Post>('Post')({
  author: userView,
  comments: list(commentView),
  id: true,
  title: true,
});

// 120 posts, each with its own author and one comment.
const total = 120;
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE User (id TEXT PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE Post (id TEXT PRIMARY KEY, title TEXT NOT NULL, authorId TEXT NOT NULL);
  CREATE TABLE Comment (id TEXT PRIMARY KEY, body TEXT NOT NULL, postId TEXT NOT NULL);
`);
const insertUser = sqlite.prepare('INSERT INTO User VALUES (?, ?)');
const insertPost = sqlite.prepare('INSERT INTO Post VALUES (?, ?, ?)');
const insertComment = sqlite.prepare('INSERT INTO Comment VALUES (?, ?, ?)');
const postIds = Array.from({ length: total }, (_, index) => `post-${index}`);
postIds.forEach((id, index) => {
  insertUser.run(`user-${index}`, `User ${index}`);
  insertPost.run(id, `Post ${index}`, `user-${index}`);
  insertComment.run(`comment-${index}`, `Comment ${index}`, id);
});
afterAll(() => sqlite.close());

// D1 accepts at most 100 bound parameters per statement.
const db = drizzle(async (query, params) => {
  if (params.length > 100) {
    throw new Error('D1_ERROR: too many SQL variables');
  }
  const statement = sqlite.prepare(query);
  statement.setReturnArrays(true);
  return { rows: statement.all(...(params as Array<string>)) };
});

const views = [
  {
    table: sqliteTable('User', { id: text('id').primaryKey(), name: text('name').notNull() }),
    view: userView,
  },
  {
    table: sqliteTable('Comment', {
      body: text('body').notNull(),
      id: text('id').primaryKey(),
      postId: text('postId').notNull(),
    }),
    view: commentView,
  },
  {
    relations: {
      author: { foreignKey: 'id', localKey: 'authorId' },
      comments: { foreignKey: 'postId', localKey: 'id' },
    },
    table: sqliteTable('Post', {
      authorId: text('authorId').notNull(),
      id: text('id').primaryKey(),
      title: text('title').notNull(),
    }),
    view: postView,
  },
];

const sources = createDrizzleSourceAdapter({ db, views });

const send = async (operation: Record<string, unknown>, adapter = sources) => {
  const onError = vi.fn<(error: unknown, failure: FateServerFailure) => void>();
  const server = createFateServer({ onError, roots: { posts: list(postView) }, sources: adapter });
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({ operations: [{ id: '1', ...operation }], version: 4 }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const { results } = (await response.json()) as { results: [{ data?: unknown }] };
  // Surface the database error instead of the generic one sent to the client.
  expect(
    onError.mock.calls.map(([error]) => String(error instanceof Error ? error.cause : error)),
  ).toEqual([]);
  return results[0].data;
};

const readList = async (first: number, select: Array<string>) => {
  const data = await send({ args: { first }, kind: 'list', name: 'posts', select });
  return (data as { items: Array<{ node: Partial<Post> }> }).items.map(({ node }) => node);
};

test('a list page over 100 rows loads on D1 without a relation', async () => {
  expect(await readList(total, ['title'])).toHaveLength(total);
});

test('a by-ID read over 100 rows loads a relation on D1', async () => {
  const posts = await send({ ids: postIds, kind: 'byId', select: ['author.name'], type: 'Post' });
  expect(posts).toHaveLength(total);
  expect(posts).toContainEqual({
    author: { id: 'user-119', name: 'User 119' },
    id: 'post-119',
  });
});

test('a list page of 99 rows loads a relation on D1', async () => {
  expect(await readList(99, ['author.name'])).toHaveLength(99);
});

// A page of 100 also reads one more row to know whether there is a next page.
test.fails.each([100, total])('a list page of %i rows loads a relation on D1', async (first) => {
  const posts = await readList(first, ['author.name']);
  expect(posts).toHaveLength(first);
  expect(posts.every(({ author }) => author?.name)).toBe(true);
});

test.fails('a list page over 100 rows loads a nested list on D1', async () => {
  const posts = await readList(total, ['comments.body']);
  expect(posts).toHaveLength(total);
  expect(posts.every(({ comments }) => comments)).toBe(true);
});

// The row-level filter from the server guide adds its own parameter to every query.
test.fails('a by-ID read of 100 rows leaves room for a row-level filter on D1', async () => {
  const filtered = createDrizzleSourceAdapter({
    db: () =>
      db.with(
        db.$with('Post', {}).as(sql`select * from main."Post" where "authorId" <> ${'user-0'}`),
      ),
    views,
  });
  const ids = postIds.slice(1, 101);
  const posts = await send({ ids, kind: 'byId', select: ['title'], type: 'Post' }, filtered);
  expect(posts).toHaveLength(100);
});
