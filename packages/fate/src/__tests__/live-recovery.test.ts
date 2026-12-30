import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { clientRoot } from '../root.ts';
import { dataView, list } from '../server/dataView.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { createLiveEventBus } from '../server/live.ts';
import { view } from '../view.ts';
import { singleSource } from './fixtures/single-source.ts';

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ title: true });

const badGateway = () => new Response('Bad gateway', { status: 502 });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * One mounted live view on a real fate server. `EventSource` follows the browser:
 * it reconnects by itself after a stream ends, and closes for good when a request
 * is answered with anything but an event stream.
 */
const mountPost = ({ authorized = true, failedChecks = 0, failedSubscribes = 0 } = {}) => {
  const postView = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
  const source = { id: 'id', view: postView };
  const bus = createLiveEventBus();
  let title = 'First';
  const requests = {
    failedBroadcasts: 0,
    failedChecks,
    failedReads: 0,
    failedStreams: 0,
    failedSubscribes,
    reads: 0,
    streams: 0,
    subscribes: 0,
  };
  const server = createFateServer({
    live: {
      authorize: ({ canRead, topic }) => {
        if (topic.kind === 'global' && requests.failedBroadcasts-- > 0) {
          throw new Error('Broadcast service unavailable.');
        }
        return authorized && (topic.kind !== 'entity' || canRead());
      },
      bus,
    },
    roots: { posts: list(postView) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [
          source,
          {
            byIds: async ({ ids }) => {
              if (requests.failedChecks-- > 0) {
                throw new Error('Private source error.');
              }
              return ids.map((id) => ({ id, title }));
            },
            connection: async () => [{ id: '1', title }],
          },
        ],
      ]),
    },
  });
  let endStream: () => void;

  class BrowserEventSource extends EventTarget {
    readyState = 0;
    private reader?: ReadableStreamDefaultReader<Uint8Array>;

    constructor(private readonly url: string) {
      super();
      void this.connect();
    }

    close() {
      this.readyState = 2;
      void this.reader?.cancel();
    }

    private async connect() {
      requests.streams++;
      const response =
        requests.failedStreams-- > 0
          ? badGateway()
          : await server.handleLiveRequest(new Request(this.url));
      if (this.readyState === 2) {
        return;
      }
      if (!response.ok) {
        this.readyState = 2;
        this.dispatchEvent(new Event('error'));
        return;
      }

      this.readyState = 1;
      const reader = (this.reader = response.body!.getReader());
      endStream = () => void reader.cancel();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        for (const frame of decoder.decode(value).split('\n\n')) {
          const [, type, data] = /^event: (.*)\ndata: (.*)$/m.exec(frame) ?? [];
          if (type) {
            this.dispatchEvent(new MessageEvent(type, { data }));
          }
        }
      }
      if (this.readyState === 1) {
        this.readyState = 0;
        this.dispatchEvent(new Event('error'));
        setTimeout(() => this.readyState === 0 && void this.connect(), 3000);
      }
    }
  }

  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: { posts: clientRoot<Array<Post>, 'Post'>('Post') },
    transport: createHTTPTransport({
      eventSource: BrowserEventSource as never,
      fetch: async (url, init) => {
        const request = new Request(url, init);
        if (!request.url.endsWith('/live')) {
          requests.reads++;
          return requests.failedReads-- > 0 ? badGateway() : server.handleRequest(request);
        }
        requests.subscribes++;
        return requests.failedSubscribes-- > 0 ? badGateway() : server.handleLiveRequest(request);
      },
      url: 'http://local/fate',
    }),
    types: [{ type: 'Post' }],
  });
  client.write('Post', { id: '1', title }, new Set(['title']));
  const dispose = client.subscribeLiveView(PostView, client.ref<Post>('Post', '1', PostView));

  return {
    bus,
    client,
    dispose,
    dropStream: () => endStream(),
    onLiveError,
    requests,
    title: () => client.store.read('Post:1')?.title,
    update(next: string) {
      title = next;
      bus.update('Post', '1');
    },
  };
};

const expectLiveUpdate = async (post: ReturnType<typeof mountPost>, title: string) => {
  post.update(title);
  await vi.advanceTimersByTimeAsync(500);
  expect(post.title()).toBe(title);
};

const dropAndRecover = async (failures: {
  failedChecks?: number;
  failedReads?: number;
  failedStreams?: number;
  failedSubscribes?: number;
}) => {
  const post = mountPost();
  await vi.advanceTimersByTimeAsync(100);
  await expectLiveUpdate(post, 'Live');

  Object.assign(post.requests, failures);
  post.dropStream();
  await vi.advanceTimersByTimeAsync(100);
  post.update('Changed while disconnected');
  await vi.advanceTimersByTimeAsync(30_000);

  expect(post.title()).toBe('Changed while disconnected');
  await expectLiveUpdate(post, 'Live again');
};

test('a mounted live view recovers after its stream drops', () => dropAndRecover({}));

test('a mounted live view recovers after one reconnect is answered with a 502', () =>
  dropAndRecover({ failedStreams: 1 }));

test('a mounted live view recovers after one resubscribe request fails', () =>
  dropAndRecover({ failedSubscribes: 1 }));

test('a failed access check on reconnect catches up on missed updates', () =>
  dropAndRecover({ failedChecks: 1 }));

test('a mounted live view retries a failed catch-up read after resubscribing', () =>
  dropAndRecover({ failedReads: 1 }));

test('unmounting after a failed catch-up cancels the retry', async () => {
  const post = mountPost();
  await vi.advanceTimersByTimeAsync(100);
  post.requests.failedReads = 2;
  post.dropStream();
  await vi.advanceTimersByTimeAsync(100);
  post.update('Changed while disconnected');
  await vi.advanceTimersByTimeAsync(3000);
  expect(post.requests.failedReads).toBe(1);
  post.dispose();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(post.requests.failedReads).toBe(1);
});

test('a live view recovers after its first subscribe request fails', async () => {
  const post = mountPost({ failedSubscribes: 1 });
  await vi.advanceTimersByTimeAsync(30_000);
  await expectLiveUpdate(post, 'Live');
});

test('a failed initial source check grants no access and retries with a fresh read', async () => {
  const post = mountPost({ failedChecks: 1 });
  const listen = vi.spyOn(post.bus, 'listen');
  await vi.advanceTimersByTimeAsync(100);
  expect(listen).not.toHaveBeenCalled();
  expect(post.onLiveError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 'INTERNAL_ERROR', message: 'Internal server error.' }),
  );
  post.update('Missed');
  await vi.advanceTimersByTimeAsync(2000);
  expect(listen).toHaveBeenCalledOnce();
  expect(post.title()).toBe('Missed');
  await expectLiveUpdate(post, 'Live');
  post.dispose();
});

test('a failed broadcast check retries just the affected list and refreshes its rows', async () => {
  const post = mountPost();
  const listen = vi.spyOn(post.bus, 'listen');
  const scoped = vi.spyOn(post.bus, 'listenScopedConnection');
  const full = vi.spyOn(post.bus, 'listenConnection');
  post.requests.failedBroadcasts = 1;
  post.client.store.setList('posts', { ids: ['Post:1', 'Post:2'] });
  const stop = post.client.subscribeLiveListView(PostView, {
    args: { category: 'books' },
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(scoped).not.toHaveBeenCalled();
  expect(full).not.toHaveBeenCalled();
  expect(listen).toHaveBeenCalledOnce();
  post.update('Still live');
  await vi.advanceTimersByTimeAsync(100);
  expect(post.title()).toBe('Still live');
  await vi.advanceTimersByTimeAsync(2000);
  expect(full).toHaveBeenCalledOnce();
  expect(listen).toHaveBeenCalledOnce();
  expect(post.client.store.getListState('posts')?.ids).toEqual(['Post:1']);
  post.bus.connection('posts').deleteEdge('Post', '1');
  await vi.advanceTimersByTimeAsync(100);
  expect(post.client.store.getListState('posts')?.ids).toEqual([]);
  stop();
  post.dispose();
});

test('a refused live view is not retried', async () => {
  const post = mountPost({ authorized: false });
  await vi.advanceTimersByTimeAsync(30_000);

  expect(post.onLiveError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 'FORBIDDEN' }),
  );
  expect(post.requests).toMatchObject({ streams: 1, subscribes: 1 });
});

test.each([true, false])(
  'native first admission refreshes only when a publication was missed (changed: %s)',
  async (changed) => {
    const post = mountPost();
    await vi.advanceTimersByTimeAsync(100);
    post.dispose();
    await vi.advanceTimersByTimeAsync(100);
    const { client } = post;
    const { posts } = await client.request(
      { posts: { ids: ['1'], view: PostView } },
      { mode: 'network-only' },
    );
    expect(post.requests.reads).toBe(1);
    if (changed) {
      post.update('Between read and subscribe');
    }
    const stop = client.subscribeLiveView(PostView, posts[0]);
    await vi.advanceTimersByTimeAsync(100);
    expect(post.requests.subscribes).toBeGreaterThan(1);
    expect(post.title()).toBe(changed ? 'Between read and subscribe' : 'First');
    expect(post.requests.reads).toBe(changed ? 2 : 1);
    stop();
  },
);
