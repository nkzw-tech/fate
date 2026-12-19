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
        const id: string = JSON.parse(String(init.body)).extensions.operationId;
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

test.fails.each(interruptions)(
  'a mounted GraphQL live view recovers after %s',
  async (_, interrupt) => {
    const app = await interrupt();
    await vi.advanceTimersByTimeAsync(60_000);
    await expectLiveUpdate(app, 'Live again');
  },
);

test.fails.each(interruptions)(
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
