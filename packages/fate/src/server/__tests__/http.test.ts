import { DatabaseSync } from 'node:sqlite';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, test } from 'vite-plus/test';
import { z } from 'zod';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { FateRequestError } from '../../protocol.ts';
import type { AnyRecord } from '../../types.ts';
import { dataView, list } from '../dataView.ts';
import type { DataView } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createSourceRegistry, type SourceByIdsHandler } from '../executor.ts';
import { createFateFetchHandler, createFateServer, createHonoFateHandler } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

type Post = {
  __typename: 'Post';
  id: string;
  likes: number;
  title: string;
};

type User = {
  __typename: 'User';
  id: string;
  name: string;
};

type TestContext = {
  request: Request;
  user: User;
};

const postView = dataView<Post>('Post')({
  id: true,
  likes: true,
  title: true,
});

const userView = dataView<User>('User')({
  id: true,
  name: true,
});

const posts: Array<Post> = [
  { __typename: 'Post', id: '1', likes: 0, title: 'One' },
  { __typename: 'Post', id: '2', likes: 1, title: 'Two' },
];

const postSource: SourceDefinition<Post> = {
  id: 'id',
  view: postView,
};

const userSource: SourceDefinition<User> = {
  id: 'id',
  view: userView,
};

test('native root lists sharing a view use their own ordering', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE Post (id TEXT PRIMARY KEY, rank INTEGER);
    INSERT INTO Post VALUES ('a', 2), ('b', 1), ('c', 3);
  `);
  try {
    const db = drizzle(async (sql, params) => {
      const statement = sqlite.prepare(sql);
      statement.setReturnArrays(true);
      return { rows: statement.all(...params) };
    });
    const post = sqliteTable('Post', { id: text('id').primaryKey(), rank: integer('rank') });
    const view = dataView<{ id: string; rank: number }>('Post')({ id: true, rank: true });
    const roots = {
      ascending: list(view, { orderBy: { rank: 'asc' } }),
      byId: list(view),
      descending: list(view, { orderBy: { rank: 'desc' } }),
    };
    const sources = createDrizzleSourceAdapter({ db, schema: { post }, views: roots });
    const server = createFateServer({ roots, sources });
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: Object.keys(roots).map((name) => ({
            id: name,
            kind: 'list',
            name,
            select: ['id'],
          })),
          version: 4,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );

    expect(await response.json()).toMatchObject({
      results: [
        { data: { items: ['b', 'a', 'c'].map((id) => ({ node: { id } })) }, id: 'ascending' },
        { data: { items: ['a', 'b', 'c'].map((id) => ({ node: { id } })) }, id: 'byId' },
        { data: { items: ['c', 'a', 'b'].map((id) => ({ node: { id } })) }, id: 'descending' },
      ],
    });
  } finally {
    sqlite.close();
  }
});

const createServer = (
  options: {
    liveMaxQueueSize?: number;
    maxPageSize?: number;
    onError?: (error: unknown) => void;
    postByIds?: SourceByIdsHandler<TestContext, unknown, Post>;
  } = {},
) => {
  const live = createLiveEventBus();
  const registry = createSourceRegistry<TestContext>([
    [
      postSource,
      {
        byIds:
          options.postByIds ?? (async ({ ids }) => posts.filter((post) => ids.includes(post.id))),
        connection: async ({ take }) => posts.slice(0, take),
      },
    ],
    [
      userSource,
      {
        byIds: async ({ ids }) =>
          ids.includes('u1') ? [{ __typename: 'User', id: 'u1', name: 'Ada' }] : [],
      },
    ],
  ]);
  const sourcesByType = new Map<string, SourceDefinition<AnyRecord>>([
    ['Post', postSource],
    ['User', userSource],
  ]);
  const sources = {
    getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) => {
      if ('view' in target && 'id' in target) {
        return target;
      }
      return sourcesByType.get(target.typeName)! as SourceDefinition<Item>;
    },
    registry,
  };

  const fate = createFateServer({
    context: ({ request }) => ({
      request,
      user: { __typename: 'User' as const, id: 'u1', name: 'Ada' },
    }),
    live:
      options.liveMaxQueueSize == null
        ? live
        : { bus: live, maxQueueSize: options.liveMaxQueueSize },
    maxPageSize: options.maxPageSize,
    mutations: {
      'post.explode': {
        resolve: () => {
          throw new Error('database password leaked');
        },
        type: 'Post',
      },
      'post.like': {
        resolve: async ({ input, select }: { input: { id: string }; select: Array<string> }) => {
          const id = (input as { id: string }).id;
          const post = posts.find((entry) => entry.id === id);
          if (!post) {
            throw new Error('Post not found.');
          }
          post.likes += 1;
          expect(select).toContain('likes');
          return post;
        },
        type: 'Post',
      },
      'post.requireUser': {
        resolve: () => {
          throw new FateRequestError('UNAUTHORIZED', 'You must be logged in.');
        },
        type: 'Post',
      },
      'post.validate': {
        input: z.object({
          id: z.string(),
        }),
        resolve: ({ input }: { input: { id: string } }) =>
          posts.find((post) => post.id === input.id),
        type: 'Post',
      },
    },
    onError: options.onError,
    queries: {
      viewer: {
        resolve: ({ ctx }: { ctx: unknown }) => (ctx as TestContext).user,
      },
    },
    roots: {
      posts: list(postView),
      viewer: userView,
    },
    sources,
  });

  return { fate, live };
};

const postJSON = (url: string, body: unknown) =>
  new Request(url, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });

test('handles native batched operations', async () => {
  const { fate } = createServer();
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        {
          id: '1',
          ids: ['1'],
          kind: 'byId',
          select: ['id', 'title'],
          type: 'Post',
        },
        {
          args: { first: 1 },
          id: '2',
          kind: 'list',
          name: 'posts',
          select: ['id', 'title'],
        },
        {
          id: '3',
          kind: 'query',
          name: 'viewer',
          select: ['id', 'name'],
        },
        {
          id: '4',
          input: { id: '1' },
          kind: 'mutation',
          name: 'post.like',
          select: ['id', 'likes'],
        },
      ],
      version: 4,
    }),
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    results: [
      { data: [{ id: '1', title: 'One' }], id: '1', ok: true },
      {
        data: {
          items: [{ cursor: '1', node: { id: '1', title: 'One' } }],
          pagination: { hasNext: true, hasPrevious: false, nextCursor: '1' },
        },
        id: '2',
        ok: true,
      },
      { data: { id: 'u1', name: 'Ada' }, id: '3', ok: true },
      { data: { id: '1', likes: 1 }, id: '4', ok: true },
    ],
    version: 4,
  });
});

test('keeps the richest source for native by-id operations when a type has nested views', async () => {
  type NestedPost = Post & { related?: NestedPost | null };

  const summaryPostView = dataView<NestedPost>('Post')({
    id: true,
    title: true,
  });
  const fullPostView = dataView<NestedPost>('Post')({
    id: true,
    likes: true,
    related: summaryPostView,
    title: true,
  });
  const fullPostSource: SourceDefinition<NestedPost> = {
    id: 'id',
    relations: {
      related: {
        foreignKey: 'id',
        kind: 'one',
        localKey: 'relatedId',
        source: () => summaryPostSource,
      },
    },
    view: fullPostView,
  };
  const summaryPostSource: SourceDefinition<NestedPost> = {
    id: 'id',
    view: summaryPostView,
  };
  const registry = createSourceRegistry([
    [
      fullPostSource,
      {
        byIds: async ({ ids }) => posts.filter((post) => ids.includes(post.id)),
      },
    ],
    [
      summaryPostSource,
      {
        byIds: async () => {
          throw new Error('Summary source should not handle root by-id requests.');
        },
      },
    ],
  ]);
  const sourcesByView = new Map<DataView<AnyRecord>, SourceDefinition<AnyRecord>>([
    [fullPostView as DataView<AnyRecord>, fullPostSource as SourceDefinition<AnyRecord>],
    [summaryPostView as DataView<AnyRecord>, summaryPostSource as SourceDefinition<AnyRecord>],
  ]);
  const fate = createFateServer({
    roots: {
      posts: list(fullPostView),
    },
    sources: {
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) => {
        if ('view' in target && 'id' in target) {
          return target;
        }
        return (sourcesByView.get(target as DataView<AnyRecord>) ??
          fullPostSource) as SourceDefinition<Item>;
      },
      registry,
    },
  });

  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        {
          id: 'post',
          ids: ['1'],
          kind: 'byId',
          select: ['id', 'title'],
          type: 'Post',
        },
      ],
      version: 4,
    }),
  );

  await expect(response.json()).resolves.toMatchObject({
    results: [{ data: [{ id: '1', title: 'One' }], id: 'post', ok: true }],
    version: 4,
  });
});

test('returns per-operation protocol errors', async () => {
  const { fate } = createServer();
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        {
          id: 'missing',
          kind: 'query',
          name: 'missing',
          select: [],
        },
      ],
      version: 4,
    }),
  );

  await expect(response.json()).resolves.toMatchObject({
    results: [
      {
        error: {
          code: 'NOT_FOUND',
          message: "No query registered for 'missing'.",
        },
        id: 'missing',
        ok: false,
      },
    ],
    version: 4,
  });
});

test('maps native mutation validation errors to protocol validation errors', async () => {
  const { fate } = createServer();
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        {
          id: 'invalid-input',
          input: { id: 1 },
          kind: 'mutation',
          name: 'post.validate',
          select: ['id'],
        },
      ],
      version: 4,
    }),
  );

  await expect(response.json()).resolves.toMatchObject({
    results: [
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Validation failed.',
        },
        id: 'invalid-input',
        ok: false,
      },
    ],
    version: 4,
  });
});

test('mutations only receive the successful output of their declared schema', async () => {
  // Standard Schema failures can themselves be the issues array (ArkType).
  const issues = [{ message: 'private detail' }];
  const failure = Object.assign(issues, { issues });
  const writes: Array<unknown> = [];
  const save = {
    resolve: ({ input }: { input: unknown }) => {
      writes.push(input);
      return { id: '1' };
    },
    type: 'Post',
  };
  const mutations = {
    arrayFailure: {
      ...save,
      input: {
        '~standard': { validate: async () => failure },
        parse: () => 'ignored',
      },
    },
    invalidResult: { ...save, input: { '~standard': { validate: () => ({}) } } },
    invalidSchema: { ...save, input: {} },
    parse: { ...save, input: { parse: async () => 'parsed' } },
    rejection: { ...save, input: { parse: () => Promise.reject(new Error('private detail')) } },
    standardRejection: {
      ...save,
      input: {
        '~standard': {
          validate: async () => {
            throw new Error('private detail');
          },
        },
      },
    },
    transform: { ...save, input: z.string().transform(async (value) => value.trim()) },
    undefined: {
      ...save,
      input: { '~standard': { validate: () => ({ issues: undefined, value: undefined }) } },
    },
  };
  const fate = createFateServer({
    mutations,
    roots: {},
    sources: { getSource: singleSource(postSource), registry: new Map() },
  });
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: Object.keys(mutations).map((name) => ({
        id: name,
        input: ' raw ',
        kind: 'mutation',
        name,
        select: ['id'],
      })),
      version: 4,
    }),
  );
  const invalid = { code: 'VALIDATION_ERROR', message: 'Validation failed.' };
  const malformed = { code: 'INTERNAL_ERROR', message: 'Internal server error.' };
  expect(await response.json()).toEqual({
    results: [
      { error: invalid, id: 'arrayFailure', ok: false },
      { error: malformed, id: 'invalidResult', ok: false },
      { error: malformed, id: 'invalidSchema', ok: false },
      { data: { id: '1' }, id: 'parse', ok: true },
      { error: invalid, id: 'rejection', ok: false },
      { error: invalid, id: 'standardRejection', ok: false },
      { data: { id: '1' }, id: 'transform', ok: true },
      { data: { id: '1' }, id: 'undefined', ok: true },
    ],
    version: 4,
  });
  expect(writes).toHaveLength(3);
  expect(writes).toEqual(expect.arrayContaining(['parsed', 'raw', undefined]));
});

test('preserves explicit native operation protocol errors', async () => {
  const { fate } = createServer();
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        {
          id: 'require-user',
          input: {},
          kind: 'mutation',
          name: 'post.requireUser',
          select: ['id'],
        },
      ],
      version: 4,
    }),
  );

  await expect(response.json()).resolves.toMatchObject({
    results: [
      {
        error: {
          code: 'UNAUTHORIZED',
          message: 'You must be logged in.',
        },
        id: 'require-user',
        ok: false,
      },
    ],
    version: 4,
  });
});

test('sanitizes unexpected native operation errors', async () => {
  const { fate } = createServer();
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        {
          id: 'explode',
          input: {},
          kind: 'mutation',
          name: 'post.explode',
          select: ['id'],
        },
      ],
      version: 4,
    }),
  );

  await expect(response.json()).resolves.toMatchObject({
    results: [
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error.',
        },
        id: 'explode',
        ok: false,
      },
    ],
    version: 4,
  });
});

test('rejects invalid native protocol operations before execution', async () => {
  const { fate } = createServer();
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        {
          id: 'invalid',
          kind: 'unknown',
          name: 'post.like',
          select: ['id'],
        },
      ],
      version: 4,
    }),
  );

  expect(response.status).toBe(400);
  await expect(response.json()).resolves.toMatchObject({
    results: [
      {
        error: {
          code: 'BAD_REQUEST',
          message: 'Invalid fate protocol operation.',
        },
        id: 'request',
        ok: false,
      },
    ],
    version: 4,
  });
});

test('rejects invalid native live requests before streaming', async () => {
  const { fate } = createServer();
  const response = await fate.handleLiveRequest(
    postJSON('http://local/fate/live', {
      id: '1',
      select: [1],
      type: 'Post',
      version: 4,
    }),
  );

  expect(response.status).toBe(400);
  await expect(response.json()).resolves.toMatchObject({
    results: [
      {
        error: {
          code: 'BAD_REQUEST',
          message: 'Invalid fate live request.',
        },
        id: 'live',
        ok: false,
      },
    ],
    version: 4,
  });
});

test('streams live updates over SSE', async () => {
  const { fate, live } = createServer();
  const { control, reader } = await openLiveStream(fate);
  await expect(
    control([
      {
        entityId: '1',
        id: 'sub-1',
        kind: 'subscribe',
        select: ['id', 'title'],
        type: 'Post',
      },
    ]),
  ).resolves.toHaveProperty('status', 200);

  live.update('Post', '1', { eventId: 'evt-1' });
  const { value } = await reader.read();
  const chunk = new TextDecoder().decode(value);

  expect(chunk).toContain('id: evt-1');
  expect(chunk).toContain('event: next');
  expect(chunk).toContain('"id":"sub-1"');
  expect(chunk).toContain('"event":{"data":{"id":"1","title":"One"}}');
  await reader.cancel();
});

test('live frames reset the stream ID when an update has no usable replay position', async () => {
  const errors: Array<unknown> = [];
  const { fate, live } = createServer({
    onError: (error) => {
      errors.push(error);
    },
  });
  const { control, reader } = await openLiveStream(fate);
  try {
    await control([
      { entityId: '1', id: 'post', kind: 'subscribe', select: ['id'], type: 'Post' },
      { id: 'list', kind: 'subscribeConnection', procedure: 'posts', select: ['id'], type: 'Post' },
    ]);
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    live.update('Post', '1', { eventId: 'opaque: 42' });
    expect(await read()).toMatch(/^id: opaque: 42\nevent: next\n/);
    live.connection('posts').invalidate();
    expect(await read()).toMatch(/^id:\nevent: connection\n/);
    for (const eventId of ['a\nb', 'a\rb', 'a\0b']) {
      live.update('Post', '1', { eventId });
      expect(await read()).toMatch(/^id:\nevent: next\ndata: [^\n]+\n\n$/);
      live.connection('posts').invalidate({ eventId });
      expect(await read()).toMatch(/^id:\nevent: connection\ndata: [^\n]+\n\n$/);
    }
    expect(errors).toEqual(
      Array.from({ length: 6 }, () => new Error('fate: Invalid live event ID.')),
    );
  } finally {
    await reader.cancel();
  }
});

test('refetches supplied live update data for the subscription selection', async () => {
  const { fate, live } = createServer();
  const { control, reader } = await openLiveStream(fate);
  await control([
    {
      entityId: '1',
      id: 'sub-1',
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    },
  ]);

  live.update('Post', '1', {
    data: { __typename: 'Post', id: '1', likes: 99, title: 'One from event' },
    eventId: 'evt-1',
  });
  const first = new TextDecoder().decode((await reader.read()).value);

  expect(first).toContain('"event":{"data":{"id":"1","title":"One"}}');
  expect(first).not.toContain('likes');
  expect(first).not.toContain('__typename');

  live.update('Post', '1', {
    data: { id: '1', likes: 100 },
    eventId: 'evt-2',
  });
  const second = new TextDecoder().decode((await reader.read()).value);

  expect(second).toContain('"event":{"data":{"id":"1","title":"One"}}');
  expect(second).not.toContain('likes');
  await reader.cancel();
});

test('live updates with changed paths fetch only intersecting selections', async () => {
  const selectedPaths: Array<Array<string>> = [];
  const { fate, live } = createServer({
    postByIds: async ({ ids, plan }) => {
      selectedPaths.push([...plan.selectedPaths]);
      return posts.filter((post) => ids.includes(post.id));
    },
  });
  const { control, reader } = await openLiveStream(fate);
  await control([
    {
      entityId: '1',
      id: 'sub-title',
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    },
    {
      entityId: '1',
      id: 'sub-likes',
      kind: 'subscribe',
      select: ['id', 'title', 'likes'],
      type: 'Post',
    },
  ]);

  live.update('Post', '1', { changed: ['likes'], eventId: 'evt-1' });
  const chunk = new TextDecoder().decode((await reader.read()).value);

  expect(chunk).toContain('"id":"sub-likes"');
  expect(chunk).toContain('"event":{"data":{"id":"1","likes":1},"select":["likes","id"]}');
  expect(chunk).not.toContain('"id":"sub-title"');
  expect(chunk).not.toContain('"title":"One"');
  expect(selectedPaths.at(-1)?.sort()).toEqual(['id', 'likes']);
  await reader.cancel();
});

test('sends queued live errors to the affected subscription', async () => {
  const { fate, live } = createServer({
    postByIds: async () => {
      throw new Error('Database unavailable.');
    },
  });
  const { control, reader } = await openLiveStream(fate);
  await control([
    {
      entityId: '1',
      id: 'sub-1',
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    },
  ]);

  live.update('Post', '1', { eventId: 'evt-error' });
  const chunk = new TextDecoder().decode((await reader.read()).value);

  expect(chunk).toContain('event: error');
  expect(chunk).toContain('"id":"sub-1"');
  expect(chunk).not.toContain('"id":"live"');
  await reader.cancel();
});

test('routes live updates only to matching subscriptions on one SSE stream', async () => {
  const { fate, live } = createServer();
  const { control, reader } = await openLiveStream(fate);

  await control([
    {
      entityId: '1',
      id: 'sub-1',
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    },
    {
      entityId: '2',
      id: 'sub-2',
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    },
  ]);

  live.update('Post', '2', { eventId: 'evt-2' });
  const { value } = await reader.read();
  const chunk = new TextDecoder().decode(value);

  expect(chunk).toContain('"id":"sub-2"');
  expect(chunk).toContain('"event":{"data":{"id":"2","title":"Two"}}');
  expect(chunk).not.toContain('"id":"sub-1"');
  await reader.cancel();
});

test('skips queued live events for replaced subscriptions', async () => {
  const { fate, live } = createServer();
  const { control, reader } = await openLiveStream(fate);

  await control([
    {
      entityId: '1',
      id: 'sub-1',
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    },
  ]);

  live.update('Post', '1', { eventId: 'evt-old' });

  await control([
    {
      entityId: '2',
      id: 'sub-1',
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    },
  ]);

  live.update('Post', '2', { eventId: 'evt-new' });
  const chunk = new TextDecoder().decode((await reader.read()).value);

  expect(chunk).toContain('id: evt-new');
  expect(chunk).toContain('"event":{"data":{"id":"2","title":"Two"}}');
  expect(chunk).not.toContain('evt-old');
  expect(chunk).not.toContain('"title":"One"');
  await reader.cancel();
});

test('closes live entity streams when the queued event limit is exceeded', async () => {
  const { fate, live } = createServer({ liveMaxQueueSize: 1 });
  const { control, reader } = await openLiveStream(fate);

  await expect(
    control([
      {
        entityId: '1',
        id: 'sub-1',
        kind: 'subscribe',
        select: ['id', 'title'],
        type: 'Post',
      },
    ]),
  ).resolves.toHaveProperty('status', 200);

  live.update('Post', '1', { eventId: 'evt-1' });
  live.update('Post', '1', { eventId: 'evt-2' });

  await expect(
    control([
      {
        entityId: '1',
        id: 'sub-2',
        kind: 'subscribe',
        select: ['id', 'title'],
        type: 'Post',
      },
    ]),
  ).resolves.toHaveProperty('status', 404);

  await reader.cancel();
});

test('closes live connection streams when the queued event limit is exceeded', async () => {
  const { fate, live } = createServer({ liveMaxQueueSize: 1 });
  const { control, reader } = await openLiveStream(fate);

  await expect(
    control([
      {
        args: { categoryId: 'fruit' },
        id: 'sub-1',
        kind: 'subscribeConnection',
        procedure: 'posts',
        select: ['id', 'title'],
        type: 'Post',
      },
    ]),
  ).resolves.toHaveProperty('status', 200);

  live.connection('posts', { categoryId: 'fruit' }).appendEdge('Post', '1');
  live.connection('posts', { categoryId: 'fruit' }).appendEdge('Post', '2');

  await expect(
    control([
      {
        args: { categoryId: 'fruit' },
        id: 'sub-2',
        kind: 'subscribeConnection',
        procedure: 'posts',
        select: ['id', 'title'],
        type: 'Post',
      },
    ]),
  ).resolves.toHaveProperty('status', 404);

  await reader.cancel();
});

test('streams live connection events over SSE', async () => {
  const { fate, live } = createServer();
  const { control, reader } = await openLiveStream(fate);

  await expect(
    control([
      {
        args: { categoryId: 'fruit' },
        id: 'sub-1',
        kind: 'subscribeConnection',
        procedure: 'posts',
        select: ['id', 'title'],
        type: 'Post',
      },
    ]),
  ).resolves.toHaveProperty('status', 200);

  live.connection('posts', { categoryId: 'fruit' }).appendEdge('Post', '1', {
    cursor: 'cursor-1',
    eventId: 'evt-1',
  });
  const { value } = await reader.read();
  const chunk = new TextDecoder().decode(value);

  expect(chunk).toContain('id: evt-1');
  expect(chunk).toContain('event: connection');
  expect(chunk).toContain('"id":"sub-1"');
  expect(chunk).toContain(
    '"event":{"edge":{"cursor":"cursor-1","node":{"id":"1","title":"One"}},"nodeType":"Post","type":"appendEdge"}',
  );
  await reader.cancel();
});

test('controls live subscriptions when adapter execution context is unavailable', async () => {
  const { fate } = createServer();
  const adapterContext = Object.defineProperty({}, 'executionCtx', {
    get() {
      throw new Error('This context has no ExecutionContext');
    },
  });
  const { control, reader } = await openLiveStream(fate);

  await expect(
    control(
      [
        {
          args: { categoryId: 'fruit' },
          id: 'sub-1',
          kind: 'subscribeConnection',
          procedure: 'posts',
          select: ['id', 'title'],
          type: 'Post',
        },
      ],
      adapterContext,
    ),
  ).resolves.toHaveProperty('status', 200);

  await reader.cancel();
});

test('refetches supplied live connection nodes for the subscription selection', async () => {
  const { fate, live } = createServer();
  const { control, reader } = await openLiveStream(fate);

  await control([
    {
      args: { categoryId: 'fruit' },
      id: 'sub-1',
      kind: 'subscribeConnection',
      procedure: 'posts',
      select: ['id', 'title'],
      type: 'Post',
    },
  ]);

  live.connection('posts', { categoryId: 'fruit' }).appendEdge('Post', '1', {
    cursor: 'cursor-1',
    eventId: 'evt-1',
    node: { __typename: 'Post', id: '1', likes: 99, title: 'One from event' },
  });
  const first = new TextDecoder().decode((await reader.read()).value);

  expect(first).toContain('"node":{"id":"1","title":"One"}');
  expect(first).not.toContain('likes');
  expect(first).not.toContain('__typename');

  live.connection('posts', { categoryId: 'fruit' }).appendEdge('Post', '1', {
    cursor: 'cursor-2',
    eventId: 'evt-2',
    node: { id: '1', likes: 100 },
  });
  const second = new TextDecoder().decode((await reader.read()).value);

  expect(second).toContain('"node":{"id":"1","title":"One"}');
  expect(second).not.toContain('likes');
  await reader.cancel();
});

test('creates fetch and Hono-compatible handlers', async () => {
  const { fate } = createServer();
  const fetchHandler = createFateFetchHandler(fate);
  const honoHandler = createHonoFateHandler(fate);
  const request = postJSON('http://local/fate', {
    operations: [{ id: '1', ids: ['1'], kind: 'byId', select: ['id'], type: 'Post' }],
    version: 4,
  });

  await expect(fetchHandler(request.clone() as Request)).resolves.toHaveProperty('status', 200);
  await expect(honoHandler({ req: { raw: request.clone() as Request } })).resolves.toHaveProperty(
    'status',
    200,
  );
});

test('exposes a manifest for code generation', () => {
  const { fate } = createServer();

  expect(fate.manifest).toEqual({
    lists: { posts: { type: 'Post' } },
    live: { Post: true, User: true },
    liveConnections: true,
    mutations: {
      'post.explode': { type: 'Post' },
      'post.like': { type: 'Post' },
      'post.requireUser': { type: 'Post' },
      'post.validate': { type: 'Post' },
    },
    queries: { viewer: { type: 'User' } },
    types: { Post: true, User: true },
  });
});

test('registers self-referential data views and resolves finite recursive selections', async () => {
  type Category = { id: string; parent?: Category | null };
  const categoryView: DataView<Category> = dataView<Category>('Category')({
    id: true,
    get parent() {
      return categoryView;
    },
  });
  const categorySource: SourceDefinition<Category> = { id: 'id', view: categoryView };
  categorySource.relations = {
    parent: { foreignKey: 'id', kind: 'one', localKey: 'parentId', source: categorySource },
  };
  const fate = createFateServer({
    roots: { categories: list(categoryView) },
    sources: {
      getSource: singleSource(categorySource),
      registry: createSourceRegistry([
        [
          categorySource,
          { byIds: async () => [{ id: 'child', parent: { id: 'parent', parent: null } }] },
        ],
      ]),
    },
  });
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [
        { id: 'q', ids: ['child'], kind: 'byId', select: ['parent.parent.id'], type: 'Category' },
      ],
      version: 4,
    }),
  );
  expect(await response.json()).toMatchObject({
    results: [{ data: [{ id: 'child', parent: { id: 'parent', parent: null } }], ok: true }],
  });
});

test('registers mutually recursive data views through shared roots', async () => {
  const author: DataView<AnyRecord> = dataView<AnyRecord>('Author')({
    id: true,
    get posts() {
      return post;
    },
  });
  const post: DataView<AnyRecord> = dataView<AnyRecord>('Post')({ author, id: true });
  const authorSource: SourceDefinition = { id: 'id', view: author };
  const postSource: SourceDefinition = { id: 'id', view: post };
  const sources = new Map([
    [author.fields, authorSource],
    [post.fields, postSource],
  ]);
  const fate = createFateServer({
    roots: { authors: list(author), posts: list(post) },
    sources: {
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) =>
        ('view' in target ? target : sources.get(target.fields)!) as SourceDefinition<Item>,
      registry: createSourceRegistry([]),
    },
  });
  expect(fate.manifest.types).toEqual({ Author: true, Post: true });
});

test('a native page limit caps both directions and the default', async () => {
  const { fate } = createServer({ maxPageSize: 1 });
  const response = await fate.handleRequest(
    postJSON('http://local/fate', {
      operations: [{ first: 2 }, { last: 2 }, {}, { first: 1 }].map((args, i) => ({
        args,
        id: String(i),
        kind: 'list',
        name: 'posts',
        select: ['id'],
      })),
      version: 4,
    }),
  );
  const page = {
    data: { items: [{ node: { id: '1' } }], pagination: { hasNext: true } },
    ok: true,
  };
  const backward = {
    data: {
      items: [{ node: { id: '2' } }],
      pagination: { hasPrevious: true, previousCursor: '2' },
    },
    ok: true,
  };
  expect(await response.json()).toMatchObject({ results: [page, backward, page, page] });
  expect(() => createServer({ maxPageSize: 0 })).toThrow('maxPageSize');
});
