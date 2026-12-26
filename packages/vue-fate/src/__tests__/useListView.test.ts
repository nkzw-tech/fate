/** @vitest-environment happy-dom */

import {
  createClient,
  createHTTPTransport,
  clientRoot,
  defer,
  errorBoundary,
  getSelectionPlan,
  view,
  type ConnectionRef,
  type FateMutations,
  type Transport,
  type ViewRef,
  type ViewSelection,
} from '@nkzw/fate';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { createApp, defineComponent, effectScope, h, nextTick, onMounted, shallowRef } from 'vue';
import {
  createFatePlugin,
  FateClient,
  useListView,
  useLiveListView,
  useLiveView,
  useView,
} from '../index.ts';

type Comment = { __typename: 'Comment'; content: string; id: string };
const CommentView = view<Comment>()({ content: true, id: true });
const Selection = { items: { node: CommentView } };
const page = (ids: Array<string>, hasNext: boolean) => ({
  items: ids.map((id) => ({ cursor: id, node: { content: id, id } })),
  pagination: { hasNext, hasPrevious: false, nextCursor: ids.at(-1), previousCursor: ids[0] },
});

type Item = ConnectionRef<'Comment'>['items'][number];
const ids = (items: ReadonlyArray<{ node: { id: string | number } }> | undefined) =>
  items?.map(({ node }) => node.id);
const setup = (subscribeById?: Transport['subscribeById']) => {
  const fetchById = vi.fn<Transport['fetchById']>(async () => []);
  const client = createClient({
    roots: {},
    transport: { fetchById, subscribeById, supportsFieldErrors: true },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });
  return { client, fetchById };
};
const mount = <T>(client: ReturnType<typeof setup>['client'], setupResource: () => T) => {
  let resource!: T;
  const Component = defineComponent({
    setup() {
      resource = setupResource();
      return () => h('span');
    },
  });
  const app = createApp({
    render: () => h(FateClient, { client }, { default: () => h(Component) }),
  });
  app.mount(document.createElement('div'));
  return { app, resource };
};

test('a live read created in onMounted subscribes immediately and stops at unmount', () => {
  const { client } = setup();
  const unsubscribe = vi.fn();
  const subscribe = vi.spyOn(client, 'subscribeLiveView').mockReturnValue(unsubscribe);
  client.write('Comment', { content: 'Hello', id: '1' }, new Set(['id', 'content']));
  const { app } = mount(client, () => {
    onMounted(() => {
      useLiveView(CommentView, client.ref('Comment', '1', CommentView));
    });
  });
  try {
    expect(subscribe).toHaveBeenCalledOnce();
    expect(unsubscribe).not.toHaveBeenCalled();
  } finally {
    app.unmount();
  }
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('a browser effect scope starts and stops live reads outside component setup', async () => {
  const unsubscribe = vi.fn();
  const subscribeById = vi.fn(() => unsubscribe);
  const subscribeConnection = vi.fn(() => unsubscribe);
  const roots = { comments: clientRoot<Comment, 'Comment'>('Comment') };
  const client = createClient<[typeof roots, FateMutations]>({
    roots,
    transport: {
      fetchById: async () => [],
      fetchList: async () => page(['1'], false),
      subscribeById,
      subscribeConnection,
    },
    types: [{ type: 'Comment' }],
  });
  const { comments } = await client.request({ comments: { list: Selection } });
  const app = createApp({}).use(createFatePlugin(client));
  const scope = effectScope();
  try {
    app.runWithContext(() =>
      scope.run(() => {
        useLiveListView(Selection, comments);
        useLiveView(CommentView, comments.items[0].node);
      }),
    );
    expect(subscribeConnection).toHaveBeenCalledOnce();
    expect(subscribeById).toHaveBeenCalledOnce();
    expect(unsubscribe).not.toHaveBeenCalled();
  } finally {
    scope.stop();
  }
  await nextTick();
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});

test('preserves absent connections and distinguishes them from empty lists in values and types', async () => {
  const { client, fetchById } = setup();
  const loaded: ConnectionRef<'Comment'> = {
    items: [{ node: client.ref('Comment', '1', CommentView) }],
  };
  const connection = shallowRef<ConnectionRef<'Comment'> | null | undefined>(undefined);
  const { app, resource } = mount(client, () => {
    const present = useListView(Selection, loaded);
    const absent = useListView(Selection, undefined);
    const empty = useListView(Selection, null);
    const optional = useListView(Selection, connection);
    const live = useLiveListView(Selection, connection);
    expectTypeOf(present[0].value).toEqualTypeOf<ReadonlyArray<Item>>();
    expectTypeOf(absent[0].value).toEqualTypeOf<undefined>();
    expectTypeOf(empty[0].value).toEqualTypeOf<undefined>();
    expectTypeOf(optional[0].value).toEqualTypeOf<ReadonlyArray<Item> | undefined>();
    expectTypeOf(live[0].value).toEqualTypeOf<ReadonlyArray<Item> | undefined>();
    const checkTypes = () => {
      // @ts-expect-error Optional connections require an absence check.
      optional[0].value.map(({ node }) => node.id);
    };
    expect(checkTypes).toBeTypeOf('function');
    return { absent, empty, live, optional, present };
  });
  try {
    expect(await resource.present.ready()).toEqual(loaded.items);
    expect(await resource.absent.ready()).toBeUndefined();
    expect(await resource.empty.ready()).toBeUndefined();
    expect(await resource.optional.ready()).toBeUndefined();
    connection.value = loaded;
    await nextTick();
    await Promise.all([resource.optional.ready(), resource.live.ready()]);
    expect(resource.optional[0].value).toEqual(loaded.items);
    expect(resource.live[0].value).toEqual(loaded.items);
    connection.value = { items: [] };
    await nextTick();
    expect(await resource.optional.ready()).toEqual([]);
    expect(await resource.live.ready()).toEqual([]);
    connection.value = null;
    await nextTick();
    expect(await resource.optional.ready()).toBeUndefined();
    expect(await resource.live.ready()).toBeUndefined();
    expect(resource.optional[1].value).toBeNull();
    expect(resource.optional[2].value).toBeNull();
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    app.unmount();
  }
});

test('preserves optional or missing items as potentially absent', async () => {
  const { client } = setup();
  const { app, resource } = mount(client, () => {
    type OptionalItems = { items?: ReadonlyArray<Item> };
    const optional: OptionalItems = {};
    const missing = { pagination: { hasNext: false, hasPrevious: false } };
    const items = useListView(Selection, optional);
    const withoutItems = useListView(Selection, missing);
    expectTypeOf(items[0].value).toEqualTypeOf<ReadonlyArray<Item> | undefined>();
    expectTypeOf(withoutItems[0].value).toEqualTypeOf<undefined>();
    return { items, withoutItems };
  });
  try {
    expect(await resource.items.ready()).toBeUndefined();
    expect(await resource.withoutItems.ready()).toBeUndefined();
  } finally {
    app.unmount();
  }
});

test('deferred list boundaries expose a valid result while pending', async () => {
  type Post = { __typename: 'Post'; comments: Array<Comment>; id: string };
  const PostView = view<Post>()({ comments: defer(errorBoundary(Selection)) });
  const { client, fetchById } = setup();
  client.write('Post', { id: 'post' }, new Set(['id']));
  fetchById.mockResolvedValue([{ comments: page(['1'], false), id: 'post' }]);
  const { data } = await client.readView(PostView, client.ref('Post', 'post', PostView));
  const { app, resource } = mount(client, () => [
    useListView(Selection, data.comments),
    useLiveListView(Selection, data.comments),
  ]);
  try {
    for (const list of resource) {
      expect(list.pending.value).toBe(true);
      expect(list[0].value).toEqual({ ok: true, value: [] });
    }
    for (const list of resource) {
      expect(await list.ready()).toMatchObject({ ok: true, value: [{ node: { id: '1' } }] });
      expect(list.pending.value).toBe(false);
    }
  } finally {
    app.unmount();
  }
});

test('accepts nullable deferred connections in list and live-list resources', async () => {
  type Post = { __typename: 'Post'; comments: Array<Comment> | null; id: string };
  const PostView = view<Post>()({ comments: defer(Selection), id: true });
  const { client, fetchById } = setup();
  client.write('Post', { id: 'post' }, new Set(['id']));
  fetchById.mockResolvedValue([{ comments: null, id: 'post' }]);
  const { app, resource } = mount(client, () => {
    const post = useView(PostView, client.ref('Post', 'post', PostView));
    const connection = () => post.value?.comments;
    const items = useListView(Selection, connection);
    const live = useLiveListView(Selection, connection);
    expectTypeOf<Extract<(typeof items)[0]['value'], undefined>>().toEqualTypeOf<undefined>();
    expectTypeOf<Extract<(typeof live)[0]['value'], undefined>>().toEqualTypeOf<undefined>();
    expectTypeOf<NonNullable<(typeof items)[0]['value']>[number]['node']>().toEqualTypeOf<
      ViewRef<'Comment'>
    >();
    return { items, live, post };
  });
  try {
    await resource.post.ready();
    await nextTick();
    expect(await resource.items.ready()).toBeUndefined();
    expect(await resource.live.ready()).toBeUndefined();
    expect(resource.live.error.value).toBeNull();
    expect(fetchById).toHaveBeenCalledTimes(1);
  } finally {
    app.unmount();
  }
});

test('list readers keep independent bounded ranges while sharing cached pages', async () => {
  type Post = { __typename: 'Post'; comments: Array<Comment>; id: string };
  const { client, fetchById } = setup();
  const PostView = view<Post>()(({ first }: { first: number }) => ({
    comments: { args: { first }, items: { node: { content: true, id: true } } },
    id: true,
  }));
  const large = PostView({ first: 4 });
  const small = PostView({ first: 2 });
  fetchById.mockResolvedValueOnce([{ comments: page(['1', '2', '3', '4'], false), id: 'post' }]);
  await client.readView(large, client.ref('Post', 'post', large));
  const result = await client.readView<Post, ViewSelection<typeof small>, typeof small>(
    small,
    client.ref('Post', 'post', small),
  );
  const PreviewView = view<Post>()({
    comments: { args: { first: 2 }, items: { node: { content: true, id: true } } },
    id: true,
  });
  const preview = await client.readView<
    Post,
    ViewSelection<typeof PreviewView>,
    typeof PreviewView
  >(PreviewView, client.ref('Post', 'post', PreviewView));
  const connection = shallowRef(result.data.comments);
  const createResources = () => ({
    feed: useListView(Selection, connection),
    preview: useListView(Selection, preview.data.comments),
  });
  let { app, resource } = mount(client, createResources);
  try {
    await Promise.all([resource.feed.ready(), resource.preview.ready()]);
    expect(ids(resource.feed[0].value)).toEqual(['1', '2']);
    expect(ids(resource.preview[0].value)).toEqual(['1', '2']);
    fetchById.mockResolvedValueOnce([{ comments: page(['3', '4'], false), id: 'post' }]);
    await resource.feed[1].value!();
    expect(ids(resource.feed[0].value)).toEqual(['1', '2', '3', '4']);
    expect(ids(resource.preview[0].value)).toEqual(['1', '2']);
    await resource.feed.refresh();
    expect(ids(resource.feed[0].value)).toEqual(['1', '2', '3', '4']);
    expect(fetchById).toHaveBeenCalledTimes(2);
    app.unmount();
    const remounted = mount(client, createResources);
    app = remounted.app;
    resource = remounted.resource;
    await Promise.all([resource.feed.ready(), resource.preview.ready()]);
    expect(ids(resource.feed[0].value)).toEqual(['1', '2', '3', '4']);
    expect(ids(resource.preview[0].value)).toEqual(['1', '2']);
    expect(fetchById).toHaveBeenCalledTimes(2);
  } finally {
    app.unmount();
  }
});

const requestWithLivePolicy = (append: 'edge' | 'visible') => ({
  comments: { list: { ...Selection, live: { append } } },
});

test('stable row boundaries observe recovery without a membership change', async () => {
  const selection = { items: { node: errorBoundary(CommentView, { fallback: null }) } };
  const client = createClient({
    roots: { comments: clientRoot('Comment') },
    transport: createHTTPTransport({
      fetch: async () =>
        Response.json({
          results: [
            {
              data: {
                items: [{ node: { content: null, id: '2' } }, { node: { content: 'ok', id: '3' } }],
              },
              error: { code: 'INTERNAL_ERROR', message: 'offline' },
              fieldErrors: [{ message: 'offline', path: ['items', 0, 'node', 'content'] }],
              id: '1',
              ok: false,
            },
          ],
          version: 4,
        }),
      live: false,
      url: '/fate',
    }),
    types: [{ type: 'Comment' }],
  });
  const { comments } = await client.request({ comments: { list: selection } });
  const { app, resource } = mount(client, () => useListView(selection, comments));
  try {
    await resource.ready();
    const initial = resource[0].value;
    expect(initial).toMatchObject([{ node: null }, { node: { id: '3' } }]);
    client.write('Comment', { content: 'new', id: '3' }, new Set(['content']));
    await nextTick();
    expect(resource[0].value).toBe(initial);
    client.write('Comment', { content: 'ok', id: '2' }, new Set(['content']));
    await nextTick();
    expect(resource[0].value).toMatchObject([{ node: { id: '2' } }, { node: { id: '3' } }]);
    expect(resource[0].value[1]).toBe(initial[1]);
  } finally {
    app.unmount();
  }
});

test('row boundaries use the next cursor and keep wrapping newly loaded nodes', async () => {
  const fetchList = vi
    .fn<NonNullable<Transport['fetchList']>>()
    .mockResolvedValueOnce(page(['first'], true))
    .mockResolvedValueOnce(page(['second'], false));
  const client = createClient({
    roots: { comments: clientRoot('Comment') },
    transport: { fetchById: async () => [], fetchList, supportsFieldErrors: true },
    types: [{ type: 'Comment' }],
  });
  const selection = {
    args: { after: 'start', first: 1 },
    items: { node: errorBoundary(CommentView) },
  };
  const { comments } = await client.request({ comments: { list: selection } });
  const { app, resource } = mount(client, () => useListView(selection, comments));
  try {
    await resource.ready();
    await resource[1].value!();
    expect(fetchList.mock.lastCall![2]).toEqual({ after: 'first', first: 1 });
    expect(resource[0].value).toMatchObject([
      { node: { ok: true, value: { id: 'first' } } },
      { node: { ok: true, value: { id: 'second' } } },
    ]);
  } finally {
    app.unmount();
  }
});

test('updates the live policy when the connection keeps the same cache key', async () => {
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const client = createClient({
    roots: { comments: clientRoot('Comment') },
    transport: {
      fetchById: async () => [],
      fetchList: async () => page(['first'], true),
      subscribeConnection,
    },
    types: [{ type: 'Comment' }],
  });
  const initial = await client.request(requestWithLivePolicy('edge'));
  const connection = shallowRef(initial.comments);
  const { app, resource } = mount(client, () => useLiveListView(Selection, connection));
  try {
    await resource.ready();
    expect(ids(resource[0].value)).toEqual(['first']);

    connection.value = client.getRequestResult(requestWithLivePolicy('visible')).comments;
    await nextTick();
    await resource.ready();
    subscribeConnection.mock.lastCall![5].onEvent({
      edge: { cursor: 'new', node: { content: 'New', id: 'new' } },
      nodeType: 'Comment',
      type: 'appendNode',
    });

    expect(ids(resource[0].value)).toEqual(['first', 'new']);
  } finally {
    app.unmount();
  }
});

type Post = { __typename: 'Post'; comments: Array<Comment>; id: string };
const comments = { args: { first: 10 }, items: { node: { content: true, id: true } } } as const;
const PostView = view<Post>()({ comments });
const inlineList = async () => {
  const subscribeById = vi.fn<NonNullable<Transport['subscribeById']>>(() => () => {});
  const { client } = setup(subscribeById);
  const plan = getSelectionPlan(PostView, null);
  client.write('Post', { comments: page(['1'], true), id: 'post' }, plan.paths, plan);
  const post = client.ref<Post>('Post', 'post', PostView);
  const { data } = await client.readView(PostView, post);
  return { client, data, post, subscribeById };
};

test.each(['snapshot', 'parent'])(
  'inline rows update without resubscribing (%s)',
  async (source) => {
    const { client, data, post } = await inlineList();
    const subscribe = vi.spyOn(client.store, 'subscribeList');
    const { app, resource } = mount(client, () => {
      if (source === 'snapshot') {
        return useListView(comments, data.comments);
      }
      const parent = useView(PostView, post);
      return useListView(comments, () => parent.value.comments);
    });
    try {
      const items = await resource.ready();
      expect(items[0].node.content).toBe('1');
      client.write('Comment', { content: 'Edited', id: '1' }, new Set(['content']));
      await nextTick();
      expect(resource[0].value[0].node.content).toBe('Edited');
      expect(await resource.ready()).toBe(resource[0].value);
      expect(subscribe).toHaveBeenCalledOnce();
    } finally {
      app.unmount();
    }
  },
);

test.each(['before', 'after'])('inline rows recover from errors %s mount', async (timing) => {
  const { client, data, subscribeById } = await inlineList();
  const Card = view<Comment>()({ content: errorBoundary(true) });
  const stop = client.subscribeLiveView(Card, client.ref('Comment', '1', Card));
  const fail = () =>
    subscribeById.mock.calls[0][4].onData(
      { content: null, id: '1' },
      ['content'],
      [{ message: 'Unavailable', path: ['content'] }],
    );
  if (timing === 'before') {
    fail();
  }
  const { app, resource } = mount(client, () => useListView(comments, data.comments));
  try {
    if (timing === 'after') {
      await resource.ready();
      fail();
    }
    await expect(resource.ready()).rejects.toThrow('Unavailable');
    expect(resource.error.value).toMatchObject({ message: 'Unavailable' });
    expect(resource.pending.value).toBe(false);
    expect(resource[1].value).toBeNull();
    client.write('Comment', { content: 'Back', id: '1' }, new Set(['content']));
    expect((await resource.ready())[0].node.content).toBe('Back');
    expect(resource.error.value).toBeNull();
    expect(resource[1].value).toBeTypeOf('function');
  } finally {
    app.unmount();
    stop();
  }
});
