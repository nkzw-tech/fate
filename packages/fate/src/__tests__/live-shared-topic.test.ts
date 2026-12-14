import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { liveConnectionTopic, liveEntityTopic, liveGlobalConnectionTopic } from '../liveTopics.ts';
import { toEntityId } from '../ref.ts';
import { view } from '../view.ts';
import waitFor from './waitFor.ts';

type Post = { __typename: 'Post'; content: string; id: string; title: string };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// A client on the HTTP transport with a fake live connector. Topics listed in
// `refuse` reject their subscribe call, the way a server refuses a topic that
// is already at its subscriber cap.
const createLiveClient = (refuse: ReadonlyArray<string> = []) => {
  const listeners = new Map<string, Array<(event: any) => void>>();
  const subscribed: Array<string> = [];
  const unsubscribed: Array<string> = [];
  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: createHTTPTransport({
      fetch: vi.fn(
        async () =>
          new Response(JSON.stringify({ results: [], version: 1 }), {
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
      url: 'http://local/fate',
    }),
    types: [{ type: 'Post' }],
  });
  const emit = (topic: string, type: string, data: Record<string, unknown>) => {
    for (const listener of listeners.get(topic) ?? []) {
      listener({ data, subscriptionId: '1', topic, type });
    }
  };
  return { client, emit, listeners, onLiveError, subscribed, unsubscribed };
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

test.fails('keeps a live list live when only the shared connection topic is refused', async () => {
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
});

test.fails('subscribes once to an entity topic that several live views select', async () => {
  const { client, subscribed } = createLiveClient();
  const TitleView = view<Post>()({ title: true });
  const ContentView = view<Post>()({ content: true });

  const disposeTitle = client.subscribeLiveView(
    TitleView,
    client.ref<Post>('Post', 'post-1', TitleView),
  );
  const disposeContent = client.subscribeLiveView(
    ContentView,
    client.ref<Post>('Post', 'post-1', ContentView),
  );
  await flush();

  expect(subscribed).toEqual([liveEntityTopic('Post', 'post-1')]);

  disposeTitle();
  disposeContent();
});

test.fails('subscribes at most once to the shared connection topic across live lists', async () => {
  const { client, subscribed } = createLiveClient();
  const TitleView = view<Post>()({ id: true, title: true });

  const disposeFruit = client.subscribeLiveListView(
    PostView,
    postsList({ categoryId: 'fruit' }, 'fruit'),
  );
  const disposeTitles = client.subscribeLiveListView(
    TitleView,
    postsList({ categoryId: 'fruit' }, 'fruit'),
  );
  const disposeVegetables = client.subscribeLiveListView(
    PostView,
    postsList({ categoryId: 'vegetables' }, 'vegetables'),
  );
  await flush();

  // At most once: a fix may also stop subscribing to the shared topic at all.
  expect(subscribed.filter((topic) => topic === sharedTopic).length).toBeLessThanOrEqual(1);
  expect(subscribed.filter((topic) => topic === ownTopic)).toEqual([ownTopic]);

  disposeFruit();
  disposeTitles();
  disposeVegetables();
});
