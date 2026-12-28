import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { liveConnectionTopic, liveGlobalConnectionTopic } from '../liveTopics.ts';
import { toEntityId } from '../ref.ts';
import { view } from '../view.ts';
import waitFor from './waitFor.ts';

type Post = { __typename: 'Post'; content: string; id: string };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// A client on the HTTP transport with a fake live connector. Topics listed in
// `refuse` reject their subscribe call, the way a server refuses a topic that
// is already at its subscriber cap.
const createLiveClient = (
  refuse: ReadonlyArray<string> = [],
  ownerInvalidations?: Array<string>,
) => {
  const listeners = new Map<string, Array<(event: any) => void>>();
  const subscribed: Array<string> = [];
  const unsubscribed: Array<string> = [];
  const onLiveError = vi.fn();
  const transport = createHTTPTransport({
    fetch: vi.fn(
      async () =>
        new Response(JSON.stringify({ results: [], version: 4 }), {
          headers: { 'content-type': 'application/json' },
        }),
    ),
    live: () => ({
      async subscribe({ onEvent, topic }) {
        subscribed.push(topic);
        if (refuse.includes(topic)) {
          throw new Error(`Topic '${topic}' has reached its subscriber limit.`);
        }
        listeners.set(topic, [...(listeners.get(topic) ?? []), onEvent!]);
        return () => {
          unsubscribed.push(topic);
        };
      },
    }),
    ownerInvalidations,
    url: 'http://local/fate',
  });
  const client = createClient({
    onLiveError,
    roots: {},
    transport,
    types: [{ type: 'Post' }],
  });
  const emit = (topic: string, type: string, data: Record<string, unknown>) => {
    for (const listener of listeners.get(topic) ?? []) {
      listener({ data, subscriptionId: '1', topic, type });
    }
  };
  return { client, emit, listeners, onLiveError, subscribed, transport, unsubscribed };
};

const PostView = view<Post>()({ content: true, id: true });

const postsList = (args: Record<string, unknown>, key = 'posts') => ({
  args,
  field: 'posts',
  key,
  owner: 'posts',
  procedure: 'posts',
  root: true,
  type: 'Post',
});

// The topics the HTTP transport subscribes to for a live `posts` list with `{ categoryId: 'fruit' }`.
const ownTopic = liveConnectionTopic('posts', { categoryId: 'fruit' });
const sharedTopic = liveGlobalConnectionTopic('posts');

test('keeps a live list live when only the shared connection topic is refused', async () => {
  const { client, emit, listeners, onLiveError, subscribed, unsubscribed } = createLiveClient([
    sharedTopic,
  ]);
  const postOne = toEntityId('Post', 'post-1');
  client.store.merge(
    postOne,
    { __typename: 'Post', content: 'Apple', id: 'post-1' },
    new Set(['__typename', 'content', 'id']),
  );
  client.store.setList('posts', {
    cursors: ['cursor-1'],
    ids: [postOne],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const dispose = client.subscribeLiveListView(PostView, postsList({ categoryId: 'fruit' }));
  await waitFor(() => expect(subscribed).toEqual([ownTopic, sharedTopic]));
  await waitFor(() => expect(onLiveError).toHaveBeenCalledOnce());
  // The list's own topic was accepted.
  expect(listeners.has(ownTopic)).toBe(true);

  // An insert published on the list's own topic should still reach the list.
  emit(ownTopic, 'appendEdge', {
    cursor: 'cursor-2',
    node: { __typename: 'Post', content: 'Banana', id: 'post-2' },
    nodeType: 'Post',
  });
  await flush();
  expect(client.store.getListState('posts')?.ids).toEqual([postOne, toEntityId('Post', 'post-2')]);
  // The accepted topic should stay subscribed.
  expect(unsubscribed).toEqual([]);

  dispose();
  await waitFor(() => expect(unsubscribed).toEqual([ownTopic]));
});

test('stops listening to the shared topic when the list’s own topic is refused', async () => {
  const { client, onLiveError, unsubscribed } = createLiveClient([ownTopic]);
  const dispose = client.subscribeLiveListView(PostView, postsList({ categoryId: 'fruit' }));
  await waitFor(() => expect(onLiveError).toHaveBeenCalledOnce());
  await waitFor(() => expect(unsubscribed).toEqual([sharedTopic]));
  dispose();
});

test.each([false, true])(
  'Void owner invalidation keeps the exact subscription active (refused: %s)',
  async (refused) => {
    const owner = 'owner:User.posts:1';
    const { emit, subscribed, transport, unsubscribed } = createLiveClient(refused ? [owner] : [], [
      'User.posts',
    ]);
    const args = { id: 1, kind: 'open' };
    const onEvent = vi.fn();
    const stop = transport.subscribeConnection!('User.posts', 'Post', args, ['id'], undefined, {
      onError: vi.fn(),
      onEvent,
    });
    const stopOther = transport.subscribeConnection!('posts', 'Post', args, ['id'], undefined, {
      onEvent,
    });
    await flush();
    expect(subscribed.filter((topic) => topic.startsWith('owner:'))).toEqual([owner]);
    emit(owner, 'invalidate', {});
    emit(liveConnectionTopic('User.posts', args), 'invalidate', {});
    await waitFor(() => expect(onEvent).toHaveBeenCalledTimes(refused ? 1 : 2));
    expect(onEvent).toHaveBeenCalledWith({ type: 'invalidate' });
    stop();
    stopOther();
    await flush();
    expect(unsubscribed.sort()).toEqual(
      subscribed.filter((topic) => !refused || topic !== owner).sort(),
    );
  },
);
