import { expect, test, vi } from 'vite-plus/test';
import type { ComplexityLimits } from '../complexity.ts';
import { dataView, field, list, memo, reference, type DataView } from '../dataView.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { openLiveStream } from './fixtures/live.ts';

const comment = dataView<{ id: string }>('Comment')({ id: true });
const post = dataView<{ comments: Array<{ id: string }>; id: string; title: string }>('Post')({
  commentIds: memo({ resolve: (_, { ids }) => ids, select: { ids: field('comments.id') } }),
  comments: list(comment),
  display: memo({ resolve: (_, { title }) => title, select: { title: true } }),
  id: true,
  title: true,
});
const user = dataView<{ id: string }>('User')({
  feed: list(
    { Comment: comment, Post: post },
    {
      queryByOwner: async () => new Map(),
      typeName: 'FeedItem',
    },
  ),
  id: true,
  latest: reference(post),
  posts: list(post),
});

const setup = (limits?: ComplexityLimits, maxPageSize?: number) => {
  const context = vi.fn(() => ({}));
  const resolve = vi.fn(() => ({ id: '1' }));
  const search = vi.fn(() => ({ items: [], pagination: { hasNext: false, hasPrevious: false } }));
  const live = createLiveEventBus();
  const server = createFateServer({
    complexity: limits,
    context,
    lists: { search: { defaultSize: 4, resolve: search, type: 'Post' } },
    live,
    maxPageSize,
    mutations: { save: { resolve, type: 'Post' } },
    queries: { viewer: { resolve } },
    roots: {
      feed: list({ Comment: comment, Post: post }, { query: async () => [], typeName: 'FeedItem' }),
      posts: list(post),
      viewer: user,
    },
    sources: {
      getSource: (view: DataView<Record<string, unknown>>) => ({ id: 'id', view }),
      registry: new Map(),
    },
  });
  const request = (...operations: Array<unknown>) =>
    server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({ operations, version: 4 }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
  return { context, live, request, resolve, search, server };
};

const viewer = { id: 'q', kind: 'query', name: 'viewer', select: ['latest.id', 'latest.title'] };
const save = { id: 'm', kind: 'mutation', name: 'save', select: ['id'] };
const posts = { id: 'l', kind: 'list', name: 'posts', select: ['comments.id'] };

test('counts the root and shared prefixes once and checks depth independently', async () => {
  const selection = { ...viewer, select: [...viewer.select, 'latest.id'] };
  for (const limits of [{ depth: 2 }, { breadth: 3 }, { complexity: 3 }]) {
    expect((await setup(limits).request(selection)).status).toBe(400);
  }
  const { request, resolve } = setup({ breadth: 4, complexity: 4, depth: 3 });
  expect((await request(selection)).status).toBe(200);
  expect(resolve).toHaveBeenCalledOnce();
  expect((await setup().request(selection)).status).toBe(200);
});

test.each([{ breadth: 5 }, { complexity: 5 }])(
  'rejects the entire batch before context or writes with %o',
  async (limits) => {
    const { context, request, resolve } = setup(limits);
    const response = await request(save, viewer);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      results: [
        {
          error: { code: 'BAD_REQUEST', message: 'Invalid fate request.' },
          id: 'request',
          ok: false,
        },
      ],
    });
    expect(context).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  },
);

test('uses the actual page sizes and multiplies nested lists across rows', async () => {
  // Two posts, each with three comments and their IDs.
  const operation = { ...posts, args: { first: 2 }, selectionArgs: { comments: { last: 3 } } };
  expect((await setup({ complexity: 13 }).request(operation)).status).toBe(400);
  const { request, search } = setup({ complexity: 14 });
  expect((await request({ ...operation, name: 'search' })).status).toBe(200);
  expect(search).toHaveBeenCalledOnce();
  expect(
    (
      await request({
        ...operation,
        args: undefined,
        name: 'search',
        selectionArgs: { comments: { first: 3 } },
      })
    ).status,
  ).toBe(400);
  expect(search).toHaveBeenCalledOnce();
});

test('charges mutations for their selected output before writing', async () => {
  const { request, resolve } = setup({ complexity: 20 });
  const response = await request({
    ...save,
    input: { args: { comments: { first: 1 } } },
    select: ['comments.id'],
  });
  expect(response.status).toBe(400);
  expect(resolve).not.toHaveBeenCalled();
});

test('counts an empty page at least once', async () => {
  const { request } = setup({ complexity: 1 });
  expect((await request({ ...posts, args: { first: 0 }, select: ['id'] })).status).toBe(400);
});

test('prices implicit windows, unbounded relations, references and ID reads', async () => {
  const { request } = setup({ complexity: 20 });
  expect((await request({ ...posts, select: ['id'] })).status).toBe(400);
  expect((await request({ ...viewer, select: ['latest.comments.id'] })).status).toBe(400);
  expect(
    (
      await request({
        ...viewer,
        select: ['latest.comments.id'],
        selectionArgs: { 'latest.comments': { first: 9 } },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request({
        ...viewer,
        select: ['latest.comments.id'],
        selectionArgs: { 'latest.comments': { before: 'c' } },
      })
    ).status,
  ).toBe(400);
  expect((await request({ ...posts, ids: [1, 2], kind: 'byId', type: 'Post' })).status).toBe(400);
  expect(
    (
      await request({
        id: 'b',
        ids: Array.from({ length: 21 }, (_, i) => i),
        kind: 'byId',
        select: [],
        type: 'Post',
      })
    ).status,
  ).toBe(400);
  const capped = setup({ complexity: 10 }, 2);
  expect((await setup({ complexity: 9 }, 2).request({ ...posts, name: 'search' })).status).toBe(
    400,
  );
  expect((await capped.request({ ...posts, name: 'search' })).status).toBe(200);
  expect(capped.search).toHaveBeenCalledOnce();
});

test('follows aliases and type branches through mixed lists and owner lists', async () => {
  const { request } = setup({ complexity: 25 });
  const field = 'other:comments:Post';
  const args = { first: 1 };
  const selectionArgs = { [field]: { first: 13 } };
  const select = [field + '.id'];
  const smaller = { [field]: { first: 12 } };
  expect(
    await (await request({ ...posts, args, name: 'feed', select, selectionArgs: smaller })).json(),
  ).toMatchObject({ results: [{ ok: true }] });
  expect((await request({ ...posts, args, name: 'feed', select, selectionArgs })).status).toBe(400);
  expect(
    (
      await request({
        ...viewer,
        select: ['feed.' + select[0]],
        selectionArgs: { ['feed.' + field]: selectionArgs[field], feed: args },
      })
    ).status,
  ).toBe(400);
  expect(
    (await request({ ...posts, args, name: 'feed', selectionArgs: { comments: { first: 13 } } }))
      .status,
  ).toBe(400);
});

test('enforces native live selections before registration and leaves unsubscribe free', async () => {
  const { live, server } = setup({ complexity: 5 });
  const listen = vi.spyOn(live, 'listen');
  const { control, reader } = await openLiveStream(server);
  const subscription = {
    entityId: '1',
    id: 'a',
    kind: 'subscribe',
    select: ['comments.id'],
    type: 'Post',
  };
  const args = { comments: { first: 2 } };
  try {
    expect((await control([subscription])).status).toBe(400);
    expect(
      (
        await control([
          {
            ...subscription,
            args,
            kind: 'subscribeConnection',
            procedure: 'posts',
            selectionArgs: { comments: { first: 3 } },
          },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await control([
          { ...subscription, selectionArgs: args },
          { ...subscription, id: 'b', selectionArgs: args },
        ])
      ).status,
    ).toBe(413);
    for (const procedure of ['posts', 'User.posts']) {
      expect(
        (
          await control([
            {
              ...subscription,
              kind: 'subscribeConnection',
              procedure,
              type: 'Comment',
            },
          ])
        ).status,
      ).toBe(400);
    }
    expect(listen).not.toHaveBeenCalled();
    expect(
      (
        await control([
          { ...subscription, selectionArgs: args },
          { id: 'b', kind: 'unsubscribe' },
        ])
      ).status,
    ).toBe(200);
    expect(listen).toHaveBeenCalledOnce();
  } finally {
    await reader.cancel();
  }
});

test('depth alone handles long paths and ignores page sizes', async () => {
  const { request } = setup({ depth: 3 });
  expect((await request({ ...viewer, select: ['posts.'.repeat(20_000) + 'id'] })).status).toBe(400);
  expect(
    (await request({ ...viewer, select: ['posts.id'], selectionArgs: { posts: { first: 1000 } } }))
      .status,
  ).toBe(200);
});

test('limits must be positive safe integers', () => {
  expect(() => setup({ depth: 0 })).toThrow('depth');
  expect(() => setup({ complexity: -1 })).toThrow('complexity');
  expect(() => setup({ breadth: 1.5 })).toThrow('breadth');
});

test('page validation remains per operation when the batch fits its budget', async () => {
  const { request } = setup({ complexity: 100 }, 2);
  const response = await request({ ...posts, args: { first: 500, last: 2 } }, viewer);
  expect(await response.json()).toMatchObject({
    results: [
      { error: { code: 'BAD_REQUEST' }, id: 'l', ok: false },
      { id: 'q', ok: true },
    ],
  });
});

test('prices root and nested pages at the effective limit', async () => {
  const op = {
    ...posts,
    args: { first: 500 },
    name: 'search',
    selectionArgs: { comments: { last: 500 } },
  };
  expect((await setup({ complexity: 9 }, 2).request(op)).status).toBe(400);
  const { request, search } = setup({ complexity: 10 }, 2);
  expect((await request(op)).status).toBe(200);
  expect(search).toHaveBeenCalledWith(
    expect.objectContaining({ input: expect.objectContaining({ args: { first: 2 } }) }),
  );
});

test('mixed lists charge a shared memo input once in either order, keeping aliases distinct', async () => {
  const op = {
    ...posts,
    args: { first: 1 },
    name: 'feed',
    selectionArgs: { comments: { first: 2 } },
  };
  const status = async (select: Array<string>, complexity: number, breadth = 4) => {
    const { request } = setup({ breadth, complexity });
    return (await request({ ...op, select })).status;
  };
  for (const select of [
    ['title', 'display'],
    ['display', 'title'],
  ]) {
    expect(await status(select, 3)).toBe(200);
    expect(await status(select, 2)).toBe(400);
    expect(await status(select, 3, 2)).toBe(400);
  }
  for (const select of [
    ['comments.id', 'commentIds'],
    ['commentIds', 'comments.id'],
  ]) {
    expect(await status(select, 6)).toBe(200);
    expect(await status(select, 5)).toBe(400);
  }
  expect(await status(['display'], 3)).toBe(200);
  expect(await status(['other:title:Post', 'display'], 3)).toBe(400);
});
