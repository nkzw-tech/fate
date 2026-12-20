import {
  createClient,
  createHTTPTransport,
  mutation,
  view,
  withOptimisticSnapshot,
} from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { connectLiveStream } from 'void/live/client';
import { createVoidFateLive, createVoidFatePublisher, type VoidFateLiveStream } from '../server.ts';

type Post = { __typename: 'Post'; id: string; likes: number };
type Like = { id: string };
type Published = { data: object; topic: string; type: string };

const PostView = view<Post>()({ id: true, likes: true });
const mutations = {
  like: mutation<Post, Like, Post>('Post', {
    optimistic: ({ likes = 0 }) => ({ likes: likes + 1 }),
  }),
};
const postAt = (revision: number, likes: number) =>
  withOptimisticSnapshot<Post>({ __typename: 'Post', id: '1', likes }, { revision });
const waitFor = (assertion: () => void) => vi.waitFor(assertion, { interval: 2 });

/** What `live.delete` publishes to the Void stream from inside a fate request. */
const publishDelete = async (): Promise<Published> => {
  const published: Array<Published> = [];
  const { live, withContext } = createVoidFateLive();
  const stream: VoidFateLiveStream = {
    connect: async () => new Response(),
    control: async () => new Response(),
    withEnv: () => ({
      publish: async (topic, data, options) => {
        published.push({ data: data as object, topic, type: options!.type! });
      },
    }),
  };
  await withContext({ env: {}, stream }, async () => live.delete('Post', '1', { revision: 3 }));
  expect(published).toHaveLength(1);
  return published[0];
};

/** Delivers a deletion while a like is pending, then the like's older response. */
const deleteDuringLike = async ({ data, topic, type }: Published) => {
  let source: EventTarget | undefined;
  class TestEventSource extends EventTarget {
    constructor() {
      super();
      source = this;
    }
    close() {}
  }
  const send = (event: string, message?: unknown) =>
    source!.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(message) }));
  const response = Promise.withResolvers<Post>();
  const subscriptions: Array<string> = [];
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    roots: {},
    transport: createHTTPTransport<{ mutations: { like: { input: Like; output: Post } } }>({
      eventSource: TestEventSource,
      fetch: async (url, init) => {
        const { connectionId, operations } = JSON.parse(String(init?.body));
        if (String(url).endsWith('-live')) {
          const results = operations.map(({ id, kind }: { id: string; kind: string }) => {
            subscriptions.push(id);
            return { id, kind, ok: true };
          });
          return Response.json({ accepted: true, connectionId, results });
        }
        const [{ id }] = operations;
        return Response.json({
          results: [{ data: await response.promise, id, ok: true }],
          version: 4,
        });
      },
      live: (url, options) => connectLiveStream(new URL(url), options),
      liveUrl: 'http://fate.test/fate-live',
      url: 'http://fate.test/fate',
    }),
    types: [{ fields: { likes: 'scalar' }, type: 'Post' }],
  });
  client.write('Post', postAt(1, 1), new Set(['id', 'likes']));
  const unsubscribe = client.subscribeLiveView(PostView, client.ref<Post>('Post', '1', PostView));
  try {
    await waitFor(() => expect(source).toBeDefined());
    send('open');
    send('ready', { maxOperationsPerControlRequest: 100 });
    await waitFor(() => expect(subscriptions).toHaveLength(1));
    // Let the connector process the registration response before the event.
    await new Promise<void>((resolve) => setImmediate(resolve));

    const like = client.mutations.like({ input: { id: '1' }, optimistic: true });
    expect(client.store.read('Post:1')).toMatchObject({ likes: 2 });
    send('message', { data, subscriptionId: subscriptions[0], topic, type });
    expect(client.store.read('Post:1')).toBeUndefined();
    response.resolve(postAt(2, 2));
    await like;
    return client.store.read('Post:1');
  } finally {
    unsubscribe();
  }
};

test('a deletion that carries its revision outlives an older mutation response', async () => {
  const published = await publishDelete();
  const data = { ...published.data, revision: 3 };
  expect(await deleteDuringLike({ ...published, data })).toBeUndefined();
});

test.fails('a deletion published with a revision outlives an older mutation response', async () => {
  expect(await deleteDuringLike(await publishDelete())).toBeUndefined();
});

test.fails('publishers outside a request send the revision of a deletion', async () => {
  const publish = vi.fn(async () => {});
  // @ts-expect-error Remove this directive once fixed: `delete` doesn't accept a revision yet.
  await createVoidFatePublisher({ publish }).delete('Post', '1', { revision: 3 });
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    'entity:Post:1',
    { id: '1', revision: 3 },
    { type: 'delete' },
  );
});
