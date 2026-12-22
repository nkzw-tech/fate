import { initTRPC } from '@trpc/server';
import { expect, test, vi } from 'vite-plus/test';
import { z } from 'zod';
import { arrayToConnection, withConnection } from '../connection.ts';

const t = initTRPC.create();

const router = t.router;
const procedure = t.procedure;

const createConnectionProcedure = withConnection(procedure);

test('keeps root filters separate from nested connection args', async () => {
  const query = vi.fn(async () => [] as Array<unknown>);
  const list = createConnectionProcedure({ query });
  const appRouter = router({ list });
  const caller = appRouter.createCaller({
    headers: {},
    prisma: {} as never,
    sessionUser: null,
  });

  await expect(
    caller.list({
      args: { comments: { category: 'recent' } },
      select: [],
      selectionArgs: { comments: { first: 2 } },
    }),
  ).resolves.toEqual({
    items: [],
    pagination: {
      hasNext: false,
      hasPrevious: false,
      nextCursor: undefined,
      previousCursor: undefined,
    },
  });

  expect(query).toHaveBeenCalledWith(
    expect.objectContaining({
      cursor: undefined,
      direction: 'forward',
      input: expect.objectContaining({
        args: { comments: { category: 'recent' } },
        selectionArgs: { comments: { first: 2 } },
      }),
      skip: undefined,
      take: 21,
    }),
  );
});

test('merges additional input options', async () => {
  const query = vi.fn(async () => [] as Array<unknown>);
  const list = createConnectionProcedure({
    input: z.object({
      search: z.string().min(1, 'Search query is required'),
    }),
    query,
  });
  const appRouter = router({ list });
  const caller = appRouter.createCaller({
    headers: {},
    prisma: {} as never,
    sessionUser: null,
  });

  await expect(
    caller.list({
      args: { first: 1, search: 'comment' },
      select: [],
    }),
  ).resolves.toEqual({
    items: [],
    pagination: {
      hasNext: false,
      hasPrevious: false,
      nextCursor: undefined,
      previousCursor: undefined,
    },
  });

  expect(query).toHaveBeenCalledWith(
    expect.objectContaining({
      cursor: undefined,
      direction: 'forward',
      input: expect.objectContaining({
        args: { first: 1, search: 'comment' },
      }),
      skip: undefined,
      take: 2,
    }),
  );
});

test('allows initial backward pagination with last', async () => {
  const query = vi.fn(async () => [
    { id: 'comment-1' },
    { id: 'comment-2' },
    { id: 'comment-3' },
    { id: 'comment-4' },
  ]);
  const list = createConnectionProcedure({ query });
  const appRouter = router({ list });
  const caller = appRouter.createCaller({
    headers: {},
    prisma: {} as never,
    sessionUser: null,
  });

  await expect(
    caller.list({
      args: { last: 3 },
      select: [],
    }),
  ).resolves.toEqual({
    items: [
      { cursor: 'comment-2', node: { id: 'comment-2' } },
      { cursor: 'comment-3', node: { id: 'comment-3' } },
      { cursor: 'comment-4', node: { id: 'comment-4' } },
    ],
    pagination: {
      hasNext: false,
      hasPrevious: true,
      nextCursor: 'comment-4',
      previousCursor: 'comment-2',
    },
  });

  expect(query).toHaveBeenCalledWith(
    expect.objectContaining({
      cursor: undefined,
      direction: 'backward',
      skip: undefined,
      take: 4,
    }),
  );
});

test('derives pagination from provided args', () => {
  const result = arrayToConnection([{ id: 'comment-1' }, { id: 'comment-2' }], {
    args: { first: 1 },
  });

  expect(result).toEqual({
    items: [
      {
        cursor: 'comment-1',
        node: { id: 'comment-1' },
      },
    ],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'comment-1',
      previousCursor: undefined,
    },
  });
});

test('paginates forward starting after the provided cursor', () => {
  const result = arrayToConnection(
    [
      { id: 'comment-1' },
      { id: 'comment-2' },
      { id: 'comment-3' },
      { id: 'comment-4' },
      { id: 'comment-5' },
    ],
    {
      args: { after: 'comment-2', first: 2 },
    },
  );

  expect(result).toEqual({
    items: [
      { cursor: 'comment-3', node: { id: 'comment-3' } },
      { cursor: 'comment-4', node: { id: 'comment-4' } },
    ],
    pagination: {
      hasNext: true,
      hasPrevious: true,
      nextCursor: 'comment-4',
      previousCursor: 'comment-3',
    },
  });
});

test('paginates backward stopping before the provided cursor', () => {
  const result = arrayToConnection(
    [
      { id: 'comment-1' },
      { id: 'comment-2' },
      { id: 'comment-3' },
      { id: 'comment-4' },
      { id: 'comment-5' },
    ],
    {
      args: { before: 'comment-4', last: 2 },
    },
  );

  expect(result).toEqual({
    items: [
      { cursor: 'comment-2', node: { id: 'comment-2' } },
      { cursor: 'comment-3', node: { id: 'comment-3' } },
    ],
    pagination: {
      hasNext: true,
      hasPrevious: true,
      nextCursor: 'comment-3',
      previousCursor: 'comment-2',
    },
  });
});

test('a zero-sized backward window only reads the lookahead row', async () => {
  const query = vi.fn(async () => [{ id: '1' }]);
  const caller = router({ list: createConnectionProcedure({ query }) }).createCaller({});
  await expect(caller.list({ args: { last: 0 }, select: [] })).resolves.toMatchObject({
    items: [],
    pagination: { hasPrevious: true },
  });
  expect(query).toHaveBeenCalledWith(expect.objectContaining({ take: 1 }));
});

test('tRPC applies the configured maximum before invoking a custom page query', async () => {
  const query = vi.fn(async () => [{ id: '1' }]);
  const list = withConnection(procedure, { maxPageSize: 2 })({ query });
  const caller = router({ list }).createCaller({});
  await caller.list({ args: { last: 500 }, select: [] });
  expect(query).toHaveBeenCalledWith(
    expect.objectContaining({
      direction: 'backward',
      input: expect.objectContaining({ args: { last: 2 } }),
      take: 3,
    }),
  );
  await caller.list({ args: { before: '4' }, select: [] });
  expect(query).toHaveBeenCalledWith(expect.objectContaining({ direction: 'backward', take: 3 }));
});

test.each([{ after: 'gone' }, { before: 'gone' }])(
  'a missing in-memory cursor starts at the edge (%j)',
  (args) => {
    expect(arrayToConnection([{ id: '1' }], { args })?.pagination).toMatchObject({
      hasNext: false,
      hasPrevious: false,
    });
  },
);

test.each([
  { backward: 'edge-2', cursorApplied: false, forward: 'edge-2', skipped: false },
  { backward: 'edge-3', cursorApplied: true, forward: 'edge-1', skipped: true },
  { backward: 'edge-2', cursorApplied: 'auto', forward: 'edge-2', skipped: true },
] as const)(
  'cursor ownership for full arrays and query results (cursorApplied: $cursorApplied)',
  ({ backward, cursorApplied, forward, skipped }) => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const read = (args: Record<string, unknown>) =>
      arrayToConnection(rows, { args, cursorApplied, getCursor: ({ id }) => 'edge-' + id });

    expect(read({ after: 'edge-1', first: 1 })).toMatchObject({
      items: [{ cursor: forward }],
      pagination: {
        hasNext: true,
        hasPrevious: true,
        nextCursor: forward,
        previousCursor: forward,
      },
    });
    expect(read({ before: 'edge-3', last: 1 })).toMatchObject({
      items: [{ cursor: backward }],
      pagination: {
        hasNext: true,
        hasPrevious: true,
        nextCursor: backward,
        previousCursor: backward,
      },
    });

    // Only a full array restarts when the cursor is missing.
    expect(read({ after: 'gone', first: 0 })).toMatchObject({
      items: [],
      pagination: { hasNext: true, hasPrevious: skipped },
    });
    expect(read({ before: 'gone', last: 0 })).toMatchObject({
      items: [],
      pagination: { hasNext: skipped, hasPrevious: true },
    });
  },
);

test('a custom mapper can reorder an underfilled page without changing the source', async () => {
  const rows = [{ id: '1' }, { id: '2' }];
  const list = createConnectionProcedure({
    map: ({ items }) => items.reverse(),
    query: async () => rows,
  });
  const caller = router({ list }).createCaller({});
  const page = await caller.list({ args: { first: 3 }, select: ['id'] });
  expect(page.items.map(({ cursor }) => cursor)).toEqual(['2', '1']);
  expect(rows.map(({ id }) => id)).toEqual(['1', '2']);
});
