import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { view } from '../view.ts';

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ title: true });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** The real graphql-sse client and a GraphQL server in its single connection mode. */
const createPostApp = ({ refused = false } = {}) => {
  const encoder = new TextEncoder();
  const subscriptions = new Set<string>();
  let failedHeaders = 0;
  let offline = false;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let subscribes = 0;
  const send = (event: 'complete' | 'next', id: string, payload?: unknown) =>
    stream!.enqueue(
      encoder.encode(`event: ${event}\ndata: ${JSON.stringify({ id, payload })}\n\n`),
    );
  const complete = (id: string) => {
    subscriptions.delete(id);
    send('complete', id);
  };

  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    if (offline) {
      throw new TypeError('Failed to fetch');
    }
    switch (init?.method) {
      case 'PUT':
        return new Response('token', { status: 201 });
      case 'POST': {
        const { extensions, query } = JSON.parse(String(init.body));
        if (!extensions?.operationId) {
          const alias = /(\w+): nodes\(/.exec(query)![1];
          return Response.json({
            data: { [alias]: [{ __typename: 'Post', id: 'Post-1', title: 'Recovered' }] },
          });
        }
        const id: string = extensions.operationId;
        subscribes++;
        subscriptions.add(id);
        if (refused) {
          send('next', id, {
            errors: [{ extensions: { code: 'FORBIDDEN' }, message: 'Refused.' }],
          });
          complete(id);
        }
        return new Response(null, { status: 202 });
      }
      case 'DELETE':
        subscriptions.delete(new URL(String(url)).searchParams.get('operationId')!);
        return new Response(null);
      default:
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
    }
  };

  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: createGraphQLTransport({
      fetch,
      headers: async () => {
        if (failedHeaders-- > 0) {
          throw new Error('Could not refresh the token.');
        }
        return {};
      },
      types: [{ type: 'Post' }],
      url: 'http://local/graphql',
    }),
    types: [{ type: 'Post' }],
  });

  return {
    completeSubscriptions: () => subscriptions.forEach(complete),
    failNextHeaders() {
      failedHeaders = 1;
    },
    async goOffline(duration: number) {
      offline = true;
      subscriptions.clear();
      stream!.error(new TypeError('network error'));
      await vi.advanceTimersByTimeAsync(duration);
      offline = false;
    },
    mount: () => client.subscribeLiveView(PostView, client.ref<Post>('Post', '1', PostView)),
    onLiveError,
    subscribes: () => subscribes,
    title: () => client.store.read('Post:1')?.title,
    update(title: string) {
      for (const id of subscriptions) {
        send('next', id, {
          data: {
            fateLiveNode: { data: { __typename: 'Post', id: 'Post-1', title }, select: ['title'] },
          },
        });
      }
    },
  };
};

type PostApp = ReturnType<typeof createPostApp>;

const expectLiveUpdate = async (app: PostApp, title: string) => {
  app.update(title);
  await vi.advanceTimersByTimeAsync(100);
  expect(app.title()).toBe(title);
};

const mountLivePost = async () => {
  const app = createPostApp();
  app.mount();
  // The first subscription imports graphql-sse, which fake timers don't cover.
  await vi.waitFor(() => expect(app.subscribes()).toBe(1));
  await expectLiveUpdate(app, 'Live');
  return app;
};

const interruptions: Array<[string, () => Promise<PostApp>]> = [
  [
    '`headers()` fails once',
    async () => {
      const app = createPostApp();
      app.failNextHeaders();
      app.mount();
      await vi.waitFor(() => expect(app.onLiveError).toHaveBeenCalledOnce());
      return app;
    },
  ],
  [
    'an outage longer than the retries of graphql-sse',
    async () => {
      const app = await mountLivePost();
      await app.goOffline(60_000);
      return app;
    },
  ],
  [
    'the server completes the subscription',
    async () => {
      const app = await mountLivePost();
      app.completeSubscriptions();
      return app;
    },
  ],
];

test('a mounted GraphQL live view recovers after a short outage', async () => {
  const app = await mountLivePost();
  await app.goOffline(5000);
  await vi.advanceTimersByTimeAsync(60_000);
  await expectLiveUpdate(app, 'Live again');
});

test.each(interruptions)('a mounted GraphQL live view recovers after %s', async (_, interrupt) => {
  const app = await interrupt();
  await vi.advanceTimersByTimeAsync(60_000);
  await expectLiveUpdate(app, 'Live again');
});

test.each(interruptions)(
  'a new reader of a GraphQL live view goes live after %s',
  async (_, interrupt) => {
    const app = await interrupt();
    await vi.advanceTimersByTimeAsync(100);
    app.mount();
    await vi.advanceTimersByTimeAsync(60_000);
    await expectLiveUpdate(app, 'Live again');
  },
);

test('a refused GraphQL live view is not retried', async () => {
  const app = createPostApp({ refused: true });
  app.mount();
  await vi.waitFor(() => expect(app.onLiveError).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(60_000);

  expect(app.onLiveError).toHaveBeenCalledOnce();
  expect(app.subscribes()).toBe(1);
});

test('100 live subscriptions reconnect on one shared timer and stream', async () => {
  let puts = 0;
  let posts = 0;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let offline = false;
  const t = createGraphQLTransport({
    fetch: async (_, init) => {
      if (init?.method === 'PUT') {
        puts++;
        if (offline) {
          throw Error('offline');
        }
        return new Response('token', { status: 201 });
      }
      if (init?.method === 'POST') {
        posts++;
        return new Response(null, { status: 202 });
      }
      if (init?.method === 'DELETE') {
        return new Response(null);
      }
      return new Response(
        new ReadableStream({
          start(c) {
            stream = c;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
    types: [{ type: 'Post' }],
    url: 'http://local/graphql',
  });
  const off = Array.from({ length: 100 }, (_, i) =>
    t.subscribeById!('Post', String(i), ['id'], undefined, { onData() {} }),
  );
  await vi.waitFor(() => expect(posts).toBe(100));
  offline = true;
  stream.error(new TypeError('network error'));
  await vi.advanceTimersByTimeAsync(20);
  const peak = vi.getTimerCount();
  await vi.advanceTimersByTimeAsync(60_000);
  const attempts = puts - 1;
  offline = false;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(peak).toBe(1);
  expect(attempts).toBeGreaterThan(1);
  expect(attempts).toBeLessThan(10);
  expect(puts).toBe(attempts + 2);
  expect(posts).toBe(200);
  off.forEach((f) => f());
});

test('cancel during backoff', async () => {
  const app = createPostApp();
  app.failNextHeaders();
  const off = app.mount();
  await vi.waitFor(() => expect(app.onLiveError).toHaveBeenCalledOnce());
  off();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(app.subscribes()).toBe(0);
});

test('a failed registration replaces the shared stream and resumes its siblings', async () => {
  let puts = 0;
  let posts = 0;
  const signals: Array<AbortSignal> = [];
  const t = createGraphQLTransport({
    fetch: async (_, init) => {
      if (init?.method === 'PUT') {
        puts++;
        return new Response('token', { status: 201 });
      }
      if (init?.method === 'POST') {
        posts++;
        return new Response(null, { status: posts === 2 ? 502 : 202 });
      }
      if (init?.method === 'DELETE') {
        return new Response(null, { status: 403 });
      }
      signals.push(init!.signal!);
      return new Response(new ReadableStream(), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
    types: [{ type: 'Post' }],
    url: 'http://local/graphql',
  });
  const watch = (id: string) => t.subscribeById!('Post', id, ['id'], undefined, { onData() {} });
  const first = watch('a');
  await vi.waitFor(() => expect(posts).toBe(1));
  const second = watch('b');
  await vi.waitFor(() => expect(posts).toBe(2));
  await vi.advanceTimersByTimeAsync(3000);
  expect(puts).toBe(2);
  expect(posts).toBe(4);
  expect(signals.filter((s) => !s.aborted)).toHaveLength(1);
  first();
  second();
  await vi.advanceTimersByTimeAsync(1000);

  expect(signals.filter((s) => !s.aborted)).toHaveLength(0);
});

test('releasing the last reader aborts a pending stream and allows a fresh connection', async () => {
  const signals: Array<AbortSignal> = [];
  const transport = createGraphQLTransport({
    fetch: async (_, init) => {
      if (init?.method === 'PUT') {
        return new Response('token', { status: 201 });
      }
      const signal = init!.signal!;
      signals.push(signal);
      return new Promise<Response>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    },
    types: [{ type: 'Post' }],
    url: 'http://local/graphql',
  });
  const mount = () => transport.subscribeById!('Post', '1', ['id'], undefined, { onData: vi.fn() });
  const first = mount();
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  first();
  expect(signals[0].aborted).toBe(true);
  const second = mount();
  await vi.waitFor(() => expect(signals).toHaveLength(2));
  second();
  expect(signals[1].aborted).toBe(true);
});
