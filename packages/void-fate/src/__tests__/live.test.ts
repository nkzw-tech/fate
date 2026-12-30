import { createClient, createHTTPTransport, mutation, view, type InferFateAPI } from '@nkzw/fate';
import { liveConnectionTopic, createFateFetchHandler, createFateServer } from '@nkzw/fate/server';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import {
  createVoidFateLive,
  createVoidFatePublisher,
  defineVoidFateRoute,
  defineVoidFateLiveRoute,
  type VoidFateLiveStream,
} from '../server.ts';

// Like Void's own live stream, `publish` resolves the environment itself and
// works outside a request, while `withEnv(env).publish` takes it explicitly.
const createTestStream = (publish = vi.fn(() => Promise.resolve())) =>
  ({
    connect: vi.fn(() => Promise.resolve(new Response('live'))),
    control: vi.fn(() => Promise.resolve(new Response('control'))),
    publish,
    withEnv: vi.fn((_env: unknown) => ({ publish })),
  }) satisfies VoidFateLiveStream & { publish: typeof publish };

test('creates publish facades without defining a void/live stream', () => {
  expect(() => {
    createVoidFateLive();
    createVoidFateLive();
  }).not.toThrow();
});

test.each(['throw', 'reject'])(
  'does not fail requests when stream publishers %s',
  async (failure) => {
    const stream = createTestStream(
      vi.fn(() => {
        const error = new Error('unavailable');
        if (failure === 'throw') {
          throw error;
        }
        return Promise.reject(error);
      }),
    );
    const { live, withContext } = createVoidFateLive();

    await expect(
      withContext({ env: {}, stream }, async () => {
        live.update('Post', 'post-1');
        return 'ok';
      }),
    ).resolves.toBe('ok');
  },
);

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

test('publishes a scoped row hint without the record', async () => {
  const publish = vi.fn(() => Promise.resolve());
  const publisher = createVoidFatePublisher({ publish });
  await publisher
    .connection('User.threads', { id: 'ada' })
    .updateNode('Thread', '1', { changed: ['title'] });
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    liveConnectionTopic('User.threads', { id: 'ada' }),
    { changed: ['title'], id: '1', nodeType: 'Thread' },
    { type: 'updateNode' },
  );
});

test('broadcasts only an invalidation for an unscoped row update', async () => {
  const publish = vi.fn(() => Promise.resolve());
  await createVoidFatePublisher({ publish })
    .connection('User.threads')
    .updateNode('Thread', 'private', { changed: ['title'] });
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    'connection:User.threads:*',
    {},
    { type: 'invalidate' },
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

const createLikeApp = (useRoute = true) => {
  const publish = vi.fn(() => Promise.resolve());
  const stream = createTestStream(publish);
  const fateLive = createVoidFateLive();
  const server = createFateServer({
    live: fateLive.live,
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
  const handle = useRoute
    ? async (raw: Request) =>
        (await route.POST({ env: {}, req: { raw } } as Parameters<
          typeof route.POST
        >[0])) as Response
    : createFateFetchHandler(server);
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
      fetch: (input, init) => handle(new Request(input, init)),
      live: false,
      url: 'http://test.local/fate',
    }),
    types: [{ type: 'Post' }],
  });
  return { client, live: fateLive.live, publish, stream };
};

test('delivers live updates published inside a fate request', async () => {
  const { client, publish, stream } = createLikeApp();

  await client.actions.like(null, { input: { id: 'post-1' } });
  expect(stream.withEnv).toHaveBeenCalledOnce();

  expect(publish).toHaveBeenCalledExactlyOnceWith(
    'entity:Post:post-1',
    { changed: ['likes'], id: 'post-1' },
    { type: 'update' },
  );
});

test('delivers live updates published outside a fate request', async () => {
  const stream = createTestStream();
  const publisher = createVoidFatePublisher(stream);
  // @ts-expect-error The request-scoped API cannot configure a standalone publisher.
  createVoidFateLive({ stream });
  await publisher.update('Post', 'post-1', { changed: ['likes'] });
  expect(stream.withEnv).not.toHaveBeenCalled();
  expect(stream.publish).toHaveBeenCalledExactlyOnceWith(
    'entity:Post:post-1',
    { changed: ['likes'], id: 'post-1' },
    { type: 'update' },
  );
});

test('background publishers can await delivery and handle failures', async () => {
  const delivery = Promise.withResolvers<void>();
  const stream = createTestStream(vi.fn(() => delivery.promise));
  const publisher = createVoidFatePublisher(stream.withEnv({}));
  const pending = publisher.connection('posts').appendNode('Post', '1');
  expectTypeOf(pending).toEqualTypeOf<Promise<void>>();
  expect(stream.publish).toHaveBeenCalledWith(
    'connection:posts:*',
    { id: '1', nodeType: 'Post' },
    { type: 'appendNode' },
  );
  delivery.reject(new Error('unavailable'));
  await expect(pending).rejects.toThrow('unavailable');
});

test('a synchronous Void environment error rejects the publish promise', async () => {
  const publisher = createVoidFatePublisher({
    publish() {
      throw new Error('missing environment');
    },
  });
  await expect(publisher.delete('Post', '1')).rejects.toThrow('missing environment');
});

test('missing route context is reported once without failing the mutation', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { client, live, publish } = createLikeApp(false);
    const response = await client.actions.like(null, { input: { id: 'post-1' } });
    expect(response.error).toBeUndefined();
    live.delete('Post', '1');
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('createVoidFatePublisher'),
    );
    expect(publish).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});

test('the Void RPC route checks the whole selection batch before resolving it', async () => {
  const resolve = vi.fn(() => ({ id: '1' }));
  const server = createFateServer({
    complexity: { complexity: 2 },
    queries: { viewer: { resolve, type: 'User' } },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('No sources');
      },
      registry: new Map(),
    },
  });
  const route = defineVoidFateRoute(server, createVoidFateLive(), { stream: createTestStream() });
  const query = (select: Array<string>) =>
    route.POST({
      env: {},
      req: {
        raw: new Request('https://example.com/fate', {
          body: JSON.stringify({
            operations: [{ id: 'q', kind: 'query', name: 'viewer', select }],
            version: 4,
          }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      },
    } as Parameters<typeof route.POST>[0]) as Promise<Response>;
  expect((await query(['id', 'name'])).status).toBe(400);
  expect(resolve).not.toHaveBeenCalled();
  expect((await query(['id'])).status).toBe(200);
  expect(resolve).toHaveBeenCalledOnce();
});

test('owner invalidations send no node or filter data from routes and jobs', async () => {
  const stream = createTestStream();
  const { live, withContext } = createVoidFateLive();
  await withContext({ env: {}, stream }, async () => {
    live.invalidateOwner('Post.comments', '1:2', { eventId: 'one' });
  });
  const publisher = createVoidFatePublisher(stream);
  const delivery = publisher.invalidateOwner('Post.comments', '1:2', { eventId: 'two' });
  expectTypeOf(delivery).toEqualTypeOf<Promise<void>>();
  await delivery;
  expect(stream.publish.mock.calls).toEqual(
    ['one', 'two'].map((eventId) => [
      'owner:Post.comments:1%3A2',
      {},
      { eventId, type: 'invalidate' },
    ]),
  );
});
