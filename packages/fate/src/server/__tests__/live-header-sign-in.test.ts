import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import waitFor from '../../__tests__/waitFor.ts';
import { createClient } from '../../client.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import type { FateLiveControlRequest, FateProtocolResponse } from '../../protocol.ts';
import { clientRoot } from '../../root.ts';
import { view } from '../../view.ts';
import { dataView, list, resolver } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';

type SignIn = 'cookie' | 'header';
type AppContext = { userId: string | null };
type PostRow = { id: string; likedBy: ReadonlyArray<string>; title: string };
type Post = { __typename: 'Post'; id: string; liked: boolean; title: string };

const PostView = view<Post>()({ id: true, liked: true, title: true });

const createServer = (signIn: SignIn) => {
  const row: PostRow = { id: '1', likedBy: ['ada'], title: 'First' };
  const postView = dataView<PostRow>('Post')({
    id: true,
    liked: resolver<PostRow, boolean, AppContext>({
      resolve: ({ likedBy }, ctx) => !!ctx?.userId && likedBy.includes(ctx.userId),
    }),
    title: true,
  });
  const source = { id: 'id', view: postView };
  const bus = createLiveEventBus();
  const authorize = vi.fn(({ ctx }: { ctx: AppContext }) => ctx.userId === 'ada');
  const read = async () => [{ ...row }];
  const server = createFateServer({
    context: ({ request }): AppContext => ({
      userId: request.headers.get(signIn === 'cookie' ? 'cookie' : 'authorization'),
    }),
    live: { authorize, bus },
    roots: { posts: list(postView) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry<AppContext>([[source, { byIds: read, connection: read }]]),
    },
  });
  return { authorize, bus, row, server };
};

// Ada's browser. It adds cookies to every request, but app headers only reach `fetch`.
const createBrowserClient = (signIn: SignIn, server: ReturnType<typeof createServer>['server']) => {
  const browserRequest = (url: string | URL | Request, init?: RequestInit) => {
    const request = new Request(url, init);
    if (signIn === 'cookie') {
      request.headers.set('cookie', 'ada');
    }
    return request;
  };

  const registrations: Array<FateProtocolResponse['results'][number]> = [];
  const client = createClient({
    roots: { posts: clientRoot<{ items: Array<{ node: Post }> }, 'Post'>('Post') },
    transport: createHTTPTransport({
      fetch: async (url, init) => {
        const request = browserRequest(url, init);
        if (!request.url.endsWith('/live')) {
          return server.handleRequest(request);
        }
        const response = await server.handleLiveRequest(request);
        if (request.method === 'GET') {
          return response;
        }
        const { results } = (await response.clone().json()) as FateProtocolResponse;
        registrations.push(...results);
        return response;
      },
      headers: signIn === 'header' ? { authorization: 'ada' } : undefined,
      url: 'http://local/fate',
    }),
    types: [{ type: 'Post' }],
  });

  return {
    post: () => client.store.read('Post:1'),
    registrations,
    async watchPost() {
      await client.request({ posts: { list: PostView } });
      expect(client.store.read('Post:1')).toMatchObject({ liked: true, title: 'First' });
      onTestFinished(client.subscribeLiveView(PostView, client.ref<Post>('Post', '1', PostView)));
      await waitFor(() => expect(registrations).toHaveLength(1));
    },
  };
};

test.each(['header', 'cookie'] as const)(
  'native subscriptions and event reads share the signed-in viewer (%s)',
  async (signIn) => {
    const { authorize, bus, row, server } = createServer(signIn);
    const { post, registrations, watchPost } = createBrowserClient(signIn, server);
    await watchPost();
    expect(authorize.mock.calls.map(([{ ctx }]) => ctx)).toEqual([{ userId: 'ada' }]);
    expect(registrations).toMatchObject([{ ok: true }]);
    row.title = 'Second';
    bus.update('Post', '1');
    await waitFor(() => expect(post()).toMatchObject({ liked: true, title: 'Second' }));
  },
);

test('reconnect re-evaluates headers and preserves the resume cursor, last release aborts the request', async () => {
  const opens: Array<Request> = [];
  const posts: Array<FateLiveControlRequest> = [];
  let controller!: ReadableStreamDefaultController;
  let token = 'ada';
  const transport = createHTTPTransport({
    fetch: async (url, init) => {
      const request = new Request(url, init);
      if (request.method === 'POST') {
        const post = (await request.json()) as FateLiveControlRequest;
        posts.push(post);
        return Response.json({
          results: [{ data: {}, id: post.operations[0].id, ok: true }],
          version: 4,
        });
      }
      opens.push(request);
      const body = new ReadableStream({
        start(c) {
          controller = c;
          c.enqueue(new TextEncoder().encode('retry: 5\r\nevent: rea'));
          c.enqueue(new TextEncoder().encode('dy\r\ndata: connection\r\n\r\n'));
        },
      });
      return new Response(body, {
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });
    },
    headers: async () => ({ authorization: token }),
    liveRetryMs: 5,
    url: 'http://local/fate',
  });
  const onData = vi.fn();
  const stop = transport.subscribeById!('Post', '1', ['id', 'title'], undefined, { onData });
  onTestFinished(stop);
  await waitFor(() => expect(posts).toHaveLength(1));
  const event = {
    event: { data: { id: '1', title: '🥇' } },
    id: posts[0].operations[0].id,
    kind: 'next',
  };
  const bytes = new TextEncoder().encode(
    'id: cursor\nevent: next\ndata: ' + JSON.stringify(event) + '\n\n',
  );
  for (const byte of bytes) {
    controller.enqueue(Uint8Array.of(byte));
  }
  await waitFor(() => expect(onData).toHaveBeenCalledOnce());
  token = 'ada-refreshed';
  controller.close();
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(onData.mock.calls[0][0].title).toBe('🥇');
  expect(opens.map((r) => r.headers.get('authorization'))).toEqual(['ada', 'ada-refreshed']);
  expect(opens.map((r) => r.credentials)).toEqual(['include', 'include']);
  expect(posts[1].operations[0]).toMatchObject({ lastEventId: 'cursor', resume: true });
  stop();
  expect(opens[1].signal.aborted).toBe(true);
});

test('closing before headers resolve prevents opening', async () => {
  const { promise, resolve } = Promise.withResolvers<HeadersInit>();
  const fetch = vi.fn();
  const transport = createHTTPTransport({
    fetch,
    headers: () => promise,
    url: 'http://local/fate',
  });
  const stop = transport.subscribeById!('Post', '1', ['id'], undefined, { onData: vi.fn() });
  stop();
  resolve({ authorization: 'ada' });
  await new Promise((resolve) => setImmediate(resolve));
  expect(fetch).not.toHaveBeenCalled();
});

test.each([true, false])(
  'failed opens can distinguish terminal responses from outages (headers %s)',
  async (headers) => {
    const statuses = [502, 403];
    const fetch = vi.fn(async () => new Response(null, { status: statuses.shift() }));
    const onClose = vi.fn();
    const transport = createHTTPTransport({
      fetch,
      headers: headers ? { authorization: 'ada' } : undefined,
      liveRetryMs: 5,
      url: 'http://local/fate',
    });
    const stop = transport.subscribeById!('Post', '1', ['id'], undefined, {
      onClose,
      onData: vi.fn(),
    });
    onTestFinished(stop);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

test('a throwing subscriber does not interrupt the next message in the same chunk', async () => {
  const urls: Array<string> = [];
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const transport = createHTTPTransport({
    fetch: async (url, init) => {
      urls.push(String(url));
      if (init?.method === 'GET') {
        return new Response(
          new ReadableStream({
            start(controller) {
              stream = controller;
              stream.enqueue(new TextEncoder().encode('event: ready\ndata: test\n\n'));
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return Response.json({ results: [], version: 4 });
    },
    url: '/fate',
  });
  const error = new Error('reader failed');
  const onError = vi.fn();
  const onData = vi.fn();
  onTestFinished(
    transport.subscribeById!('Post', 'a', ['id'], undefined, {
      onData() {
        throw error;
      },
      onError,
    }),
  );
  onTestFinished(transport.subscribeById!('Post', 'b', ['id'], undefined, { onData }));
  await waitFor(() => expect(urls).toEqual(['/fate/live', '/fate/live']));
  stream.enqueue(
    new TextEncoder().encode(
      ['1', '2']
        .map(
          (id) =>
            `event: next\ndata: ${JSON.stringify({ event: { data: { id } }, id, kind: 'next' })}\n\n`,
        )
        .join(''),
    ),
  );
  await waitFor(() => expect(onData).toHaveBeenCalledWith({ id: '2' }));
  expect(onError).toHaveBeenCalledExactlyOnceWith(error);
});

test('a failed first GET recovers changes made before the first registration', async () => {
  let attempts = 0;
  const transport = createHTTPTransport({
    fetch: async (_, init) => {
      if (init?.method === 'POST') {
        const { operations } = JSON.parse(String(init.body)) as FateLiveControlRequest;
        return Response.json({
          results: operations.map((op) => ({
            data: { missed: 'resume' in op && op.resume },
            id: op.id,
            ok: true,
          })),
          version: 4,
        });
      }
      if (++attempts === 1) {
        return new Response(null, { status: 502 });
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: ready\ndata: test\n\n'));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
    liveRetryMs: 5,
    url: '/fate',
  });
  const onRecover = vi.fn();
  onTestFinished(
    transport.subscribeById!('Post', 'a', ['id'], undefined, { onData: vi.fn(), onRecover }),
  );
  await waitFor(() => expect(onRecover).toHaveBeenCalledOnce());
});
