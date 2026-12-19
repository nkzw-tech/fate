import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import waitFor from '../../__tests__/waitFor.ts';
import { createClient } from '../../client.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import type { FateProtocolResponse } from '../../protocol.ts';
import { clientRoot } from '../../root.ts';
import { view } from '../../view.ts';
import { dataView, list, resolver } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { openLiveStream } from './fixtures/live.ts';

type SignIn = 'cookie' | 'header';
type AppContext = { userId: string | null };
type PostRow = { id: string; likedBy: ReadonlyArray<string>; title: string };
type Post = { __typename: 'Post'; id: string; liked: boolean; title: string };

const PostView = view<Post>()({ id: true, liked: true, title: true });

const createServer = (signIn: SignIn, withPolicy = false) => {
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
    live: withPolicy ? { authorize, bus } : bus,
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

  // Like the real one, this EventSource has no way to send custom headers.
  class BrowserEventSource extends EventTarget {
    private readonly abort = new AbortController();

    constructor(url: string) {
      super();
      onTestFinished(() => this.close());
      void this.read(browserRequest(url, { signal: this.abort.signal }));
    }

    close() {
      this.abort.abort();
    }

    private async read(request: Request) {
      const { body } = await server.handleLiveRequest(request);
      // The server writes each event as one chunk.
      for await (const chunk of body!.pipeThrough(new TextDecoderStream())) {
        const [, type, data] = /^event: (.+)\ndata: (.+)$/m.exec(chunk) ?? [];
        if (type) {
          this.dispatchEvent(new MessageEvent(type, { data }));
        }
      }
    }
  }

  const registrations: Array<FateProtocolResponse['results'][number]> = [];
  const client = createClient({
    roots: { posts: clientRoot<{ items: Array<{ node: Post }> }, 'Post'>('Post') },
    transport: createHTTPTransport({
      eventSource: BrowserEventSource,
      fetch: async (url, init) => {
        const request = browserRequest(url, init);
        if (!request.url.endsWith('/live')) {
          return server.handleRequest(request);
        }
        const response = await server.handleLiveRequest(request);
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

const expectUpdateForViewer = async (signIn: SignIn) => {
  const { bus, row, server } = createServer(signIn);
  const { post, registrations, watchPost } = createBrowserClient(signIn, server);
  await watchPost();
  expect(registrations).toMatchObject([{ ok: true }]);

  row.title = 'Second';
  bus.update('Post', '1');
  await waitFor(() => expect(post()).toMatchObject({ title: 'Second' }));
  expect(post()).toMatchObject({ liked: true });
};

const expectPolicySeesViewer = async (signIn: SignIn) => {
  const { authorize, server } = createServer(signIn, true);
  const { registrations, watchPost } = createBrowserClient(signIn, server);
  await watchPost();
  expect(authorize.mock.calls.map(([{ ctx }]) => ctx)).toEqual([{ userId: 'ada' }]);
  expect(registrations).toMatchObject([{ ok: true }]);
};

test("a live update keeps the signed-in viewer's value with cookie sign-in", () =>
  expectUpdateForViewer('cookie'));

// The update is resolved as signed out and replaces `liked: true` with `false`.
test.fails("a live update keeps the signed-in viewer's value with header sign-in", () =>
  expectUpdateForViewer('header'));

test('live.authorize sees the signed-in viewer with cookie sign-in', () =>
  expectPolicySeesViewer('cookie'));

// The policy receives `userId: null` and refuses the subscription.
test.fails('live.authorize sees the signed-in viewer with header sign-in', () =>
  expectPolicySeesViewer('header'));

// Signing in on the control request must never replace the stream's secret.
test("a signed-in control request without the stream's secret is refused", async () => {
  const { server } = createServer('header');
  const { connectionId, reader } = await openLiveStream(server);
  onTestFinished(() => reader.cancel());
  const subscribe = async (secret: string) => {
    const response = await server.handleLiveRequest(
      new Request('http://local/fate/live', {
        body: JSON.stringify({
          connectionId: secret,
          operations: [
            { entityId: '1', id: 's', kind: 'subscribe', select: ['id', 'liked'], type: 'Post' },
          ],
          version: 4,
        }),
        headers: { authorization: 'ada', 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    return response.status;
  };

  expect(await subscribe(crypto.randomUUID())).toBe(404);
  expect(await subscribe(connectionId!)).toBe(200);
});
