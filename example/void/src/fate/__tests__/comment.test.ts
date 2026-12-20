import { afterAll, expect, test, vi } from 'vite-plus/test';
import { fateServer } from '../server.ts';

const sqlite = await vi.hoisted(async () => {
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(':memory:');
});

vi.mock('void/db', async () => {
  const { drizzle } = await import('drizzle-orm/sqlite-proxy');
  return {
    ...(await import('drizzle-orm')),
    db: drizzle(async (query, params) => {
      const statement = sqlite.prepare(query);
      statement.setReturnArrays(true);
      return { rows: statement.all(...(params as Array<string>)) };
    }),
  };
});
vi.mock('void-fate/server', async () => {
  const { createLiveEventBus } = await import('@nkzw/fate/server');
  return { createVoidFateLive: () => ({ live: createLiveEventBus() }) };
});
vi.mock('../context.ts', () => ({ createContext: () => ({ sessionUser: { id: 'user-1' } }) }));

sqlite.exec(`
  CREATE TABLE Post (id TEXT PRIMARY KEY);
  INSERT INTO Post VALUES ('post-1');
  CREATE TABLE Comment (id TEXT PRIMARY KEY, authorId TEXT, content TEXT, createdAt INTEGER, postId TEXT);
`);
afterAll(() => sqlite.close());

const mutate = async (name: string, input: Record<string, string>, first: number) => {
  const response = await fateServer.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: [
          {
            id: '1',
            input,
            kind: 'mutation',
            name,
            select: ['id', 'post.commentCount', 'post.comments.id'],
            selectionArgs: { 'post.comments': { first } },
          },
        ],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const { results } = (await response.json()) as { results: [unknown] };
  return results[0];
};

test('validates nested post pages before adding or deleting a comment', async () => {
  const add = { content: 'Hello', postId: 'post-1' };
  const invalid = { error: { code: 'BAD_REQUEST' }, ok: false };
  expect(await mutate('comment.add', add, -1)).toMatchObject(invalid);
  expect(sqlite.prepare('SELECT id FROM Comment').all()).toHaveLength(0);

  const created = await mutate('comment.add', add, 500);
  const { id } = sqlite.prepare('SELECT id FROM Comment').get() as { id: string };
  expect(created).toMatchObject({
    data: { id, post: { commentCount: 1, comments: { items: [{ node: { id } }] } } },
    ok: true,
  });
  expect(await mutate('comment.delete', { id }, -1)).toMatchObject(invalid);
  expect(sqlite.prepare('SELECT id FROM Comment').all()).toHaveLength(1);
  expect(await mutate('comment.delete', { id }, 500)).toMatchObject({
    data: { post: { commentCount: 0 } },
    ok: true,
  });
});

test('validates comment, post and profile lengths before writing', async () => {
  const invalid = { error: { code: 'VALIDATION_ERROR' }, ok: false };
  expect(
    await mutate('comment.add', { content: 'x'.repeat(5001), postId: 'post-1' }, 1),
  ).toMatchObject(invalid);
  expect(
    await mutate('post.add', { content: 'x'.repeat(50_001), title: 'Title' }, 1),
  ).toMatchObject(invalid);
  expect(await mutate('post.add', { content: 'Text', title: 'x'.repeat(201) }, 1)).toMatchObject(
    invalid,
  );
  expect(await mutate('user.update', { name: 'x'.repeat(51) }, 1)).toMatchObject(invalid);
  expect(sqlite.prepare('SELECT id FROM Comment').all()).toHaveLength(0);
});
