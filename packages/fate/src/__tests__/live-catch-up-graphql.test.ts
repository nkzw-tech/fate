import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { clientRoot } from '../root.ts';
import { ConnectionTag, type ConnectionMetadata } from '../types.ts';
import { view } from '../view.ts';

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const request = { posts: { args: { first: 10 }, list: { items: { node: PostView } } } } as const;

const cleanups: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
  vi.useRealTimers();
});

// Streams and the import of graphql-sse settle outside the fake timers.
const waitFor = (assertion: () => void) => vi.waitFor(assertion, { interval: 5 });

/** The real graphql-sse client and a GraphQL server in its single connection mode. */
const createPostApp = async (hold: boolean | 'list' | 'read' = false, failure?: number) => {
  const operations: Array<string> = [];
  let aborted = 0;

  let reads = 0;
  let registrations = 0;
  const held = Promise.withResolvers<void>();
  const encoder = new TextEncoder();
  const posts = new Map([['1', 'Draft']]);
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const subscriptions = new Map<string, { kind: 'list' | 'record'; token: string }>();
  let offline = false;
  let tokens = 0;
  const node = (id: string) => ({ __typename: 'Post', id: `Post-${id}`, title: posts.get(id) });
  const send = (kind: 'list' | 'record', data: unknown) => {
    for (const [id, subscription] of subscriptions) {
      if (subscription.kind === kind) {
        const message = JSON.stringify({ id, payload: { data } });
        streams
          .get(subscription.token)!
          .enqueue(encoder.encode(`event: next\ndata: ${message}\n\n`));
      }
    }
  };

  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    if (offline) {
      throw new TypeError('Failed to fetch');
    }
    if (init?.method === 'PUT') {
      return new Response(`token-${++tokens}`, { status: 201 });
    }
    if (init?.method === 'DELETE') {
      return new Response(null);
    }
    const token = new Headers(init?.headers).get('x-graphql-event-stream-token')!;
    if (init?.method !== 'POST') {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streams.set(token, controller);
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    const { extensions, query } = JSON.parse(String(init.body));
    if (extensions?.operationId) {
      const kind = query.includes('fateLiveConnection') ? 'list' : 'record';
      registrations++;
      if ((hold === true || hold === kind) && registrations > 2) {
        await held.promise;
      }
      subscriptions.set(extensions.operationId, { kind, token });
      return new Response(null, { status: 202 });
    }
    reads++;
    if (failure && reads === 2) {
      return new Response('Read failed', { status: failure });
    }
    operations.push([...query.matchAll(/(nodes|posts)\(/g)].map((m) => m[1]).join(','));

    const data: Record<string, unknown> = {};
    for (const [, alias, field] of query.matchAll(/(\w+): (nodes|posts)\(/g)) {
      data[alias] =
        field === 'nodes'
          ? [node('1')]
          : {
              edges: [...posts.keys()].map((id) => ({ cursor: id, node: node(id) })),
              pageInfo: { hasNextPage: false, hasPreviousPage: false },
            };
    }
    if (hold === 'read' && reads > 1) {
      init.signal?.addEventListener('abort', () => {
        aborted++;
      });
      await held.promise;
    }
    return Response.json({ data });
  };

  const roots = { posts: clientRoot<Post, 'Post'>('Post') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createGraphQLTransport({
      fetch,
      roots: { posts: { type: 'Post' } },
      types: [{ type: 'Post' }],
      url: 'http://fate.test/graphql',
    }),
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });
  const { posts: connection } = await client.request(request);
  cleanups.push(
    client.subscribeLiveView(PostView, client.ref<Post>('Post', '1', PostView)),
    client.subscribeLiveListView(
      PostView,
      (connection as typeof connection & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag],
    ),
  );
  await waitFor(() => expect(subscriptions.size).toBe(2));

  return {
    addPost(id: string) {
      posts.set(id, `Post ${id}`);
      send('list', {
        fateLiveConnection: { node: node(id), nodeType: 'Post', type: 'appendNode' },
      });
    },
    listed: () => client.getRequestResult(request).posts.items.map(({ node }) => node.id),
    release: held.resolve,
    stats: () => ({ aborted, operations, reads, registrations, tokens }),
    /** Drops the connection, runs `change` on the server and lets graphql-sse reconnect. */
    async reconnect(change?: () => void) {
      offline = true;
      subscriptions.clear();
      for (const [token, stream] of streams) {
        streams.delete(token);
        stream.error(new TypeError('network error'));
      }
      change?.();
      await vi.advanceTimersByTimeAsync(500);
      offline = false;
      await vi.advanceTimersByTimeAsync(10_000);
      await waitFor(() => expect(subscriptions.size).toBe(2));
    },
    rename(title: string) {
      posts.set('1', title);
      send('record', { fateLiveNode: { data: node('1'), select: ['title'] } });
    },
    title: () => client.store.read('Post:1')?.title,
  };
};

test('GraphQL live views stay live after a short disconnect', async () => {
  const app = await createPostApp();
  await app.reconnect();
  app.rename('Published');
  app.addPost('2');
  await waitFor(() => expect(app.title()).toBe('Published'));
  await waitFor(() => expect(app.listed()).toEqual(['1', '2']));
});

test('a GraphQL live view catches up on a change made while it was offline', async () => {
  const app = await createPostApp();
  await app.reconnect(() => app.rename('Published'));
  await waitFor(() => expect(app.title()).toBe('Published'));
});

test('a GraphQL live list catches up on an item added while it was offline', async () => {
  const app = await createPostApp();
  await app.reconnect(() => app.addPost('2'));
  await waitFor(() => expect(app.listed()).toEqual(['1', '2']));
});

test('a transient catch-up failure retries the reads together without reopening the stream', async () => {
  const app = await createPostApp(false, 502);
  await app.reconnect(() => {
    app.addPost('2');
    app.rename('Published');
  });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(app.title()).toBe('Published');
  expect(app.listed()).toEqual(['1', '2']);
  expect(app.stats()).toMatchObject({ reads: 3, registrations: 4, tokens: 2 });
});

test('a refused catch-up read is not retried', async () => {
  const app = await createPostApp(false, 403);
  await app.reconnect();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(app.stats()).toMatchObject({ reads: 2, registrations: 4, tokens: 2 });
});

test('waits for subscription registration before catch-up', async () => {
  const app = await createPostApp(true);
  const work = app.reconnect();
  await waitFor(() => expect(app.stats().registrations).toBe(4));
  await vi.advanceTimersByTimeAsync(50);
  const during = app.stats();
  app.rename('Published');
  app.addPost('2');
  app.release();
  await work;
  await vi.advanceTimersByTimeAsync(50);

  expect(during.reads).toBe(1);
  expect(app.title()).toBe('Published');
  expect(app.listed()).toEqual(['1', '2']);
});

test('a dropped connection refreshes each subscription once', async () => {
  const app = await createPostApp();
  await app.reconnect();
  await vi.advanceTimersByTimeAsync(50);
  expect(app.stats().tokens).toBe(2);
  expect(app.stats().reads).toBe(2);
});

test('each subscription catches up when its own registration finishes', async () => {
  const app = await createPostApp('list');
  const work = app.reconnect(() => app.rename('New'));
  await waitFor(() => expect(app.title()).toBe('New'));
  expect(app.stats().operations).toEqual(['posts', 'nodes']);
  app.addPost('2');
  app.release();
  await work;
  await waitFor(() => expect(app.listed()).toEqual(['1', '2']));
  expect(app.stats().operations).toEqual(['posts', 'nodes', 'posts']);
});

test('removing a reader while registration is pending prevents its recovery', async () => {
  const app = await createPostApp(true);
  const work = app.reconnect();
  await waitFor(() => expect(app.stats().registrations).toBe(4));
  cleanups.pop()!();
  app.release();
  await work;
  await waitFor(() => expect(app.stats().operations).toEqual(['posts', 'nodes']));
});

test('live events delivered during a pending recovery win over its snapshot', async () => {
  const app = await createPostApp('read');
  await app.reconnect(() => app.addPost('2'));
  await waitFor(() => expect(app.stats().reads).toBe(2));
  app.rename('Newer');
  app.addPost('3');
  await vi.advanceTimersByTimeAsync(50);
  app.release();
  await waitFor(() => expect(app.title()).toBe('Newer'));
  await waitFor(() => expect(app.listed()).toEqual(['1', '2', '3']));
});

test('removing all readers during recovery cancels its request', async () => {
  const app = await createPostApp('read');
  await app.reconnect(() => app.addPost('2'));
  await waitFor(() => expect(app.stats().reads).toBe(2));
  cleanups.splice(0).forEach((cleanup) => cleanup());
  await vi.advanceTimersByTimeAsync(50);
  app.release();
  await vi.advanceTimersByTimeAsync(50);
  expect(app.stats().aborted).toBe(1);
  expect(app.listed()).toEqual(['1']);
});

test('a later entity update wins over an earlier list event during a shared catch-up', async () => {
  const app = await createPostApp('read');
  await app.reconnect();
  await waitFor(() => expect(app.stats().reads).toBe(2));
  app.addPost('1');
  app.rename('Newest');
  await vi.advanceTimersByTimeAsync(50);
  app.release();
  await vi.advanceTimersByTimeAsync(50);
  expect(app.title()).toBe('Newest');
});
