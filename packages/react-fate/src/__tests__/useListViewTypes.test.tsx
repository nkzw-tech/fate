/** @vitest-environment happy-dom */

import {
  createClient,
  defer,
  errorBoundary,
  getSelectionPlan,
  view,
  type ConnectionRef,
  type Transport,
  type ViewRef,
} from '@nkzw/fate';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { FateClient } from '../context.tsx';
import { useListView } from '../useListView.tsx';
import { useLiveListView } from '../useLiveListView.tsx';
import { useView } from '../useView.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type Comment = { __typename: 'Comment'; content: string; id: string };
const CommentView = view<Comment>()({ content: true, id: true });
const Selection = { items: { node: CommentView } };
type Item = ConnectionRef<'Comment'>['items'][number];
const setup = () => {
  const fetchById = vi.fn<Transport['fetchById']>(async () => []);
  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });
  return { client, fetchById };
};

test('nullable list inputs retain absence in their result types and runtime values', async () => {
  const { client, fetchById } = setup();
  const loaded: ConnectionRef<'Comment'> = {
    items: [{ node: client.ref('Comment', '1', CommentView) }],
  };
  const Component = ({
    connection,
  }: {
    connection: ConnectionRef<'Comment'> | null | undefined;
  }) => {
    const [present] = useListView(Selection, loaded);
    const [absent] = useListView(Selection, undefined);
    const [empty] = useListView(Selection, null);
    const [optional, next, previous] = useListView(Selection, connection);
    const [live] = useLiveListView(Selection, connection);
    expectTypeOf(present).toEqualTypeOf<ReadonlyArray<Item>>();
    expectTypeOf(absent).toEqualTypeOf<undefined>();
    expectTypeOf(empty).toEqualTypeOf<undefined>();
    expectTypeOf(optional).toEqualTypeOf<ReadonlyArray<Item> | undefined>();
    expectTypeOf(live).toEqualTypeOf<ReadonlyArray<Item> | undefined>();
    const checkTypes = () => {
      // @ts-expect-error An optional connection needs an absence check.
      optional.map(({ node }) => node.id);
    };
    expect(checkTypes).toBeTypeOf('function');
    expect(absent).toBeUndefined();
    expect(empty).toBeUndefined();
    expect(next).toBeNull();
    expect(previous).toBeNull();
    return `${optional?.length ?? 'absent'}:${live?.length ?? 'absent'}`;
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (connection: ConnectionRef<'Comment'> | null | undefined) =>
    act(async () =>
      root.render(
        <FateClient client={client}>
          <Component connection={connection} />
        </FateClient>,
      ),
    );
  try {
    await render(undefined);
    expect(container.textContent).toBe('absent:absent');
    await render(loaded);
    expect(container.textContent).toBe('1:1');
    await render({ items: [] });
    expect(container.textContent).toBe('0:0');
    await render(null);
    expect(container.textContent).toBe('absent:absent');
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

test('optional or missing items are typed as potentially absent', async () => {
  const { client } = setup();
  type OptionalItems = { items?: ReadonlyArray<Item> };
  const optional: OptionalItems = {};
  const missing = { pagination: { hasNext: false, hasPrevious: false } };
  const Component = () => {
    const [items] = useListView(Selection, optional);
    const [withoutItems] = useListView(Selection, missing);
    expectTypeOf(items).toEqualTypeOf<ReadonlyArray<Item> | undefined>();
    expectTypeOf(withoutItems).toEqualTypeOf<undefined>();
    expect(items).toBeUndefined();
    expect(withoutItems).toBeUndefined();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Component />
        </FateClient>,
      ),
    );
  } finally {
    await act(async () => root.unmount());
  }
});

test('nullable deferred connections are accepted and retain absence in list and live-list types', async () => {
  type Post = { __typename: 'Post'; comments: Array<Comment> | null; id: string };
  const PostView = view<Post>()({ comments: defer(Selection), id: true });
  const { client, fetchById } = setup();
  client.write('Post', { id: 'post' }, new Set(['id']));
  fetchById.mockResolvedValue([{ comments: null, id: 'post' }]);
  const postRef = client.ref('Post', 'post', PostView);
  const Component = () => {
    const post = useView(PostView, postRef);
    const [items] = useListView(Selection, post.comments);
    const [live] = useLiveListView(Selection, post.comments);
    expectTypeOf<Extract<typeof items, undefined>>().toEqualTypeOf<undefined>();
    expectTypeOf<Extract<typeof live, undefined>>().toEqualTypeOf<undefined>();
    expectTypeOf<NonNullable<typeof items>[number]['node']>().toEqualTypeOf<ViewRef<'Comment'>>();
    expect(items).toBeUndefined();
    expect(live).toBeUndefined();
    return 'absent';
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Component />
        </FateClient>,
      ),
    );
    expect(container.textContent).toBe('absent');
    expect(fetchById).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

const page = (index: number, content: string, hasNext: boolean) => ({
  comments: {
    items: [{ cursor: `cursor-${index}`, node: { content, id: `comment-${index}` } }],
    pagination: { hasNext, hasPrevious: false, nextCursor: `cursor-${index}` },
  },
  id: 'post-1',
});

test.each([
  ['parent', 'page'],
  ['snapshot', 'page'],
  ['parent', 'delete'],
  ['snapshot', 'delete'],
  ['parent', 'edit'],
  ['snapshot', 'edit'],
] as const)('inline nodes from a %s connection follow %s changes', async (source, mode) => {
  type Post = { __typename: 'Post'; comments: Array<Comment>; id: string };
  const comments = {
    args: { first: 1 },
    items: { cursor: true, node: { content: true, id: true } },
    pagination: { hasNext: true, hasPrevious: true, nextCursor: true },
  } as const;
  const PostView = view<Post>()({ comments });
  const { client, fetchById } = setup();
  const plan = getSelectionPlan(PostView, null);
  client.write('Post', page(1, 'Hi', true), plan.paths, plan);
  fetchById.mockResolvedValue([page(2, 'Bye', false)]);
  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const renders: Array<Array<string>> = [];
  let loadNextRef: (() => Promise<void>) | null = null;
  const initial = (await client.readView(PostView, postRef)).data;
  const subscribe = vi.spyOn(client.store, 'subscribeList');
  const ids: Array<Array<string>> = [];
  const List = ({ post }: { post: typeof initial }) => {
    const [items, loadNext] = useListView(
      { items: { node: { ...comments.items.node } } },
      post.comments,
    );
    expectTypeOf<(typeof items)[number]['node']['content']>().toEqualTypeOf<string>();
    ids.push(items.map(({ node }) => node.id));
    renders.push(items.map(({ node }) => node.content));
    loadNextRef = loadNext;
    return null;
  };
  const Parent = () => <List post={useView(PostView, postRef)} />;
  const Component = source === 'parent' ? Parent : () => <List post={initial} />;
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Component />
        </FateClient>,
      ),
    );
    expect(renders.at(-1)).toEqual(['Hi']);
    await act(async () => {
      if (mode === 'delete') {
        client.deleteRecord('Comment', 'comment-1');
      } else if (mode === 'edit') {
        client.write('Comment', { content: 'Edited', id: 'comment-1' }, new Set(['id', 'content']));
      } else {
        await loadNextRef?.();
      }
    });
    if (mode === 'delete') {
      expect(ids.at(-1)).not.toContain('comment-1');
      if (source === 'parent') {
        expect(renders.at(-1)).toEqual(['Bye']);
      } else {
        expect(ids.at(-1)).toEqual([]);
      }
    } else if (mode === 'edit') {
      expect(renders.at(-1)).toEqual(['Edited']);
      expect(subscribe).toHaveBeenCalledOnce();
    } else {
      expect(fetchById).toHaveBeenCalledTimes(1);
      expect(loadNextRef).toBeNull();
      expect(ids.at(-1)).toEqual(['comment-1', 'comment-2']);
      expect(renders.at(-1)).toEqual(['Hi', 'Bye']);
    }
  } finally {
    await act(async () => root.unmount());
  }
});

test.each(['parent', 'snapshot'])(
  'a %s list delivers connection errors and recovery',
  async (source) => {
    type Post = { __typename: 'Post'; comments: Array<Comment>; id: string };
    const comments = { items: { node: { content: true, id: true } } } as const;
    const PostView = view<Post>()({ comments: errorBoundary(comments) });
    const subscribeById = vi.fn<NonNullable<Transport['subscribeById']>>(() => () => {});
    const client = createClient({
      roots: {},
      transport: { fetchById: async () => [], subscribeById, supportsFieldErrors: true },
      types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
    });
    client.write(
      'Post',
      { comments: [{ content: 'Hello', id: '1' }], id: 'post' },
      new Set(['comments.content', 'comments.id']),
    );
    const post = client.ref<Post>('Post', 'post', PostView);
    const { data } = await client.readView(PostView, post);
    const Card = view<Comment>()({ content: errorBoundary(true) });
    const stop = client.subscribeLiveView(Card, client.ref('Comment', '1', Card));
    const List = ({ value }: { value: typeof data }) => {
      const [items] = useListView(comments, value.comments);
      return items.ok ? items.value[0].node.content : items.errors[0].message;
    };
    const App =
      source === 'parent'
        ? () => <List value={useView(PostView, post)} />
        : () => <List value={data} />;
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <FateClient client={client}>
            <App />
          </FateClient>,
        ),
      );
      expect(host.textContent).toBe('Hello');
      await act(async () => {
        subscribeById.mock.calls[0][4].onData(
          { content: null, id: '1' },
          ['content'],
          [{ message: 'Unavailable', path: ['content'] }],
        );
      });
      expect(host.textContent).toBe('Unavailable');
      await act(async () => {
        client.write('Comment', { content: 'Back', id: '1' }, new Set(['content']));
      });
      expect(host.textContent).toBe('Back');
    } finally {
      stop();
      await act(async () => root.unmount());
    }
  },
);
