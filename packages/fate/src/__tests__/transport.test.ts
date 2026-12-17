import { expect, test, vi } from 'vite-plus/test';
import { createTRPCTransport } from '../transport.ts';

test('passes selection when fetching by id', async () => {
  const call = vi.fn(async () => []);
  const byIdResolver = vi.fn(() => call);
  const client = {} as any;

  const transport = createTRPCTransport({
    byId: {
      Post: byIdResolver,
    },
    client,
  });

  const selectionArgs = { 'author.id': { format: 'hex' } };
  await transport.fetchById('Post', ['post-1'], new Set(['content', 'author.id']), selectionArgs);

  expect(byIdResolver).toHaveBeenCalledWith(client);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith({
    ids: ['post-1'],
    select: ['content', 'author.id'],
    selectionArgs,
  });
});

test('throws when fetching by id with unknown entity type', async () => {
  const transport = createTRPCTransport({
    byId: {},
    client: {} as any,
  });

  await expect(
    transport.fetchById('Post', ['post-1'], new Set(['content', 'author.id'])),
  ).rejects.toThrowError("fate(trpc): No 'byId' resolver configured for entity type 'Post'.");
});

test('passes selection when fetching lists', async () => {
  const call = vi.fn(async () => ({
    items: [],
    pagination: { hasNext: false, hasPrevious: false },
  }));
  const listResolver = vi.fn(() => call);
  const client = {} as any;

  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client,
    lists: {
      'post.all': listResolver,
    },
  });

  await transport.fetchList?.('post.all', new Set(['id', 'content']), {
    filter: 'recent',
  });

  expect(listResolver).toHaveBeenCalledWith(client);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith({
    args: { filter: 'recent' },
    select: ['id', 'content'],
  });
});

test('throws when fetching lists without configured resolvers', async () => {
  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client: {} as any,
  });

  await expect(transport.fetchList?.('post.all', new Set(['id']))).rejects.toThrowError(
    'fate(trpc): No list resolvers configured; cannot call "post.all".',
  );
});

test('throws when fetching lists with missing resolver', async () => {
  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client: {} as any,
    lists: {},
  });

  await expect(transport.fetchList?.('post.all', new Set(['id']))).rejects.toThrowError(
    'fate(trpc): Missing list resolver for procedure "post.all"',
  );
});

test('omits args when none are provided for lists', async () => {
  const call = vi.fn(async () => ({
    items: [],
    pagination: { hasNext: false, hasPrevious: false },
  }));
  const listResolver = vi.fn(() => call);
  const client = {} as any;

  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client,
    lists: {
      'post.all': listResolver,
    },
  });

  await transport.fetchList?.('post.all', new Set(['id', 'content']));

  expect(listResolver).toHaveBeenCalledWith(client);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith({
    args: undefined,
    select: ['id', 'content'],
  });
});

test('passes selection when fetching queries', async () => {
  const call = vi.fn(async () => ({ id: 'user-1' }));
  const queryResolver = vi.fn(() => call);
  const client = {} as any;

  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client,
    queries: {
      viewer: queryResolver,
    },
  });

  const args = { name: { startsWith: 'A' } };
  const selectionArgs = { name: { locale: 'ja' } };
  await transport.fetchQuery?.('viewer', new Set(['id', 'name']), args, { selectionArgs });

  expect(queryResolver).toHaveBeenCalledWith(client);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith({ args, select: ['id', 'name'], selectionArgs });
});

test('throws when fetching queries without configured resolvers', async () => {
  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client: {} as any,
  });

  await expect(transport.fetchQuery?.('viewer', new Set(['id']))).rejects.toThrowError(
    'fate(trpc): No query resolvers configured; cannot call "viewer".',
  );
});

test('passes selection when invoking mutations', async () => {
  const call = vi.fn(async () => ({ id: 'post-1' }));
  const mutationResolver = vi.fn(() => call);
  const client = {} as any;

  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client,
    mutations: {
      'post.create': mutationResolver,
    },
  });

  await transport.mutate?.(
    'post.create',
    { args: { content: 'raw' }, content: 'Kiwi', id: 'post-1' },
    new Set(['id', 'content']),
    { content: { format: 'html' } },
  );

  expect(mutationResolver).toHaveBeenCalledWith(client);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith({
    args: { content: 'raw' },
    content: 'Kiwi',
    id: 'post-1',
    select: ['id', 'content'],
    selectionArgs: { content: { format: 'html' } },
  });
});

test('throws when invoking missing mutation resolver', async () => {
  const transport = createTRPCTransport({
    byId: {
      Post: vi.fn(() => vi.fn(async () => [])),
    },
    client: {} as any,
  });

  await expect(
    // @ts-expect-error Exercise the runtime error for an unregistered procedure.
    transport.mutate?.('post.create', { content: 'Kiwi' }, new Set(['id'])),
  ).rejects.toThrowError("fate(trpc): Missing mutation resolver for procedure 'post.create'.");
});

test('forwards read signals to tRPC query options without adding them to inputs', async () => {
  const signal = new AbortController().signal;
  const byId = vi.fn(async () => []);
  const list = vi.fn(async () => ({
    items: [],
    pagination: { hasNext: false, hasPrevious: false },
  }));
  const query = vi.fn(async () => null);
  const transport = createTRPCTransport({
    byId: { Post: () => byId },
    client: {} as any,
    lists: { posts: () => list },
    queries: { viewer: () => query },
  });
  await transport.fetchById('Post', ['1'], ['id'], undefined, { signal });
  await transport.fetchList!('posts', ['id'], undefined, { signal });
  await transport.fetchQuery!('viewer', ['id'], undefined, { signal });
  expect(byId).toHaveBeenCalledWith(
    { ids: ['1'], select: ['id'], selectionArgs: undefined },
    { signal },
  );
  expect(list).toHaveBeenCalledWith({ args: undefined, select: ['id'] }, { signal });
  expect(query).toHaveBeenCalledWith({ args: undefined, select: ['id'] }, { signal });
});
