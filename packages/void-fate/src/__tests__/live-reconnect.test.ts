import { createClient, createHTTPTransport, view } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { connectLiveStream } from 'void/live/client';

type Post = { __typename: 'Post'; id: string; title: string };

const rpcUrl = 'http://local/fate';
const liveUrl = 'http://local/fate-live';
const topic = 'entity:Post:post-1';

const waitFor = <T>(assertion: () => T) => vi.waitFor(assertion, { interval: 2, timeout: 500 });

// Stands in for the browser's EventSource. The test opens and drops each
// stream by hand.
class TestEventSource {
  static instances: Array<TestEventSource> = [];

  readonly listeners = new Map<string, Set<(event: Event) => void>>();
  closed = false;

  constructor(readonly url: string) {
    TestEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  close() {
    this.closed = true;
  }

  emit(type: string, event: Event = new Event(type)) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

// The stream Void opened most recently, unless it has been closed.
const currentSource = () => {
  const source = TestEventSource.instances.at(-1);
  return source && !source.closed ? source : null;
};

// A server with one Post. Fate reads return its current state. Live control
// requests accept every operation, like a `void/live` stream does. Void delivers
// live events at most once and does not replay them, so a change published while
// no stream is open (`deliver: false`) reaches nobody.
const createServer = () => {
  const post = { __typename: 'Post', id: 'post-1', title: 'Draft' };
  const controlOperations: Array<{ id: string; kind: string; lastEventId?: string }> = [];
  let nextEventId = 0;

  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (String(input) === liveUrl) {
      controlOperations.push(...body.operations);
      return Response.json({
        accepted: true,
        connectionId: body.connectionId,
        results: body.operations.map((operation: { id: string; kind: string }) => ({
          id: operation.id,
          kind: operation.kind,
          ok: true,
        })),
      });
    }
    return Response.json({
      results: body.operations.map((operation: { id: string }) => ({
        data: [{ ...post }],
        id: operation.id,
        ok: true,
      })),
      version: 1,
    });
  });

  return {
    controlOperations,
    drop: () => currentSource()!.emit('error'),
    fetch,
    open: async () => {
      await waitFor(() => expect(currentSource()).not.toBeNull());
      currentSource()!.emit('open');
    },
    setTitle: (title: string, { deliver = true }: { deliver?: boolean } = {}) => {
      post.title = title;
      if (!deliver) {
        return;
      }
      // Same envelope `createVoidFateLive().update()` publishes.
      currentSource()!.emit('message', {
        data: JSON.stringify({
          data: { changed: ['title'], id: post.id },
          eventId: `event-${++nextEventId}`,
          subscriptionId: '1',
          topic,
          type: 'update',
        }),
      } as MessageEvent);
    },
  };
};

test.fails('a live view catches up on changes published while its stream was down', async () => {
  TestEventSource.instances = [];
  const server = createServer();
  const onLiveError = vi.fn();
  // The same transport setup the generated `VoidFateClient` uses.
  const client = createClient({
    onLiveError,
    roots: {},
    transport: createHTTPTransport({
      eventSource: TestEventSource,
      fetch: server.fetch,
      live: connectLiveStream,
      liveRetryMs: 10,
      liveUrl,
      url: rpcUrl,
    }),
    types: [{ type: 'Post' }],
  });
  const PostView = view<Post>()({ id: true, title: true });
  const title = () => client.store.read('Post:post-1')?.title;

  // 1. Subscribe a live view. While the stream is up, updates arrive.
  const dispose = client.subscribeLiveView(PostView, client.ref<Post>('Post', 'post-1', PostView));
  await server.open();
  await waitFor(() => expect(server.controlOperations).toHaveLength(1));
  server.setTitle('Published while connected');
  await waitFor(() => expect(title()).toBe('Published while connected'));

  // 2. The stream drops: a network change, laptop sleep or server deploy.
  server.drop();
  await waitFor(() => expect(onLiveError).toHaveBeenCalled());

  // 3. The record changes on the server while no stream is open, so its event
  // is lost. Void may already have created the next stream by now, so the fake
  // must not hand the event to it.
  server.setTitle('Published during the gap', { deliver: false });

  // 4. Void reopens the stream and resubscribes the topic.
  await server.open();
  await waitFor(() =>
    expect(server.controlOperations).toEqual([
      { id: '1', kind: 'subscribe', topic },
      { id: '1', kind: 'subscribe', lastEventId: 'event-1', topic },
    ]),
  );

  // 5. The view should now show the change it missed. Nothing refetches it, so
  // it keeps showing the title from before the drop.
  await waitFor(() => expect(title()).toBe('Published during the gap'));

  dispose();
});
