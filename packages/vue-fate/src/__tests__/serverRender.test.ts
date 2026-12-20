import { clientRoot, createClient, view, type FateMutations } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { createSSRApp, defineComponent, effectScope, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  createFatePlugin,
  createHTTPTransport,
  FateClient,
  useListView,
  useLiveListView,
  useLiveView,
  useView,
} from '../index.ts';

// Runs without a DOM, like a server. Subscriptions in the browser are covered by vueFate.test.ts.

type Post = { __typename: 'Post'; id: string; title: string };
const PostView = view<Post>()({ id: true, title: true });
const selection = { items: { node: PostView } } as const;
const roots = { posts: clientRoot<Post, 'Post'>('Post') };

type LiveTransport = Pick<
  ReturnType<typeof createHTTPTransport>,
  'subscribeById' | 'subscribeConnection'
>;

const setup = async ({ subscribeById, subscribeConnection }: LiveTransport) => {
  const client = createClient<[typeof roots, FateMutations]>({
    roots,
    transport: {
      fetchById: async () => [],
      fetchList: async () => ({
        items: [{ cursor: '1', node: { __typename: 'Post', id: '1', title: 'Hello' } }],
        pagination: { hasNext: false, hasPrevious: false },
      }),
      subscribeById,
      subscribeConnection,
    },
    types: [{ type: 'Post' }],
  });
  const request = { posts: { list: selection } };
  const { posts } = await client.request<typeof request>(request);
  return {
    client,
    posts,
    /** Resolves once the HTML is complete, when the server is done with the page. */
    render: (useTitle: () => () => string | undefined) =>
      renderToString(
        createSSRApp({
          render: () =>
            h(
              FateClient,
              { client },
              {
                default: () =>
                  h(
                    defineComponent(() => {
                      const title = useTitle();
                      return () => h('h1', title());
                    }),
                  ),
              },
            ),
        }),
      ),
  };
};

const setupSpies = async () => {
  const unsubscribe = vi.fn();
  const subscribeById = vi.fn(() => unsubscribe);
  const subscribeConnection = vi.fn(() => unsubscribe);
  return {
    ...(await setup({ subscribeById, subscribeConnection })),
    openSubscriptions: () =>
      subscribeById.mock.calls.length +
      subscribeConnection.mock.calls.length -
      unsubscribe.mock.calls.length,
  };
};

test('useView and useListView render on the server without a live subscription', async () => {
  const { client, openSubscriptions, posts, render } = await setupSpies();
  const html = await render(() => {
    const post = useView(PostView, client.ref('Post', '1', PostView));
    const [items] = useListView(selection, posts);
    return () => `${post.value?.title} ${items.value.length}`;
  });
  expect(html).toContain('<h1>Hello 1</h1>');
  expect(openSubscriptions()).toBe(0);
});

test('a standalone server scope reads data without opening a live subscription', async () => {
  const { client, openSubscriptions, posts } = await setupSpies();
  const app = createSSRApp({}).use(createFatePlugin(client));
  const scope = effectScope();
  try {
    app.runWithContext(() =>
      scope.run(() => {
        const [items] = useLiveListView(selection, posts);
        const post = useLiveView(PostView, items.value[0].node);
        expect(post.value.title).toBe('Hello');
      }),
    );
    expect(openSubscriptions()).toBe(0);
  } finally {
    scope.stop();
  }
});

test('rendering useLiveView on the server leaves no live subscription open', async () => {
  const { client, openSubscriptions, render } = await setupSpies();
  const html = await render(() => {
    const post = useLiveView(PostView, client.ref('Post', '1', PostView));
    return () => post.value?.title;
  });
  expect(html).toContain('<h1>Hello</h1>');
  expect(openSubscriptions()).toBe(0);
});

test('rendering useLiveListView on the server leaves no live subscription open', async () => {
  const { openSubscriptions, posts, render } = await setupSpies();
  const html = await render(() => {
    const [items] = useLiveListView(selection, posts);
    return () => String(items.value.length);
  });
  expect(html).toContain('<h1>1</h1>');
  expect(openSubscriptions()).toBe(0);
});

test('each server render leaves no event stream open with the HTTP transport', async () => {
  const streams = new Set<EventTarget>();
  class TestEventSource extends EventTarget {
    constructor() {
      super();
      streams.add(this);
    }
    close() {
      streams.delete(this);
    }
  }
  vi.stubGlobal('EventSource', TestEventSource);
  try {
    for (let request = 0; request < 3; request++) {
      // Every request gets its own client, as the SSR guide recommends.
      const { client, render } = await setup(
        createHTTPTransport({ url: 'https://example.com/fate' }),
      );
      const html = await render(() => {
        const post = useLiveView(PostView, client.ref('Post', '1', PostView));
        return () => post.value?.title;
      });
      expect(html).toContain('<h1>Hello</h1>');
    }
    expect(streams.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
