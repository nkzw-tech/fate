import { DatabaseSync } from 'node:sqlite';
import { initTRPC } from '@trpc/server';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, test, vi } from 'vite-plus/test';
import { dataView, list } from '../dataView.ts';
import { createDrizzleFate, createDrizzleSourceAdapter } from '../drizzle.ts';
import { createFateServer } from '../http.ts';
import { createPrismaFate, createPrismaSourceAdapter } from '../prisma.ts';

const Post = dataView<{ id: string; rank: number }>('Post')({ id: true, rank: true });
const views = {
  ascending: list(Post, { orderBy: { rank: 'asc' } }),
  descending: list(Post, { orderBy: { rank: 'desc' } }),
};
const { procedure } = initTRPC.create();
const input = { select: ['id'] };

test.each(['source adapter', 'tRPC helper'])(
  'Drizzle %s honors the requested list order',
  async (entryPoint) => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      sqlite.exec(`
      CREATE TABLE Post (id TEXT PRIMARY KEY, rank INTEGER);
      INSERT INTO Post VALUES ('a', 2), ('b', 1), ('c', 3);
    `);
      const db = drizzle(async (sql, params) => {
        const statement = sqlite.prepare(sql);
        statement.setReturnArrays(true);
        return { rows: statement.all(...params) };
      });
      const post = sqliteTable('Post', { id: text('id').primaryKey(), rank: integer('rank') });
      const options = { db, schema: { post }, views };
      const source =
        entryPoint === 'source adapter'
          ? createDrizzleSourceAdapter(options)
          : createDrizzleFate({ ...options, procedure });
      const rows = await source.resolveConnection({
        ctx: {},
        direction: 'forward',
        input,
        take: 2,
        view: views.descending,
      });
      expect(rows.map(({ id }) => id)).toEqual(['c', 'a']);
    } finally {
      sqlite.close();
    }
  },
);

test.each(['source adapter', 'tRPC helper'])(
  'Prisma %s honors the requested list order',
  async (entryPoint) => {
    const findMany = vi.fn(async () => [{ id: 'c' }]);
    const source =
      entryPoint === 'source adapter'
        ? createPrismaSourceAdapter({ views })
        : createPrismaFate({ procedure, views });
    await source.resolveConnection({
      ctx: { prisma: { post: { findMany } } },
      direction: 'forward',
      input,
      take: 2,
      view: views.descending,
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ rank: 'desc' }, { id: 'asc' }] }),
    );
  },
);

test('generated tRPC procedures use each list wrapper’s order', async () => {
  const t = initTRPC.create();
  const findMany = vi.fn(async () => [{ id: 'post' }]);
  const fate = createPrismaFate({ procedure: t.procedure, views });
  const caller = t
    .router({
      ascending: fate.procedures(views.ascending).list,
      descending: fate.procedures({ view: views.descending }).list,
    })
    .createCaller({ prisma: { post: { findMany } } });

  await caller.ascending(input);
  await caller.descending(input);

  expect(findMany).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ orderBy: [{ rank: 'asc' }, { id: 'asc' }] }),
  );
  expect(findMany).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ orderBy: [{ rank: 'desc' }, { id: 'asc' }] }),
  );
});

test('an adapter only accepts a single lookahead row beyond the maximum', async () => {
  const findMany = vi.fn(async () => []);
  const adapter = createPrismaSourceAdapter({ maxPageSize: 2, views });
  const page = (take: number) =>
    adapter.resolveConnection({
      ctx: { prisma: { post: { findMany } } },
      direction: 'forward',
      input,
      take,
      view: views.ascending,
    });
  await expect(page(4)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(findMany).not.toHaveBeenCalled();
  await page(3);
  expect(findMany).toHaveBeenCalledOnce();
});

test('custom native lists receive bounded defaults and cannot overread through a source', async () => {
  const findMany = vi.fn(async () => []);
  const sources = createPrismaSourceAdapter({ maxPageSize: 50, views });
  const server = createFateServer({
    context: () => ({ prisma: { post: { findMany } } }),
    lists: {
      search: {
        resolve: async ({ ctx, input }) => {
          await sources.resolveConnection({
            ctx,
            direction: 'forward',
            input,
            take: Number(input.args?.first ?? 20) + 1,
            view: views.ascending,
          });
          return { items: [], pagination: { hasNext: false, hasPrevious: false } };
        },
      },
    },
    maxPageSize: 2,
    roots: views,
    sources,
  });
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: [{ id: '1', kind: 'list', name: 'search', select: ['id'] }],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  expect(await response.json()).toMatchObject({ results: [{ ok: true }] });
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 3 }));
  await expect(
    sources.resolveConnection({
      ctx: { prisma: { post: { findMany } } },
      direction: 'forward',
      input: { ...input, maxPageSize: 2 },
      take: 21,
      view: views.ascending,
    }),
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(findMany).toHaveBeenCalledOnce();
});

test.each([undefined, 2, 1001])(
  'generated tRPC byId procedures limit IDs per call (maxIds %s)',
  async (maxIds) => {
    const t = initTRPC.create();
    const findMany = vi.fn(async () => [{ id: 'post' }]);
    const fate = createPrismaFate({ maxIds, procedure: t.procedure, views });
    const caller = t
      .router({ posts: fate.procedures(views.ascending).byId })
      .createCaller({ prisma: { post: { findMany } } });
    const ids = Array.from({ length: maxIds ?? 1000 }, () => 'post');
    await expect(caller.posts({ ...input, ids: [...ids, 'extra'] })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(findMany).not.toHaveBeenCalled();
    await caller.posts({ ...input, ids });
    expect(findMany).toHaveBeenCalledOnce();
  },
);
