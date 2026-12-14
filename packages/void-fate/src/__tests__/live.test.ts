import { createClient, createHTTPTransport, mutation, view, type InferFateAPI } from '@nkzw/fate';
import { createFateServer } from '@nkzw/fate/server';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import {
  createVoidFateLive,
  defineVoidFateRoute,
  defineVoidFateLiveRoute,
  type VoidFateLiveStream,
} from '../server.ts';

const createTestStream = (publish = vi.fn(() => Promise.resolve())) =>
  ({
    connect: vi.fn(() => Promise.resolve(new Response('live'))),
    control: vi.fn(() => Promise.resolve(new Response('control'))),
    withEnv: vi.fn(() => ({ publish })),
  }) satisfies VoidFateLiveStream;

test('creates publish facades without defining a void/live stream', () => {
  expect(() => {
    createVoidFateLive();
    createVoidFateLive();
  }).not.toThrow();
});

test('does not fail requests when live publishing is unavailable', async () => {
  const stream = createTestStream(vi.fn(() => Promise.reject(new Error('unavailable'))));
  const { live, withContext } = createVoidFateLive();

  await expect(
    withContext({ env: {}, stream }, async () => {
      live.update('Post', 'post-1');
      return 'ok';
    }),
  ).resolves.toBe('ok');
});

test('publishes changed paths without broadcasting entity records', async () => {
  const publish = vi.fn(() => Promise.resolve());
  const stream = createTestStream(publish);
  const { live, withContext } = createVoidFateLive();

  await withContext({ env: {}, stream }, async () => {
    live.update('Post', 'post-1', {
      changed: ['likes'],
      data: { author: { email: 'private@example.com' }, id: 'post-1', likes: 2 },
      eventId: 'event-1',
    });
  });

  expect(publish).toHaveBeenCalledWith(
    'entity:Post:post-1',
    { changed: ['likes'], id: 'post-1' },
    { eventId: 'event-1', type: 'update' },
  );
});

test('publishes connection metadata without broadcasting node records', async () => {
  const publish = vi.fn(() => Promise.resolve());
  const stream = createTestStream(publish);
  const { live, withContext } = createVoidFateLive();

  await expect(
    withContext({ env: {}, stream }, async () => {
      live.connection('posts').insertEdgeAfter('Post', 'post-1', 'previous', {
        cursor: 'cursor',
        eventId: 'event-1',
        node: { author: { email: 'private@example.com' }, id: 'post-1' },
      });
      return 'ok';
    }),
  ).resolves.toBe('ok');
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    'connection:posts:*',
    { cursor: 'cursor', id: 'post-1', nodeType: 'Post', targetCursor: 'previous' },
    { eventId: 'event-1', type: 'insertEdgeAfter' },
  );
});

test('invalidates the connection when a node event has no ID to refetch', async () => {
  const publish = vi.fn(() => Promise.resolve());
  const stream = createTestStream(publish);
  const { live, withContext } = createVoidFateLive();

  await withContext({ env: {}, stream }, async () => {
    live.connection('posts').emit('appendNode', { node: { id: 'post-1' } });
  });

  expect(publish).toHaveBeenCalledExactlyOnceWith('connection:posts:*', {}, { type: 'invalidate' });
});

test('routes live endpoint requests to void/live', async () => {
  const connect = vi.fn(() => Promise.resolve(new Response('live')));
  const control = vi.fn(() => Promise.resolve(new Response('control')));
  const route = defineVoidFateLiveRoute({
    connect,
    control,
    withEnv: vi.fn(() => ({ publish: vi.fn(() => Promise.resolve()) })),
  });

  const response = (await route.GET({
    env: {},
    req: { raw: new Request('https://example.com/fate-live') },
  } as Parameters<typeof route.GET>[0])) as Response;

  expect(await response.text()).toBe('live');
  expect(connect).toHaveBeenCalledOnce();
  expect(control).not.toHaveBeenCalled();
});

test('bound actions retain selected result types through the Void RPC route', async () => {
  type Note = { __typename: 'Note'; body: string; id: string; title: string };
  const resolve = vi.fn(({ input }: { input: { id: string }; select: Array<string> }) => ({
    body: 'Unselected',
    id: input.id,
    title: 'Saved',
  }));
  const server = createFateServer({
    mutations: { edit: { resolve, type: 'Note' } },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('This test only executes mutations.');
      },
      registry: new Map(),
    },
  });
  type API = InferFateAPI<typeof server>;
  const route = defineVoidFateRoute(server, createVoidFateLive(), { stream: createTestStream() });
  const mutations = {
    edit: mutation<Note, { id: string }, API['mutations']['edit']['output']>('Note'),
  };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: createHTTPTransport<API>({
      fetch: async (input, init) =>
        (await route.POST({
          env: {},
          req: { raw: new Request(input, init) },
        } as Parameters<typeof route.POST>[0])) as Response,
      live: false,
      url: 'http://test.local/fate',
    }),
    types: [{ type: 'Note' }],
  });
  const response = await client.actions.edit.with(view<Note>()({ title: true }))(null, {
    input: { id: '1' },
  });
  if (!response.error) {
    expectTypeOf(response.result).toEqualTypeOf<{ id: string; title: string }>();
    // @ts-expect-error Void actions also exclude fields outside the bound selection.
    void response.result.body;
  }
  expect(response).toMatchObject({ error: undefined, result: { id: '1', title: 'Saved' } });
  expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ select: ['title'] }));
});

// A stand-in for a `void/live` stream that records every event its subscribers
// would receive. Like Void's own stream, `publish` resolves the environment itself and works outside a
// request, while `withEnv(env).publish` takes it explicitly.
const createSubscribedStream = () => {
  const received: Array<{ data: unknown; topic: string; type?: string }> = [];
  const deliver = (topic: string, data: unknown, options?: { type?: string }) => {
    received.push({ data, topic, type: options?.type });
    return Promise.resolve();
  };
  const stream: VoidFateLiveStream & { publish: typeof deliver } = {
    connect: vi.fn(() => Promise.resolve(new Response('live'))),
    control: vi.fn(() => Promise.resolve(new Response('control'))),
    publish: deliver,
    withEnv: () => ({ publish: deliver }),
  };
  return { received, stream };
};

const createLikeApp = () => {
  const { received, stream } = createSubscribedStream();
  const fateLive = createVoidFateLive();
  const server = createFateServer({
    mutations: {
      like: {
        resolve: ({ input }: { input: { id: string } }) => {
          fateLive.live.update('Post', input.id, { changed: ['likes'] });
          return { id: input.id };
        },
        type: 'Post',
      },
    },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('This test only executes mutations.');
      },
      registry: new Map(),
    },
  });
  type API = InferFateAPI<typeof server>;
  const route = defineVoidFateRoute(server, fateLive, { stream });
  const mutations = {
    like: mutation<
      { __typename: 'Post'; id: string },
      { id: string },
      API['mutations']['like']['output']
    >('Post'),
  };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: createHTTPTransport<API>({
      fetch: async (input, init) =>
        (await route.POST({
          env: {},
          req: { raw: new Request(input, init) },
        } as Parameters<typeof route.POST>[0])) as Response,
      live: false,
      url: 'http://test.local/fate',
    }),
    types: [{ type: 'Post' }],
  });
  return { client, live: fateLive.live, received };
};

test('delivers live updates published inside a fate request', async () => {
  const { client, received } = createLikeApp();

  await client.actions.like(null, { input: { id: 'post-1' } });

  expect(received).toEqual([
    { data: { changed: ['likes'], id: 'post-1' }, topic: 'entity:Post:post-1', type: 'update' },
  ]);
});

// Known bug: outside a fate request (a webhook, a cron job, a non-fate route)
// there is no async context, so the publish is dropped without an error.
test.fails('delivers live updates published outside a fate request', async () => {
  const { live, received } = createLikeApp();

  // For example, a webhook handler that records a like made elsewhere.
  live.update('Post', 'post-1', { changed: ['likes'] });
  await Promise.resolve();

  expect(received).toEqual([
    { data: { changed: ['likes'], id: 'post-1' }, topic: 'entity:Post:post-1', type: 'update' },
  ]);
});
