/** @vitest-environment happy-dom */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { createApp, defineComponent, h, markRaw, nextTick, reactive } from 'vue';
import { FateClient, useRequest } from '../index.ts';

type Post = { __typename: 'Post'; id: string; settings: object; title: string };
const PostView = view<Post>()({ id: true, title: true });
const roots = { posts: clientRoot<Post, 'Post'>('Post') };

const flush = async () => {
  await nextTick();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/**
 * Mounts a cached request for post 1 and counts how often anything reads
 * inside a record that the request doesn't select.
 */
const setup = async (raw = false) => {
  const fetchList = vi.fn(async () => ({
    items: [{ cursor: '1', node: { __typename: 'Post', id: '1', title: 'Hello' } }],
    pagination: { hasNext: false, hasPrevious: false },
  }));
  const client = createClient({
    roots,
    transport: { fetchById: async () => [], fetchList },
    types: [{ type: 'Post' }],
  });
  if (raw) {
    markRaw(client);
  }
  const request = reactive({ posts: { args: { sort: 'new' }, list: PostView } });
  await client.request(request);
  const readUnrelated = vi.fn(() => 'dark');
  const settings = Object.defineProperty({}, 'theme', { enumerable: true, get: readUnrelated });
  client.write('Post', { id: 'unrelated', settings }, new Set(['id', 'settings']));
  readUnrelated.mockClear();
  fetchList.mockClear();
  const app = createApp({
    render: () =>
      h(
        FateClient,
        { client },
        {
          default: () =>
            h(
              defineComponent(() => {
                const { data } = useRequest<typeof request, typeof roots>(request);
                return () => h('p', data.value?.posts.length);
              }),
            ),
        },
      ),
  });
  const container = document.createElement('div');
  app.mount(container);
  await flush();
  expect(container.textContent).toBe('1');
  return { app, fetchList, readUnrelated, request };
};

test.fails('mounting a request does not read unrelated records', async () => {
  const { app, readUnrelated } = await setup();
  try {
    expect(readUnrelated).not.toHaveBeenCalled();
  } finally {
    app.unmount();
  }
});

test('mounting a request with a raw client does not read unrelated records', async () => {
  const { app, readUnrelated } = await setup(true);
  try {
    expect(readUnrelated).not.toHaveBeenCalled();
  } finally {
    app.unmount();
  }
});

test('editing a reactive request in place loads the new request', async () => {
  const { app, fetchList, request } = await setup();
  try {
    expect(fetchList).not.toHaveBeenCalled();
    request.posts.args.sort = 'old';
    await flush();
    expect(fetchList).toHaveBeenCalledOnce();
  } finally {
    app.unmount();
  }
});
