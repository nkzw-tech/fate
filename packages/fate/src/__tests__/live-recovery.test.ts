import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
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
const mountPost = ({ authorized = true, failedSubscribes = 0 } = {}) => {
  const postView = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
  const source = { id: 'id', view: postView };
  const bus = createLiveEventBus();
  let title = 'First';
  const server = createFateServer({
    live: { authorize: () => authorized, bus },
    roots: { posts: list(postView) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [source, { byIds: async ({ ids }) => ids.map((id) => ({ id, title })) }],
      ]),
    },
  });
  const requests = {
    failedReads: 0,
    failedStreams: 0,
    failedSubscribes,
    streams: 0,
    subscribes: 0,
  };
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
    roots: {},
    transport: createHTTPTransport({
      eventSource: BrowserEventSource as never,
      fetch: async (url, init) => {
        const request = new Request(url, init);
        if (!request.url.endsWith('/live')) {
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

test('a refused live view is not retried', async () => {
  const post = mountPost({ authorized: false });
  await vi.advanceTimersByTimeAsync(30_000);

  expect(post.onLiveError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 'FORBIDDEN' }),
  );
  expect(post.requests).toMatchObject({ streams: 1, subscribes: 1 });
});
