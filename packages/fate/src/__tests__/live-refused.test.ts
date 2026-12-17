import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { liveEntityTopic } from '../liveTopics.ts';
import { view } from '../view.ts';
import waitFor from './waitFor.ts';

type Post = { __typename: 'Post'; id: string; title: string };

type ByIdResult =
  | { data: Array<unknown>; ok: true }
  | { error: { code: string; message: string }; ok: false };

const topic = liveEntityTopic('Post', 'post-1');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// A live view of Post `post-1` through the HTTP transport. The fake live
// connector keeps delivering events for a topic after its unsubscribe, the way
// a server can before it has processed the unsubscribe.
const subscribeToPost = (byId: () => ByIdResult, onUnsubscribe?: () => Promise<void>) => {
  const listeners = new Map<string, (event: any) => void>();
  const unsubscribed: Array<string> = [];
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const { operations } = JSON.parse(String(init?.body ?? '{}'));
    return new Response(
      JSON.stringify({
        results: operations.map((operation: { id: string }) => ({ ...byId(), id: operation.id })),
        version: 4,
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  });
  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: createHTTPTransport({
      fetch,
      live: () => ({
        async subscribe({ onEvent, topic }) {
          listeners.set(topic, onEvent!);
          return () => {
            unsubscribed.push(topic);
            return onUnsubscribe?.();
          };
        },
      }),
      url: 'http://local/fate',
    }),
    types: [{ type: 'Post' }],
  });
  const PostView = view<Post>()({ id: true, title: true });
  const subscribe = () =>
    client.subscribeLiveView(PostView, client.ref<Post>('Post', 'post-1', PostView));
  const dispose = subscribe();
  const emit = (type: 'delete' | 'update') =>
    listeners.get(topic)!({ data: { id: 'post-1' }, subscriptionId: '1', topic, type });

  return { client, dispose, emit, fetch, listeners, onLiveError, subscribe, unsubscribed };
};

test.each(['FORBIDDEN', 'NOT_FOUND'])(
  'closes a live view subscription once its refetch is refused with %s',
  async (code) => {
    const { dispose, emit, fetch, listeners, onLiveError, unsubscribed } = subscribeToPost(() => ({
      error: { code, message: 'Refused.' },
      ok: false,
    }));
    await waitFor(() => expect(listeners.has(topic)).toBe(true));

    // An event without data makes the transport refetch the record, which the server refuses.
    emit('update');
    emit('update');
    await waitFor(() =>
      expect(onLiveError).toHaveBeenCalledWith(expect.objectContaining({ code })),
    );
    expect(fetch).toHaveBeenCalledTimes(1);

    // The refusal should end the subscription on the server…
    await waitFor(() => expect(unsubscribed).toEqual([topic]));

    // …and later events should not refetch a record the viewer can no longer read.
    emit('update');
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);

    dispose();
  },
);

test.each([
  ['a live delete event', 'delete'],
  ['a refetch that finds no record', 'update'],
] as const)('closes a live view subscription once %s deletes the record', async (_, type) => {
  const { dispose, emit, fetch, listeners, unsubscribed } = subscribeToPost(() => ({
    data: [null],
    ok: true,
  }));
  await waitFor(() => expect(listeners.has(topic)).toBe(true));

  emit(type);
  await flush();

  // A deleted record has nothing left to watch, so its subscription should end…
  await waitFor(() => expect(unsubscribed).toEqual([topic]));

  // …and later events for its topic should not refetch it.
  const reads = fetch.mock.calls.length;
  emit('update');
  await flush();
  expect(fetch).toHaveBeenCalledTimes(reads);

  dispose();
});

test('ignores a final delete delivered synchronously during unsubscribe', async () => {
  const unsubscribe = vi.fn();
  const client = createClient({
    roots: {},
    transport: {
      fetchById: async () => [],
      subscribeById: (_type, id, _select, _args, handlers) => () => {
        unsubscribe();
        handlers.onDelete?.(id);
      },
    },
    types: [{ type: 'Post' }],
  });
  const PostView = view<Post>()({ title: true });
  const dispose = client.subscribeLiveView(PostView, client.ref<Post>('Post', 'post-1', PostView));
  dispose();
  await Promise.resolve();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test.each(['release', 'delete'])('reports a rejected unsubscribe after %s', async (action) => {
  const error = new Error('Could not unsubscribe');
  const { dispose, emit, onLiveError } = subscribeToPost(
    () => ({ data: [], ok: true }),
    async () => {
      throw error;
    },
  );
  if (action === 'delete') {
    emit('delete');
  }
  dispose();
  await flush();
  expect(onLiveError).toHaveBeenCalledExactlyOnceWith(error);
});

test.each(['UNAUTHORIZED', 'INTERNAL_ERROR'])(
  'keeps the view subscribed after %s',
  async (code) => {
    const { dispose, emit, fetch, onLiveError, unsubscribed } = subscribeToPost(() => ({
      error: { code, message: 'Try again.' },
      ok: false,
    }));
    emit('update');
    await waitFor(() => expect(onLiveError).toHaveBeenCalledTimes(1));
    emit('update');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(unsubscribed).toEqual([]);
    dispose();
  },
);

test('a list listener can resubscribe before the previous readers release a deleted view', async () => {
  const { client, dispose, emit, subscribe, unsubscribed } = subscribeToPost(() => ({
    data: [],
    ok: true,
  }));
  const release = subscribe();
  client.store.setList('posts', { ids: ['Post:post-1'] });
  let stop: () => void;
  const unwatch = client.store.subscribeList('posts', () => {
    stop = subscribe();
  });
  emit('delete');
  unwatch();
  dispose();
  release();
  await flush();
  expect(unsubscribed).toEqual([topic]);
  stop!();
  await flush();
  expect(unsubscribed).toEqual([topic, topic]);
});
