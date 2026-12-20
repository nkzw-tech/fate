/** @vitest-environment happy-dom */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { createApp, createSSRApp, defineComponent, h, nextTick, Suspense } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { FateClient, useRequest } from '../index.ts';

type Post = { __typename: 'Post'; id: string; title: string };
const PostView = view<Post>()({ id: true, title: true });
const roots = { posts: clientRoot<Post, 'Post'>('Post') };
const request = { posts: { list: PostView } };

const createPostClient = (requestMode?: 'network-only') =>
  createClient({
    requestMode,
    roots,
    transport: {
      fetchById: async () => [],
      fetchList: async () => ({
        items: [{ cursor: '1', node: { __typename: 'Post', id: '1', title: 'Hello' } }],
        pagination: { hasNext: false, hasPrevious: false },
      }),
    },
    types: [{ type: 'Post' }],
  });

const renderPosts = ({ data, pending }: ReturnType<typeof usePosts>) =>
  pending.value && !data.value
    ? h('p', 'Loading')
    : h(
        'ul',
        data.value?.posts.map(({ id }) => h('li', { key: id }, id)),
      );
const usePosts = () => useRequest<typeof request, typeof roots>(request);

const PendingPosts = defineComponent({
  setup() {
    const posts = usePosts();
    return () => renderPosts(posts);
  },
});

const SuspendedPosts = defineComponent({
  async setup() {
    const posts = usePosts();
    await posts.ready();
    return () => renderPosts(posts);
  },
});

const page = (client: ReturnType<typeof createPostClient>, posts: typeof PendingPosts) => ({
  render: () => h(FateClient, { client }, { default: () => h(Suspense, () => h(posts)) }),
});

/** Renders on the server, then hydrates in a browser whose client has the server's data. */
const hydrate = async (posts: typeof PendingPosts) => {
  const server = createPostClient();
  await server.request(request);
  const container = document.createElement('div');
  container.innerHTML = await renderToString(createSSRApp(page(server, posts)));
  const row = container.querySelector('li');
  expect(row?.textContent).toBe('1');

  const browser = createPostClient();
  browser.hydrate(server.dehydrate());
  const messages: Array<unknown> = [];
  const warn = vi.spyOn(console, 'warn').mockImplementation((message) => messages.push(message));
  const error = vi.spyOn(console, 'error').mockImplementation((message) => messages.push(message));
  const app = createSSRApp(page(browser, posts));
  try {
    app.mount(container);
    const firstText = container.textContent;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await nextTick();
    return { firstText, keptRow: container.querySelector('li') === row, messages };
  } finally {
    app.unmount();
    warn.mockRestore();
    error.mockRestore();
  }
};

test('a request awaited with ready() keeps the server HTML', async () => {
  expect(await hydrate(SuspendedPosts)).toEqual({ firstText: '1', keptRow: true, messages: [] });
});

test('a request read through pending and data keeps the server HTML', async () => {
  expect(await hydrate(PendingPosts)).toEqual({ firstText: '1', keptRow: true, messages: [] });
});

test.each([
  { expected: '1', mode: undefined },
  { expected: 'Loading', mode: 'network-only' },
] as const)(
  'the first render respects the client request mode ($mode)',
  async ({ expected, mode }) => {
    const client = createPostClient(mode);
    await client.request(request);
    const container = document.createElement('div');
    const app = createApp(page(client, PendingPosts));
    app.mount(container);
    try {
      expect(container.textContent).toBe(expected);
    } finally {
      app.unmount();
    }
  },
);
