import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { defer } from '../defer.ts';
import { mutation } from '../mutation.ts';
import { createNodeRef, getNodeRefId, isNodeRef } from '../node-ref.ts';
import { FateRequestError } from '../protocol.ts';
import { toEntityId } from '../ref.ts';
import { createRequestDescriptor, getReadKey } from '../request-descriptor.ts';
import { clientRoot } from '../root.ts';
import { getSelectionPlan } from '../selection.ts';
import { arrayToConnection } from '../server/connection.ts';
import { getListKey, List } from '../store.ts';
import type { Transport } from '../transport.ts';
import {
  AnyRecord,
  ConnectionMetadata,
  ConnectionTag,
  FateRoots,
  FateThenable,
  SelectionOf,
  View,
  ViewSnapshot,
  ViewsTag,
} from '../types.ts';
import { getViewNames, view } from '../view.ts';
import { viewFor } from '../viewFor.ts';

type User = { __typename: 'User'; id: string; name: string };

type Comment = {
  __typename: 'Comment';
  author: User | null;
  content: string;
  id: string;
  post?: Post | null;
};

type Post = {
  __typename: 'Post';
  commentCount?: number;
  comments: Array<Comment>;
  content: string;
  id: string;
  likes: number;
};

const tagsFor = (...views: Array<View<any, any>>) =>
  new Set(views.flatMap((view) => Array.from(getViewNames(view))));

const unwrap = <T extends ViewSnapshot<any, any>>(value: FateThenable<T>): T['data'] => {
  if (value.status === 'fulfilled') {
    return value.value.data;
  }

  throw new Error(`fate: Cannot unwrap a pending 'FateThenable'.`);
};

const getNodeRefIds = (value: unknown) =>
  Array.isArray(value) ? value.map((item) => (isNodeRef(item) ? getNodeRefId(item) : item)) : [];

const createNodeRefs = (ids: Array<string>) => ids.map((id) => createNodeRef(id));

const createCommentConnectionItems = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    cursor: `cursor-${index + 1}`,
    node: { __typename: 'Comment', id: `comment-${index + 1}` },
  }));

test('a coverage check reuses the root and related record across sibling fields', () => {
  const client = createClient({
    roots: { comment: clientRoot('Comment') },
    types: [{ fields: { author: { type: 'User' } }, type: 'Comment' }, { type: 'User' }],
  });
  const CommentView = view<Comment>()({
    author: { id: true, name: true },
    content: true,
    id: true,
  });
  client.write(
    'Comment',
    { author: { id: 'a', name: 'Ada' }, content: 'Hello', id: '1' },
    new Set(['id', 'content', 'author.id', 'author.name']),
  );
  const observer = client.observeRequestForRender(
    { comment: { id: '1', view: CommentView } },
    null,
    false,
  );
  const read = vi.spyOn(client.store, 'read');
  try {
    expect(observer.isComplete()).toBe(true);
    expect(read.mock.calls).toEqual([['Comment:1'], ['User:a']]);
  } finally {
    read.mockRestore();
  }

  client.write('Comment', { author: { id: 'b' }, id: '1' }, new Set(['author.id']));
  expect(observer.isComplete()).toBe(false);
  client.write('User', { id: 'b', name: 'Bea' }, new Set(['id', 'name']));
  expect(observer.isComplete()).toBe(true);
});

test('records coverage for a link once and leaves its fields to the linked record', async () => {
  const roots = { comment: clientRoot<Comment, 'Comment'>('Comment') };
  const types = [
    { fields: { author: { type: 'User' }, post: { type: 'Post' } }, type: 'Comment' },
    { type: 'Post' },
    { type: 'User' },
  ];
  const server = createClient({ roots, types });
  server.write(
    'Comment',
    { author: { id: 'a', name: 'Ada' }, id: '1' },
    new Set(['author.id', 'author.name', 'post.id', 'post.content']),
  );
  expect(Object.fromEntries(server.store.dehydrate().coverage)).toEqual({
    'Comment:1': ['author', 'post.id', 'post.content'],
    'User:a': ['id', 'name'],
  });

  const fetchById = vi.fn(async () => []);
  const browser = createClient({ roots, transport: { fetchById }, types });
  browser.hydrate(structuredClone(server.dehydrate()));
  const CommentView = view<Comment>()({ author: { name: true }, post: { content: true } });
  const { comment } = await browser.request({ comment: { id: '1', view: CommentView } });
  expect((await browser.readView(CommentView, comment)).data).toMatchObject({
    author: { name: 'Ada' },
  });
  expect(fetchById).not.toHaveBeenCalled();
  const OtherView = view<Comment>()({ post: { likes: true } });
  expect(
    browser
      .observeRequestForRender({ comment: { id: '1', view: OtherView } }, null, false)
      .isComplete(),
  ).toBe(false);
});

test('reuses complete coverage across siblings without covering an omitted link', () => {
  const client = createClient({
    roots: { post: clientRoot('Post') },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { author: { type: 'User' } }, type: 'Comment' },
      { type: 'User' },
    ],
  });
  const merge = vi.spyOn(client.store, 'merge');
  const items = [
    { node: { author: { id: 'a', name: 'Ada' }, id: 'first' } },
    { node: { id: 'second' } },
    { node: { author: null, id: 'third' } },
  ];
  client.write(
    'Post',
    { comments: { items }, id: 'p' },
    new Set(['comments.id', 'comments.author.id', 'comments.author.name']),
  );
  const coverage = merge.mock.calls
    .filter(([id]) => id.startsWith('Comment:'))
    .map(([, , paths]) => paths);
  expect(coverage).toHaveLength(3);
  expect([...coverage[0]]).toEqual(['id', 'author']);
  expect([...coverage[1]]).toEqual(['id', 'author.id', 'author.name']);
  expect(coverage[2]).toBe(coverage[0]);
});

test('reuses a view’s complete coverage only while its links match', async () => {
  const ByAuthor = view<Comment>()({ author: { name: true } });
  const load = async (author: { type: string } | { embedded: string }) => {
    const client = createClient({
      roots: { comment: clientRoot<Comment, 'Comment'>('Comment') },
      transport: {
        fetchById: async () => [],
        fetchQuery: async () => ({ author: { id: 'a', name: 'Ada' }, id: '1' }),
      },
      types: [{ fields: { author }, type: 'Comment' }, { type: 'User' }],
    });
    const merge = vi.spyOn(client.store, 'merge');
    await client.request({ comment: { view: ByAuthor } });
    return merge.mock.calls.find(([id]) => id === 'Comment:1')![2];
  };

  await load({ type: 'User' });
  const links = await load({ type: 'User' });
  expect([...links]).toEqual(['author']);
  expect(await load({ type: 'User' })).toBe(links);
  expect([...(await load({ embedded: 'User' }))]).toEqual(['author.name']);
  expect([...(await load({ type: 'User' }))]).toEqual(['author']);
});

test('reusing a view keeps connection windows local to each response', async () => {
  const Recent = view<Post>()({ comments: { args: { first: 3 }, items: { node: { id: true } } } });
  const request = { post: { view: Recent } };
  for (const count of [3, 3, 1]) {
    const client = createClient({
      roots: { post: clientRoot<Post, 'Post'>('Post') },
      transport: {
        fetchById: async () => [],
        fetchQuery: async () => ({
          comments: { items: createCommentConnectionItems(count) },
          id: 'p',
        }),
      },
      types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
    });
    const { post } = await client.request(request);
    expect((await client.readView(Recent, post)).data.comments.items).toHaveLength(count);
  }
});

test('clears previously cached selected fields omitted by a refresh', async () => {
  type Profile = { __typename: 'Profile'; bio: string; id: string; name?: string };
  const FullProfile = view<Profile>()({ bio: true, id: true, name: true });
  const ProfileName = view<Profile>()({ id: true, name: true });
  const fetchQuery = vi
    .fn<() => Promise<{ bio?: string; id: string; name?: string }>>()
    .mockResolvedValueOnce({ bio: 'Bio', id: '1', name: 'Old name' })
    .mockResolvedValueOnce({ id: '1' });
  const client = createClient({
    roots: { profile: clientRoot<Profile, 'Profile'>('Profile') },
    transport: { fetchById: async () => [], fetchQuery },
    types: [{ type: 'Profile' }],
  });

  const { profile } = await client.request({ profile: { view: FullProfile } });
  await client.request({ profile: { view: ProfileName } }, { mode: 'network-only' });

  expect((await client.readView(FullProfile, profile)).data).toMatchObject({
    bio: 'Bio',
    name: undefined,
  });
});

test('keeps refs stable by entity and view tags', () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ type: 'Post' }],
  });
  const TitleView = view<Post>()({
    id: true,
  });
  const ContentView = view<Post>()({
    content: true,
    id: true,
  });

  expect(client.ref<Post>('Post', 'post-1', TitleView)).toBe(
    client.ref<Post>('Post', 'post-1', TitleView),
  );
  expect(client.rootListRef(toEntityId('Post', 'post-1'), TitleView)).toBe(
    client.rootListRef(toEntityId('Post', 'post-1'), TitleView),
  );
  expect(client.ref<Post>('Post', 'post-1', TitleView)).not.toBe(
    client.ref<Post>('Post', 'post-1', ContentView),
  );
});

test('drops stable refs when records are deleted', () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ type: 'Post' }],
  });
  const PostView = view<Post>()({
    id: true,
  });
  const ref = client.ref<Post>('Post', 'post-1', PostView);

  client.deleteRecord('Post', 'post-1');

  expect(client.ref<Post>('Post', 'post-1', PostView)).not.toBe(ref);
});

test('a repeated by-ID request gets a fresh ref after the record is recreated', async () => {
  const roots = { post: clientRoot<Post, 'Post'>('Post') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById: async () => [{ __typename: 'Post', id: '1' }] },
    types: [{ type: 'Post' }],
  });
  const PostView = view<Post>()({ id: true });
  const request = { post: { id: '1', view: PostView } };
  const first = await client.request(request);
  client.deleteRecord('Post', '1');
  const next = await client.request(request);
  expect(next.post).not.toBe(first.post);
  expect(next.post).toBe(client.ref<Post>('Post', '1', PostView));
});

test('live view subscriptions merge pushed records into the cache', () => {
  let handlers: any;
  const subscribeById = vi.fn((_type, _id, _select, _args, nextHandlers) => {
    handlers = nextHandlers;
    return vi.fn();
  });
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById,
    },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const dispose = client.subscribeLiveView(PostView, postRef);

  expect(subscribeById).toHaveBeenCalledWith(
    'Post',
    'post-1',
    expect.any(Set),
    undefined,
    expect.objectContaining({
      onData: expect.any(Function),
      onDelete: expect.any(Function),
      onError: expect.any(Function),
    }),
  );
  const call = subscribeById.mock.calls[0];
  if (!call) {
    throw new Error('Expected subscribeById to be called.');
  }
  expect([...(call[2] as Set<string>)]).toEqual(['content', 'id']);

  handlers.onData({
    __typename: 'Post',
    content: 'Live Banana',
    id: 'post-1',
  });

  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({
    content: 'Live Banana',
    id: 'post-1',
  });

  dispose();
});

test('live view subscriptions include fields selected by nested views', () => {
  type Card = { __typename: 'Card'; id: string; title: string };
  type Board = { __typename: 'Board'; cards: Array<Card>; id: string };

  const CardView = view<Card>()({ id: true, title: true });
  const BoardView = view<Board>()({ cards: { ...CardView }, id: true });
  let livePaths: Iterable<string> = new Set();
  const client = createClient({
    roots: { board: clientRoot<Board, 'Board'>('Board') },
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById(_type, _id, paths) {
        livePaths = paths;
        return () => {};
      },
    },
    types: [{ fields: { cards: { listOf: 'Card' } }, type: 'Board' }, { type: 'Card' }],
  });

  const boardRef = client.ref<Board>('Board', 'board-1', BoardView);
  const dispose = client.subscribeLiveView(BoardView, boardRef);

  expect([...livePaths].sort()).toEqual(['cards.id', 'cards.title', 'id']);
  dispose();
});

test('live view subscriptions preserve cached scalars outside narrowed updates', () => {
  type LivePost = { __typename: 'Post'; id: string; likes: number; title: string };

  let handlers: any;
  const subscribeById = vi.fn((_type, _id, _select, _args, nextHandlers) => {
    handlers = nextHandlers;
    return vi.fn();
  });
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById,
    },
    types: [{ fields: { likes: 'scalar', title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<LivePost>()({
    id: true,
    likes: true,
    title: true,
  });
  const plan = getSelectionPlan(PostView, null);

  client.write(
    'Post',
    {
      __typename: 'Post',
      id: 'post-1',
      likes: 1,
      title: 'Original title',
    },
    plan.paths,
    plan,
  );

  const postRef = client.ref<LivePost>('Post', 'post-1', PostView);
  const dispose = client.subscribeLiveView(PostView, postRef);

  handlers.onData(
    {
      __typename: 'Post',
      id: 'post-1',
      likes: 2,
    },
    ['id', 'likes'],
  );

  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({
    id: 'post-1',
    likes: 2,
    title: 'Original title',
  });

  dispose();
});

test('live view subscription errors are reported through the client out of band', async () => {
  let handlers: any;
  const onLiveError = vi.fn();
  const error = new Error('subscription failed');
  const client = createClient({
    onLiveError,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById: vi.fn((_type, _id, _select, _args, nextHandlers) => {
        handlers = nextHandlers;
        return vi.fn();
      }),
    },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const dispose = client.subscribeLiveView(PostView, postRef);

  handlers.onError(error);
  expect(onLiveError).not.toHaveBeenCalled();

  await Promise.resolve();

  expect(onLiveError).toHaveBeenCalledWith(error);

  dispose();
});

test('live view subscription setup errors are reported through the client out of band', async () => {
  const onLiveError = vi.fn();
  const error = new Error('missing resolver');
  const client = createClient({
    onLiveError,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById: vi.fn(() => {
        throw error;
      }),
    },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const dispose = client.subscribeLiveView(PostView, postRef);

  expect(onLiveError).not.toHaveBeenCalled();

  await Promise.resolve();

  expect(onLiveError).toHaveBeenCalledWith(error);

  dispose();
});

test('live view subscriptions are ref-counted by entity and selection', async () => {
  const unsubscribe = vi.fn();
  const subscribeById = vi.fn(() => unsubscribe);
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById,
    },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const disposeA = client.subscribeLiveView(PostView, postRef);
  const disposeB = client.subscribeLiveView(PostView, postRef);

  expect(subscribeById).toHaveBeenCalledTimes(1);

  disposeA();
  expect(unsubscribe).not.toHaveBeenCalled();

  disposeB();
  expect(unsubscribe).not.toHaveBeenCalled();

  await Promise.resolve();

  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test('live view subscriptions cancel same-tick release when remounted', async () => {
  const unsubscribe = vi.fn();
  const subscribeById = vi.fn(() => unsubscribe);
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById,
    },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const postRef = client.ref<Post>('Post', 'post-1', PostView);

  const disposeA = client.subscribeLiveView(PostView, postRef);
  disposeA();
  const disposeB = client.subscribeLiveView(PostView, postRef);

  await Promise.resolve();

  expect(subscribeById).toHaveBeenCalledTimes(1);
  expect(unsubscribe).not.toHaveBeenCalled();

  disposeB();
  expect(unsubscribe).not.toHaveBeenCalled();

  await Promise.resolve();

  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test('live delete events remove records from lists', () => {
  let handlers: any;
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeById: vi.fn((_type, _id, _select, _args, nextHandlers) => {
        handlers = nextHandlers;
        return vi.fn();
      }),
    },
    types: [{ type: 'Post' }],
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      content: 'Apple',
      id: 'post-1',
    },
    new Set(['__typename', 'content', 'id']),
  );
  client.store.setList('posts', { ids: [postId] });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const dispose = client.subscribeLiveView(PostView, postRef);

  handlers.onDelete('post-1');

  expect(client.store.read(postId)).toBeUndefined();
  expect(client.store.getList('posts')).toEqual([]);

  dispose();
});

test('passes mixed live list selections and their arguments to the transport', () => {
  const PostView = view<Post>()({ content: true });
  const FeedView = view<Post | User>()({
    ...viewFor('Post', PostView),
    ...viewFor('User', view<User>()({ name: { args: { locale: 'en' } } })),
  });
  const subscribeConnection = vi.fn(() => vi.fn());
  const client = createClient({
    roots: {},
    transport: { fetchById: async () => [], mixedLists: ['feed'], subscribeConnection },
    types: [],
  });

  const dispose = client.subscribeLiveListView(FeedView, {
    args: { first: 10, query: 'fate' },
    field: 'feed',
    key: 'feed',
    owner: 'feed',
    procedure: 'feed',
    root: true,
    type: 'FeedItem',
  });

  expect(subscribeConnection).toHaveBeenCalledExactlyOnceWith(
    'feed',
    'FeedItem',
    { query: 'fate' },
    getSelectionPlan(FeedView, null).paths,
    { 'fate_type_4_User_name:name:User': { locale: 'en' } },
    expect.objectContaining({ onEvent: expect.any(Function) }),
  );
  dispose();
});

test.each([false, true])(
  'a shared mixed live subscription refreshes the widest mounted window (larger first: %s)',
  async (largerFirst) => {
    const FeedView = view<Post | User>()({
      ...viewFor('Post', view<Post>()({ content: true })),
      ...viewFor('User', view<User>()({ name: true })),
    });
    let head = 'old';
    const fetchList = vi.fn<NonNullable<Transport['fetchList']>>(
      async (_procedure, _selection, args) => {
        const nodes = [
          { __typename: 'Post', content: head, id: head },
          { __typename: 'User', id: 'user', name: 'User' },
          { __typename: 'Post', content: 'Last', id: 'last' },
        ];
        const first = args?.first as number;
        return {
          items: nodes.slice(0, first).map((node) => ({ cursor: node.id, node })),
          pagination: { hasNext: first < nodes.length, hasPrevious: false },
        };
      },
    );
    const unsubscribe = vi.fn();
    const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(
      () => unsubscribe,
    );
    const roots = {
      feed: clientRoot<{ items: Array<{ node: Post | User }> }, 'FeedItem'>('FeedItem'),
    };
    const client = createClient<[typeof roots, Record<never, never>]>({
      roots,
      transport: {
        fetchById: async () => [],
        fetchList,
        mixedLists: ['feed'],
        subscribeConnection,
      },
      types: [
        { type: 'Post' },
        { type: 'User' },
        { possibleTypes: ['Post', 'User'], type: 'FeedItem' },
      ],
    });
    const request = (first: number) => ({
      feed: { args: { first, query: 'visible' }, list: FeedView },
    });
    const small = await client.request(request(1));
    const large = await client.request(request(3));
    const subscribe = (feed: typeof small.feed) =>
      client.subscribeLiveListView(
        FeedView,
        (feed as typeof feed & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag],
      );
    const [first, second] = largerFirst ? [large, small] : [small, large];
    const disposeFirst = subscribe(first.feed);
    const disposeSecond = subscribe(second.feed);
    const disposeLarge = largerFirst ? disposeFirst : disposeSecond;
    const ids = (size: number) => client.getRequestResult(request(size)).feed.map(({ id }) => id);
    try {
      expect(subscribeConnection).toHaveBeenCalledTimes(1);
      expect(ids(1)).toEqual(['old']);
      expect(ids(3)).toEqual(['old', 'user', 'last']);
      const handlers = subscribeConnection.mock.calls[0]![5];
      fetchList.mockClear();

      head = 'new';
      handlers.onEvent({ type: 'invalidate' });
      await vi.waitFor(() => expect(ids(1)).toEqual(['new']));
      expect(ids(3)).toEqual(['new', 'user', 'last']);
      expect(fetchList).toHaveBeenCalledExactlyOnceWith('feed', expect.any(Set), {
        first: 3,
        query: 'visible',
      });

      disposeLarge();
      await Promise.resolve();
      expect(unsubscribe).not.toHaveBeenCalled();
      fetchList.mockClear();
      head = 'latest';
      handlers.onEvent({ type: 'invalidate' });
      await vi.waitFor(() => expect(ids(1)).toEqual(['latest']));
      expect(fetchList).toHaveBeenCalledExactlyOnceWith('feed', expect.any(Set), {
        first: 1,
        query: 'visible',
      });
    } finally {
      disposeFirst();
      disposeSecond();
    }
    await Promise.resolve();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  },
);

test('live list subscriptions connection events', () => {
  let handlers: any;
  const subscribeConnection = vi.fn(
    (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
      handlers = nextHandlers;
      return vi.fn();
    },
  );
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection,
    },
    types: [{ type: 'Post' }],
  });

  const postOneId = toEntityId('Post', 'post-1');
  client.store.merge(
    postOneId,
    {
      __typename: 'Post',
      content: 'Apple',
      id: 'post-1',
    },
    new Set(['__typename', 'content', 'id']),
  );
  client.store.setList('posts', {
    cursors: ['cursor-1'],
    ids: [postOneId],
    pagination: {
      hasNext: false,
      hasPrevious: false,
    },
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const dispose = client.subscribeLiveListView(PostView, {
    args: { after: 'cursor-1', categoryId: 'fruit', first: 10 },
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  expect(subscribeConnection).toHaveBeenCalledWith(
    'posts',
    'Post',
    { categoryId: 'fruit' },
    expect.any(Set),
    undefined,
    expect.objectContaining({
      onError: expect.any(Function),
      onEvent: expect.any(Function),
    }),
  );

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Post',
        content: 'Banana',
        id: 'post-2',
      },
    },
    nodeType: 'Post',
    type: 'appendEdge',
  });

  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-1', 'cursor-2'],
    ids: [postOneId, toEntityId('Post', 'post-2')],
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-0',
      node: {
        __typename: 'Post',
        content: 'Apricot',
        id: 'post-0',
      },
    },
    nodeType: 'Post',
    targetCursor: 'cursor-1',
    type: 'insertEdgeBefore',
  });

  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-0', 'cursor-1', 'cursor-2'],
    ids: [toEntityId('Post', 'post-0'), postOneId, toEntityId('Post', 'post-2')],
  });

  handlers.onEvent({
    id: 'post-1',
    nodeType: 'Post',
    type: 'deleteEdge',
  });

  expect(client.store.read(postOneId)).toMatchObject({ content: 'Apple' });
  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-0', 'cursor-2'],
    ids: [toEntityId('Post', 'post-0'), toEntityId('Post', 'post-2')],
  });

  dispose();
});

test('live list append visibly extends an unexhausted connection as a pending edge', () => {
  let handlers: any;
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Post' }],
  });

  const postOneId = toEntityId('Post', 'post-1');
  client.store.setList('posts', {
    cursors: ['cursor-1'],
    ids: [postOneId],
    pagination: {
      hasNext: true,
      hasPrevious: false,
    },
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  client.subscribeLiveListView(PostView, {
    field: 'posts',
    key: 'posts',
    live: { append: 'visible' },
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Post',
        content: 'Banana',
        id: 'post-2',
      },
    },
    nodeType: 'Post',
    type: 'appendEdge',
  });

  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-1'],
    ids: [postOneId],
    liveAfterIds: undefined,
    pagination: {
      hasNext: true,
      hasPrevious: false,
    },
    pendingAfterIds: [toEntityId('Post', 'post-2')],
  });
});

test('live list append fills underfull exhausted connection by default', () => {
  let handlers: any;
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Post' }],
  });

  const postOneId = toEntityId('Post', 'post-1');
  client.store.setList('posts', {
    cursors: ['cursor-1'],
    ids: [postOneId],
    pagination: {
      hasNext: false,
      hasPrevious: false,
    },
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  client.subscribeLiveListView(PostView, {
    args: { first: 2 },
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Post',
        content: 'Banana',
        id: 'post-2',
      },
    },
    nodeType: 'Post',
    type: 'appendEdge',
  });

  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-1', 'cursor-2'],
    ids: [postOneId, toEntityId('Post', 'post-2')],
    liveAfterIds: undefined,
    pagination: {
      hasNext: false,
      hasPrevious: false,
    },
    pendingAfterIds: undefined,
  });
});

test('live list append exposes next page when exhausted connection is full', () => {
  let handlers: any;
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Post' }],
  });

  const postOneId = toEntityId('Post', 'post-1');
  client.store.setList('posts', {
    cursors: ['cursor-1'],
    ids: [postOneId],
    pagination: {
      hasNext: false,
      hasPrevious: false,
    },
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  client.subscribeLiveListView(PostView, {
    args: { first: 1 },
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Post',
        content: 'Banana',
        id: 'post-2',
      },
    },
    nodeType: 'Post',
    type: 'appendEdge',
  });

  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-1'],
    ids: [postOneId],
    liveAfterIds: [toEntityId('Post', 'post-2')],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-1',
    },
    pendingAfterIds: undefined,
  });
});

test('live nested list changes keep the owner field in sync', () => {
  let handlers: any;
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const postId = toEntityId('Post', 'post-1');
  const commentOneId = toEntityId('Comment', 'comment-1');
  const listKey = getListKey(postId, 'comments');
  client.store.merge(
    commentOneId,
    {
      __typename: 'Comment',
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'content', 'id']),
  );
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([commentOneId]),
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );
  client.store.setList(listKey, {
    cursors: ['cursor-1'],
    ids: [commentOneId],
    pagination: {
      hasNext: false,
      hasPrevious: false,
    },
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  client.subscribeLiveListView(CommentView, {
    args: { first: 2, id: 'post-1' },
    field: 'comments',
    key: listKey,
    owner: postId,
    procedure: 'Post.comments',
    root: false,
    type: 'Comment',
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Comment',
        content: 'Banana',
        id: 'comment-2',
      },
    },
    nodeType: 'Comment',
    type: 'appendEdge',
  });

  const commentTwoId = toEntityId('Comment', 'comment-2');
  expect(client.store.getList(listKey)).toEqual([commentOneId, commentTwoId]);
  expect(getNodeRefIds(client.store.read(postId)?.comments)).toEqual([commentOneId, commentTwoId]);

  handlers.onEvent({
    id: 'comment-1',
    nodeType: 'Comment',
    type: 'deleteEdge',
  });

  expect(client.store.getList(listKey)).toEqual([commentTwoId]);
  expect(getNodeRefIds(client.store.read(postId)?.comments)).toEqual([commentTwoId]);
});

test('derives empty nested connection types from the schema', () => {
  const subscribeConnection = vi.fn(() => vi.fn());
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection,
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });
  const PostView = view<Post>()({
    comments: {
      items: {
        node: CommentView,
      },
    },
    id: true,
  });
  const plan = getSelectionPlan(PostView, null);

  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: [],
      id: 'post-1',
    },
    plan.paths,
    plan,
  );

  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );
  const metadata = (post.comments as AnyRecord)[ConnectionTag as any] as ConnectionMetadata;

  expect(metadata.type).toBe('Comment');

  client.subscribeLiveListView(CommentView, metadata);

  expect(subscribeConnection).toHaveBeenCalledWith(
    'Post.comments',
    'Comment',
    { id: 'post-1' },
    expect.any(Set),
    undefined,
    expect.objectContaining({
      onError: expect.any(Function),
      onEvent: expect.any(Function),
    }),
  );
});

test('hidden live nested list appends do not leak into the owner field', () => {
  let handlers: any;
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const postId = toEntityId('Post', 'post-1');
  const commentOneId = toEntityId('Comment', 'comment-1');
  const listKey = getListKey(postId, 'comments');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([commentOneId]),
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );
  client.store.setList(listKey, {
    cursors: ['cursor-1'],
    ids: [commentOneId],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-1',
    },
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  client.subscribeLiveListView(CommentView, {
    args: { first: 1, id: 'post-1' },
    field: 'comments',
    key: listKey,
    owner: postId,
    procedure: 'Post.comments',
    root: false,
    type: 'Comment',
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Comment',
        content: 'Banana',
        id: 'comment-2',
      },
    },
    nodeType: 'Comment',
    type: 'appendEdge',
  });

  expect(client.store.getListState(listKey)).toMatchObject({
    ids: [commentOneId],
    liveAfterIds: [toEntityId('Comment', 'comment-2')],
  });
  expect(getNodeRefIds(client.store.read(postId)?.comments)).toEqual([commentOneId]);
});

test('live list append preserves unexhausted edge by default', () => {
  let handlers: any;
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Post' }],
  });

  const postOneId = toEntityId('Post', 'post-1');
  client.store.setList('posts', {
    cursors: ['cursor-1'],
    ids: [postOneId],
    pagination: {
      hasNext: true,
      hasPrevious: false,
    },
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  client.subscribeLiveListView(PostView, {
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Post',
        content: 'Banana',
        id: 'post-2',
      },
    },
    nodeType: 'Post',
    type: 'appendEdge',
  });

  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-1'],
    ids: [postOneId],
    liveAfterIds: [toEntityId('Post', 'post-2')],
    pendingAfterIds: undefined,
  });
});

test('live visible append preserves an existing pending trailing edge across load more', async () => {
  let handlers: any;
  const fetchList = vi.fn().mockResolvedValue({
    items: [
      {
        cursor: 'cursor-3',
        node: {
          __typename: 'Comment',
          content: 'Cherry',
          id: 'comment-3',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  });
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Comment' }],
  });

  const commentOneId = toEntityId('Comment', 'comment-1');
  const commentTwoId = toEntityId('Comment', 'comment-2');
  client.store.setList('comments', {
    cursors: ['cursor-1'],
    ids: [commentOneId],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-1',
    },
    pendingAfterIds: [commentTwoId],
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });
  const metadata = {
    args: { first: 1 },
    field: 'comments',
    key: 'comments',
    live: { append: 'visible' },
    owner: 'comments',
    procedure: 'comments',
    root: true,
    type: 'Comment',
  } satisfies ConnectionMetadata;

  client.subscribeLiveListView(CommentView, metadata);

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Comment',
        content: 'Banana',
        id: 'comment-2',
      },
    },
    nodeType: 'Comment',
    type: 'appendEdge',
  });

  expect(client.store.getListState('comments')).toMatchObject({
    ids: [commentOneId],
    pendingAfterIds: [commentTwoId],
  });

  await client.loadConnection(CommentView, metadata, { after: 'cursor-1', first: 1 });

  expect(client.store.getListState('comments')).toMatchObject({
    ids: [commentOneId, toEntityId('Comment', 'comment-3')],
    pendingAfterIds: [commentTwoId],
  });
});

test('live visible append keeps remote trailing edge after loaded pages', async () => {
  let handlers: any;
  const fetchList = vi.fn().mockResolvedValue({
    items: [
      {
        cursor: 'cursor-3',
        node: {
          __typename: 'Comment',
          content: 'Cherry',
          id: 'comment-3',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  });
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Comment' }],
  });

  const commentOneId = toEntityId('Comment', 'comment-1');
  client.store.setList('comments', {
    cursors: ['cursor-1'],
    ids: [commentOneId],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-1',
    },
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });
  const metadata = {
    args: { first: 1 },
    field: 'comments',
    key: 'comments',
    live: { append: 'visible' },
    owner: 'comments',
    procedure: 'comments',
    root: true,
    type: 'Comment',
  } satisfies ConnectionMetadata;

  client.subscribeLiveListView(CommentView, metadata);

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Comment',
        content: 'Banana',
        id: 'comment-2',
      },
    },
    nodeType: 'Comment',
    type: 'appendEdge',
  });

  const commentTwoId = toEntityId('Comment', 'comment-2');
  expect(client.store.getListState('comments')).toMatchObject({
    ids: [commentOneId],
    pendingAfterIds: [commentTwoId],
  });

  await client.loadConnection(CommentView, metadata, { after: 'cursor-1', first: 1 });

  expect(client.store.getListState('comments')).toMatchObject({
    ids: [commentOneId, toEntityId('Comment', 'comment-3')],
    pendingAfterIds: [commentTwoId],
  });
});

test('root list connection identity ignores page size arguments', () => {
  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const PostConnectionView = {
    items: {
      node: PostView,
    },
  };

  const firstPage = createRequestDescriptor(
    {
      posts: { args: { categoryId: 'fruit', first: 10 }, list: PostConnectionView },
    },
    () => 'Post',
  );
  const secondPage = createRequestDescriptor(
    {
      posts: { args: { categoryId: 'fruit', first: 20 }, list: PostConnectionView },
    },
    () => 'Post',
  );
  const differentFilter = createRequestDescriptor(
    {
      posts: { args: { categoryId: 'vegetable', first: 10 }, list: PostConnectionView },
    },
    () => 'Post',
  );

  const firstList = firstPage.items[0];
  const secondList = secondPage.items[0];
  const filteredList = differentFilter.items[0];
  if (firstList?.kind !== 'list' || secondList?.kind !== 'list' || filteredList?.kind !== 'list') {
    throw new Error('Expected list descriptors.');
  }

  expect(firstList.listKey).toBe(secondList.listKey);
  expect(firstPage.key).not.toBe(secondPage.key);
  expect(firstList.listKey).not.toBe(filteredList.listKey);
});

test('cache-first root lists fetch when the requested page is not covered', async () => {
  const fetchList = vi
    .fn()
    .mockResolvedValueOnce({
      items: [
        {
          cursor: 'cursor-1',
          node: { __typename: 'Post', content: 'Apple', id: 'post-1' },
        },
      ],
      pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-1' },
    })
    .mockResolvedValueOnce({
      items: [
        {
          cursor: 'cursor-1',
          node: { __typename: 'Post', content: 'Apple', id: 'post-1' },
        },
        {
          cursor: 'cursor-2',
          node: { __typename: 'Post', content: 'Banana', id: 'post-2' },
        },
      ],
      pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-2' },
    })
    .mockResolvedValueOnce({
      items: [
        {
          cursor: 'cursor-3',
          node: { __typename: 'Post', content: 'Cherry', id: 'post-3' },
        },
      ],
      pagination: { hasNext: false, hasPrevious: true, previousCursor: 'cursor-3' },
    });

  const client = createClient({
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const PostConnectionView = {
    items: {
      cursor: true,
      node: PostView,
    },
    pagination: {
      hasNext: true,
      hasPrevious: true,
      nextCursor: true,
      previousCursor: true,
    },
  };

  await client.request({
    posts: { args: { first: 1 }, list: PostConnectionView },
  });

  await client.request({
    posts: { args: { first: 2 }, list: PostConnectionView },
  });

  await client.request({
    posts: { args: { last: 1 }, list: PostConnectionView },
  });

  expect(fetchList).toHaveBeenCalledTimes(3);
  expect(fetchList).toHaveBeenNthCalledWith(2, 'posts', new Set(['content', 'id']), { first: 2 });
  expect(fetchList).toHaveBeenNthCalledWith(3, 'posts', new Set(['content', 'id']), { last: 1 });
});

test('live connection inserts invalidate when the target cursor is not loaded', async () => {
  let handlers: any;
  const fetchList = vi.fn(async () => ({
    items: [
      {
        cursor: 'cursor-1',
        node: {
          __typename: 'Post',
          content: 'Apple',
          id: 'post-1',
        },
      },
      {
        cursor: 'cursor-2',
        node: {
          __typename: 'Post',
          content: 'Banana',
          id: 'post-2',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Post' }],
  });

  client.store.setList('posts', {
    cursors: ['cursor-1'],
    ids: [toEntityId('Post', 'post-1')],
    pagination: {
      hasNext: true,
      hasPrevious: false,
    },
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  client.subscribeLiveListView(PostView, {
    args: { first: 1 },
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  handlers.onEvent({
    edge: {
      cursor: 'cursor-2',
      node: {
        __typename: 'Post',
        content: 'Banana',
        id: 'post-2',
      },
    },
    nodeType: 'Post',
    targetCursor: 'missing-cursor',
    type: 'insertEdgeAfter',
  });

  await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(1));
  expect(client.store.getListState('posts')).toMatchObject({
    cursors: ['cursor-1', 'cursor-2'],
    ids: [toEntityId('Post', 'post-1'), toEntityId('Post', 'post-2')],
  });
});

test.each([false, true])(
  'coalesces live invalidations while a read is pending (dispose: %s)',
  async (dispose) => {
    const gate = Promise.withResolvers<void>();
    const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(
      () => () => {},
    );
    let head = 'first';
    const fetchList = vi.fn(async () => {
      const id = head;
      await gate.promise;
      return {
        items: [{ cursor: id, node: { __typename: 'Post', id } }],
        pagination: { hasNext: false, hasPrevious: false },
      };
    });
    const client = createClient({
      roots: {},
      transport: { fetchById: async () => [], fetchList, subscribeConnection },
      types: [{ type: 'Post' }],
    });
    const stop = client.subscribeLiveListView(view<Post>()({ id: true }), {
      field: 'posts',
      key: 'posts',
      owner: 'posts',
      procedure: 'posts',
      root: true,
      type: 'Post',
    });
    const invalidate = () => subscribeConnection.mock.calls[0][5].onEvent({ type: 'invalidate' });
    invalidate();
    await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 9; i++) {
      invalidate();
    }
    head = 'latest';
    if (dispose) {
      stop();
    }
    gate.resolve();
    await vi.waitFor(() =>
      expect(client.store.getListState('posts')?.ids).toEqual([
        dispose ? 'Post:first' : 'Post:latest',
      ]),
    );
    expect(fetchList).toHaveBeenCalledTimes(dispose ? 1 : 2);
    stop();
  },
);

test('keeps the cached list when overlapping live refreshes fail', async () => {
  let invalidate: (() => void) | undefined;
  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: {
      fetchById: async () => [],
      fetchList: async () => {
        throw new Error('Unavailable');
      },
      subscribeConnection: (_procedure, _type, _args, _select, _selectionArgs, handlers) => {
        invalidate = () => handlers.onEvent({ type: 'invalidate' });
        return () => {};
      },
    },
    types: [{ type: 'Post' }],
  });
  const ids = [toEntityId('Post', 'post-old')];
  client.store.setList('posts', { ids });
  const dispose = client.subscribeLiveListView(view<Post>()({ id: true }), {
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  invalidate!();
  invalidate!();
  await vi.waitFor(() => expect(onLiveError).toHaveBeenCalledTimes(2));
  expect(client.store.getListState('posts')?.ids).toEqual(ids);
  dispose();
});

test('reconnect recovery bypasses a stalled invalidation and survives its late failure', async () => {
  let handlers: any;
  const pending: Array<{
    reject: (error: Error) => void;
    resolve: (value: {
      items: Array<{ cursor: string; node: AnyRecord }>;
      pagination: { hasNext: boolean; hasPrevious: boolean };
    }) => void;
  }> = [];
  const fetchList = vi.fn(
    () =>
      new Promise<{
        items: Array<{ cursor: string; node: AnyRecord }>;
        pagination: { hasNext: boolean; hasPrevious: boolean };
      }>((resolve, reject) => {
        pending.push({ reject, resolve });
      }),
  );
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      subscribeConnection: vi.fn(
        (_procedure, _type, _args, _select, _selectionArgs, nextHandlers) => {
          handlers = nextHandlers;
          return vi.fn();
        },
      ),
    },
    types: [{ type: 'Post' }],
  });

  client.store.setList('posts', {
    cursors: ['cursor-old'],
    ids: [toEntityId('Post', 'post-old')],
    pagination: {
      hasNext: false,
      hasPrevious: false,
    },
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  client.subscribeLiveListView(PostView, {
    field: 'posts',
    key: 'posts',
    owner: 'posts',
    procedure: 'posts',
    root: true,
    type: 'Post',
  });

  handlers.onEvent({ type: 'invalidate' });
  handlers.onEvent({ type: 'invalidate' });
  const recovery = handlers.onRecover(new AbortController().signal);

  await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2));

  pending[1]!.resolve({
    items: [
      {
        cursor: 'cursor-new',
        node: {
          __typename: 'Post',
          content: 'New',
          id: 'post-new',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  });

  await vi.waitFor(() =>
    expect(client.store.getListState('posts')).toMatchObject({
      ids: [toEntityId('Post', 'post-new')],
    }),
  );

  await recovery;
  pending[0]!.reject(new Error('stale failure'));
  await Promise.resolve();

  expect(client.store.getListState('posts')).toMatchObject({
    ids: [toEntityId('Post', 'post-new')],
  });
});

test(`'readView' returns the selected fields`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      content: 'Apple Banana',
      id: 'post-1',
    },
    new Set(['__typename', 'content', 'id']),
  );

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  const postRef = client.ref<Post>('Post', 'post-1', PostView);

  const result = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );

  expectTypeOf(result).toEqualTypeOf<
    Readonly<{
      __typename: 'Post';
      content: string;
      id: string;
      [ViewsTag]: Set<string>;
    }>
  >();

  expect(result).toEqual({
    __typename: 'Post',
    content: 'Apple Banana',
    id: 'post-1',
  });
});

test(`'readView' returns view refs when views are used`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
  });

  const commentAId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentAId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const commentBId = toEntityId('Comment', 'comment-2');
  client.store.merge(
    commentBId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Banana',
      id: 'comment-2',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([commentAId, commentBId]),
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  const PostView = view<Post>()({
    comments: {
      items: {
        node: CommentView,
      },
    },
    id: true,
  });

  const postRef = client.ref<Post>('Post', 'post-1', PostView);

  const result = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );

  expect(result.id).toBe('post-1');
  expect(result.comments?.items).toHaveLength(2);

  const [commentA, commentB] = result.comments.items;
  expect(commentA.node).toEqual({
    __typename: 'Comment',
    id: 'comment-1',
  });
  expect(commentA.node[ViewsTag]).toEqual(tagsFor(CommentView));

  expect(commentB.node).toEqual({
    __typename: 'Comment',
    id: 'comment-2',
  });
  expect(commentB.node[ViewsTag]).toEqual(tagsFor(CommentView));
});

test(`'readView' returns null for nullable view selections`, () => {
  type Category = { __typename: 'Category'; id: string };
  type PostWithCategory = { __typename: 'Post'; category: Category | null; id: string };

  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ fields: { category: { type: 'Category' } }, type: 'Post' }, { type: 'Category' }],
  });

  const CategoryView = view<Category>()({ id: true });
  const PostView = view<PostWithCategory>()({
    category: CategoryView,
    id: true,
  });

  const plan = getSelectionPlan(PostView, null);

  client.write('Post', { __typename: 'Post', category: null, id: 'post-1' }, plan.paths, plan);

  const postRef = client.ref<PostWithCategory>('Post', 'post-1', PostView);
  const result = unwrap(
    client.readView<PostWithCategory, SelectionOf<typeof PostView>, typeof PostView>(
      PostView,
      postRef,
    ),
  );

  expect(result.category).toBeNull();
});

test(`'readView' returns selected fields from plain nested objects`, () => {
  type UserWithProfile = {
    __typename: 'User';
    id: string;
    profile: {
      bio: string;
      location: string;
    };
  };

  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ type: 'User' }],
  });

  const UserView = view<UserWithProfile>()({
    id: true,
    profile: {
      bio: true,
    },
  });

  const plan = getSelectionPlan(UserView, null);
  client.write(
    'User',
    {
      __typename: 'User',
      id: 'user-1',
      profile: {
        bio: 'Likes apples',
        location: 'Tokyo',
      },
    },
    plan.paths,
    plan,
  );

  const userRef = client.ref<UserWithProfile>('User', 'user-1', UserView);
  const result = unwrap(
    client.readView<UserWithProfile, SelectionOf<typeof UserView>, typeof UserView>(
      UserView,
      userRef,
    ),
  );

  expect(result.profile).toEqual({ bio: 'Likes apples' });
});

test(`'readView' returns view refs for list selections`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
  });

  const commentId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([commentId]),
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  const PostView = view<Post>()({
    comments: CommentView,
    id: true,
  });

  const postRef = client.ref<Post>('Post', 'post-1', PostView);

  const result = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );

  expect(result.id).toBe('post-1');
  expect(result.comments).toHaveLength(1);

  const comment = result.comments?.[0];
  expect(comment).toEqual({
    __typename: 'Comment',
    id: 'comment-1',
  });

  expect(comment[ViewsTag]).toEqual(tagsFor(CommentView));
});

test(`'readView' returns only directly selected fields when view spreads are used`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
  });

  const commentId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([commentId]),
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );

  const CommentMetaView = view<Comment>()({
    id: true,
  });

  const CommentContentView = view<Comment>()({
    content: true,
  });

  const PostView = view<Post>()({
    comments: {
      items: {
        node: {
          ...CommentMetaView,
          ...CommentContentView,

          content: true,
        },
      },
    },
    id: true,
  });

  const postRef = client.ref<Post>('Post', 'post-1', PostView);

  const result = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );

  expect(result.id).toBe('post-1');
  expect(result.comments?.items).toHaveLength(1);
  const comment = result.comments?.items?.[0]?.node;
  expect(comment).toEqual({
    __typename: 'Comment',
    content: 'Apple',
    id: 'comment-1',
  });

  expect(comment[ViewsTag]).toEqual(tagsFor(CommentMetaView, CommentContentView));
});

test(`'readView' resolves object references and their views`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ type: 'Comment' }, { type: 'User' }],
  });

  const authorId = toEntityId('User', 'user-1');
  client.store.merge(
    authorId,
    {
      __typename: 'User',
      id: 'user-1',
      name: 'Banana Appleseed',
    },
    new Set(['__typename', 'id', 'name']),
  );

  const commentAId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentAId,
    {
      __typename: 'Comment',
      author: createNodeRef(authorId),
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const UserView = view<User>()({
    name: true,
  });

  const CommentView = view<Comment>()({
    author: UserView,
    content: true,
    id: true,
  });

  const commentRef = client.ref<Comment>('Comment', 'comment-1', CommentView);

  const result = unwrap(
    client.readView<Comment, SelectionOf<typeof CommentView>, typeof CommentView>(
      CommentView,
      commentRef,
    ),
  );

  expect(result.id).toBe('comment-1');
  expect(result.author).toEqual({
    __typename: 'User',
    id: 'user-1',
  });

  expect(result.author?.[ViewsTag]).toEqual(tagsFor(UserView));
});

test(`'readView' resolves fields only if the ref contains the expected views`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        type: 'Post',
      },
    ],
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      content: 'Apple Banana',
      id: 'post-1',
    },
    new Set(['__typename', 'content', 'id']),
  );

  const PostContentView = view<Post>()({
    content: true,
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  const postRef = client.ref<Post>('Post', 'post-1', PostContentView);

  type PostContentSelection = SelectionOf<typeof PostContentView>;
  const resultA = unwrap(
    client.readView<Post, PostContentSelection, typeof PostContentView>(PostContentView, postRef),
  );

  // @ts-expect-error `id` was not selected in the view.
  expect(resultA.id).toBeUndefined();
  expect(resultA.content).toBe('Apple Banana');

  // `postRef` contains a ref to `PostContentView`, not `PostView`.
  expect(() =>
    client.readView<Post, PostContentSelection, typeof PostView>(PostView, postRef),
  ).toThrowError(/Invalid view reference/);

  const FullPostView = {
    ...PostView,
    ...PostContentView,
  };

  type FullPostSelection = { content: true; id: true };

  const fullPostRef = client.ref<Post>('Post', 'post-1', FullPostView);
  const resultC = unwrap(
    client.readView<Post, FullPostSelection, View<Post, FullPostSelection>>(
      FullPostView as typeof PostView,
      fullPostRef,
    ),
  );

  expect(resultC.id).toBe('post-1');
  expect(resultC.content).toBe('Apple Banana');
});

test(`'delete' removes an entity and cleans references`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
  });

  const commentId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([commentId]),
      content: 'Post content',
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'content', 'id']),
  );

  client.store.setList('comments', {
    cursors: ['cursor-1'],
    ids: [commentId],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-2',
    },
  });

  const initialList = client.store.getList('comments');
  if (!initialList) {
    throw new Error('Expected initial list to be defined');
  }

  const initialState = client.store.getListState('comments');
  expect(initialState).toEqual({
    cursors: ['cursor-1'],
    ids: [commentId],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-2',
    },
  });

  const rollback = client.store.optimisticUpdate(() => client.deleteRecord('Comment', 'comment-1'));

  expect(client.store.read(commentId)).toBeUndefined();

  const updatedPost = client.store.read(postId);
  expect(updatedPost?.comments).toEqual([]);
  expect(client.store.getList('comments')).toEqual([]);

  rollback();

  const restoredComment = client.store.read(commentId);
  expect(restoredComment).toMatchObject({ id: 'comment-1' });

  const restoredPost = client.store.read(postId);
  expect(getNodeRefIds(restoredPost?.comments)).toEqual([commentId]);
  expect(client.store.getList('comments')).toEqual([commentId]);

  const restoredList = client.store.getList('comments');
  if (!restoredList) {
    throw new Error('Expected restored list to be defined');
  }

  expect(restoredList).toEqual(initialList);

  const restoredState = client.store.getListState('comments');
  expect(restoredState).toEqual(initialState);
});

test(`failed delete mutations restore pending list edges`, async () => {
  const mutate = vi.fn(async () => {
    throw new FateRequestError('VALIDATION_ERROR', 'Invalid delete.');
  });
  const mutations = {
    deleteComment: mutation<Comment, { id: string }, Comment>('Comment'),
  };
  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [{ type: 'Comment' }],
  });

  const commentId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Pending',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const pendingBeforeList = {
    ids: [toEntityId('Comment', 'comment-2')],
    pendingBeforeIds: [commentId],
  } satisfies List;
  const pendingAfterList = {
    ids: [toEntityId('Comment', 'comment-3')],
    pendingAfterIds: [commentId],
  } satisfies List;

  client.store.setList('before-comments', pendingBeforeList);
  client.store.setList('after-comments', pendingAfterList);

  const promise = client.mutations.deleteComment({
    delete: true,
    input: { id: 'comment-1' },
  });

  expect(client.store.read(commentId)).toBeUndefined();
  expect(client.store.getListState('before-comments')).toEqual({
    ids: [toEntityId('Comment', 'comment-2')],
    pendingBeforeIds: [],
  });
  expect(client.store.getListState('after-comments')).toEqual({
    ids: [toEntityId('Comment', 'comment-3')],
    pendingAfterIds: [],
  });

  const { error, result } = await promise;

  expect(error).toBeInstanceOf(FateRequestError);
  expect(result).toBeUndefined();
  expect(client.store.read(commentId)).toMatchObject({
    content: 'Pending',
    id: 'comment-1',
  });
  expect(client.store.getListState('before-comments')).toEqual(pendingBeforeList);
  expect(client.store.getListState('after-comments')).toEqual(pendingAfterList);
});

test(`delete mutations can select a view and update related entities`, async () => {
  const mutate = vi.fn(async (_key, input: { id: string }, select: Set<string>) => {
    expect([...select]).toEqual(expect.arrayContaining(['id', 'post.commentCount']));

    return {
      __typename: 'Comment',
      id: input.id,
      post: {
        __typename: 'Post',
        commentCount: 1,
        id: 'post-1',
      },
    };
  });

  const mutations = {
    deleteComment: mutation<Comment, { id: string }, Comment>('Comment'),
  };
  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    transport: {
      async fetchById() {
        return [];
      },
      // @ts-expect-error This fixture implements only the mutation exercised by the test.
      mutate,
    },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { post: { type: 'Post' } }, type: 'Comment' },
    ],
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      commentCount: 2,
      comments: [],
      content: 'Banana',
      id: 'post-1',
    },
    new Set(['__typename', 'commentCount', 'comments', 'content', 'id']),
  );

  const commentId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Nice post',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  await client.mutations.deleteComment({
    delete: true,
    input: { id: 'comment-1' },
    view: view<Comment>()({
      id: true,
      post: view<Post>()({ commentCount: true }),
    }),
  });

  expect(mutate).toHaveBeenCalledTimes(1);
  expect(client.store.read(postId)?.commentCount).toBe(1);
  expect(client.store.read(commentId)).toBeUndefined();
});

test(`'readView' resolves nested selections without view spreads`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ type: 'Comment' }, { type: 'User' }],
  });

  const authorId = toEntityId('User', 'user-1');
  client.store.merge(
    authorId,
    {
      __typename: 'User',
      id: 'user-1',
      name: 'Banana Appleseed',
    },
    new Set(['__typename', 'id', 'name']),
  );

  const commentId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentId,
    {
      __typename: 'Comment',
      author: createNodeRef(authorId),
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const CommentView = view<Comment>()({
    author: {
      id: true,
      name: true,
    },
    content: true,
    id: true,
  });

  const commentRef = client.ref<Comment>('Comment', 'comment-1', CommentView);

  const result = unwrap(
    client.readView<Comment, SelectionOf<typeof CommentView>, typeof CommentView>(
      CommentView,
      commentRef,
    ),
  );

  expect(result.id).toBe('comment-1');
  expect(result.content).toBe('Apple');
  expect(result.author).toEqual({
    __typename: 'User',
    id: 'user-1',
    name: 'Banana Appleseed',
  });
});

test('mutations write their responses into the store', async () => {
  type UpdateUserInput = { id: string; name: string };
  type UpdateUserResult = { __typename: 'User'; id: string; name: string };

  const mutations = {
    updateUser: mutation<User, UpdateUserInput, UpdateUserResult>('User'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    transport: {
      async fetchById() {
        return [];
      },
      // @ts-expect-error This fixture implements only the mutation exercised by the test.
      mutate: vi.fn(async (procedure: string, input: UpdateUserInput, select: Set<string>) => {
        expect(procedure).toBe('updateUser');
        expect(input).toEqual({ id: 'user-1', name: 'Banana' });
        expect(new Set(select)).toEqual(new Set(['id', 'name']));
        return {
          __typename: 'User',
          id: 'user-1',
          name: 'Banana',
        } satisfies UpdateUserResult;
      }),
    },
    types: [{ type: 'User' }],
  });

  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const { error, result } = await client.mutations.updateUser({
    input: { id: 'user-1', name: 'Banana' },
    view: UserView,
  });

  expect(result).toEqual({ __typename: 'User', id: 'user-1', name: 'Banana' });
  expect(error).toBeUndefined();
  expect(client.store.read(toEntityId('User', 'user-1'))).toMatchObject({
    id: 'user-1',
    name: 'Banana',
  });
});

test('mutations apply optimistic updates before resolving', async () => {
  type UpdateUserInput = { id: string; name: string };
  type UpdateUserResult = { __typename: 'User'; id: string; name: string };

  let resolveMutation: ((value: UpdateUserResult) => void) | undefined;

  const mutations = {
    updateUser: mutation<User, UpdateUserInput, UpdateUserResult>('User'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    transport: {
      async fetchById() {
        return [];
      },
      // @ts-expect-error This fixture implements only the mutation exercised by the test.
      mutate: vi.fn(
        () =>
          new Promise<UpdateUserResult>((resolve) => {
            resolveMutation = resolve;
          }),
      ),
    },
    types: [{ type: 'User' }],
  });

  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const promise = client.mutations.updateUser({
    input: { id: 'user-1', name: 'Server' },
    optimistic: { name: 'Optimistic' },
    view: UserView,
  });

  expect(client.store.read(toEntityId('User', 'user-1'))).toMatchObject({
    id: 'user-1',
    name: 'Optimistic',
  });

  resolveMutation?.({
    __typename: 'User',
    id: 'user-1',
    name: 'Server',
  });

  await promise;

  expect(client.store.read(toEntityId('User', 'user-1'))).toMatchObject({
    id: 'user-1',
    name: 'Server',
  });
});

test('optimistic updates stack when mutations resolve out of order', async () => {
  type UpdateLikesInput = { id: string };
  type UpdateLikesResult = { __typename: 'Post'; id: string; likes: number };

  let resolveLike: (() => void) | undefined;
  let serverLikes = 100;

  const mutations = {
    like: mutation<Post, UpdateLikesInput, UpdateLikesResult>('Post'),
    unlike: mutation<Post, UpdateLikesInput, UpdateLikesResult>('Post'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    transport: {
      async fetchById() {
        return [];
      },
      // @ts-expect-error This fixture implements only the mutation exercised by the test.
      mutate: vi.fn((key) => {
        if (key === 'like') {
          const { promise, resolve } = Promise.withResolvers<UpdateLikesResult>();
          resolveLike = () =>
            resolve({
              __typename: 'Post',
              id: 'post-1',
              likes: ++serverLikes,
            });
          return promise;
        }

        serverLikes = Math.max(serverLikes - 1, 0);
        return Promise.resolve({
          __typename: 'Post',
          id: 'post-1',
          likes: serverLikes,
        });
      }),
    },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    id: true,
    likes: true,
  });

  client.write(
    'Post',
    { __typename: 'Post', id: 'post-1', likes: serverLikes },
    new Set(['id', 'likes']),
  );

  const likePromise = client.mutations.like({
    input: { id: 'post-1' },
    optimistic: { likes: serverLikes + 1 },
    view: PostView,
  });

  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({ likes: 101 });

  const current = client.store.read(toEntityId('Post', 'post-1')) as Post;
  const unlikePromise = client.mutations.unlike({
    input: { id: 'post-1' },
    optimistic: { likes: Math.max(current.likes - 1, 0) },
    view: PostView,
  });

  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({ likes: 100 });

  await unlikePromise;
  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({ likes: 100 });

  resolveLike?.();
  await likePromise;

  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({ likes: 100 });
});

test('mutations roll back optimistic updates when requests fail', async () => {
  type UpdateUserInput = { id: string; name: string };
  type UpdateUserResult = { __typename: 'User'; id: string; name: string };

  const mutate = vi.fn(async () => {
    throw new Error('network error');
  });

  const mutations = {
    updateUser: mutation<User, UpdateUserInput, UpdateUserResult>('User'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [{ type: 'User' }],
  });

  const initialRecord = {
    __typename: 'User',
    id: 'user-1',
    name: 'Initial',
  } satisfies UpdateUserResult;

  client.store.merge(
    toEntityId('User', 'user-1'),
    initialRecord,
    new Set(['__typename', 'id', 'name']),
  );

  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const promise = client.mutations.updateUser({
    input: { id: 'user-1', name: 'Server' },
    optimistic: { name: 'Optimistic' },
    view: UserView,
  });

  expect(client.store.read(toEntityId('User', 'user-1'))).toMatchObject({
    id: 'user-1',
    name: 'Optimistic',
  });

  await expect(promise).rejects.toThrow('network error');

  expect(client.store.read(toEntityId('User', 'user-1'))).toMatchObject({
    id: 'user-1',
    name: 'Initial',
  });
});

test('mutations roll back optimistic writes when delete validation fails before the request', async () => {
  type DeleteCommentInput = { content: string };
  type DeleteCommentResult = { __typename: 'Comment'; content: string; id: string };

  const mutate = vi.fn();
  const mutations = {
    deleteComment: mutation<Comment, DeleteCommentInput, DeleteCommentResult>('Comment'),
  };
  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [{ type: 'Comment' }],
  });

  const promise = client.mutations.deleteComment({
    delete: true,
    input: { content: 'Pending' },
    optimistic: { content: 'Pending', id: 'comment-temp' },
  });

  await expect(promise).rejects.toThrow("requires an 'id' to delete");
  expect(mutate).not.toHaveBeenCalled();
  expect(client.store.read(toEntityId('Comment', 'comment-temp'))).toBeUndefined();
});

test('fate request errors with call-site status codes return at the call site', async () => {
  type UpdateUserMutationInput = { id: string; name: string };
  type UpdateUserMutationResult = { __typename: 'User'; id: string; name: string };
  const requestError = new FateRequestError('VALIDATION_ERROR', 'Invalid input.');
  const mutate = vi.fn(async () => {
    throw requestError;
  });
  const mutations = {
    updateUser: mutation<User, UpdateUserMutationInput, UpdateUserMutationResult>('User'),
  };
  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [{ type: 'User' }],
  });
  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const { error, result } = await client.mutations.updateUser({
    input: { id: 'user-1', name: 'Server' },
    view: UserView,
  });

  expect(error).toBe(requestError);
  expect(result).toBeUndefined();
});

test(`optimistic updates without identifiers are ignored`, async () => {
  type CreatePostInput = { content: string };
  type CreatePostResult = { content: string; id: string };

  const mutate = vi.fn().mockResolvedValue({ content: 'Published', id: 'post-1' });

  const mutations = {
    createPost: mutation<Post, CreatePostInput, CreatePostResult>('Post'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [{ type: 'Post' }],
  });

  const writeSpy = vi.spyOn(client as any, 'write');

  const { error, result } = await client.mutations.createPost({
    input: { content: 'Draft' },
    optimistic: { content: 'Draft' },
  });

  expect(result).toEqual({ content: 'Published', id: 'post-1' });
  expect(error).toBeUndefined();
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(writeSpy).toHaveBeenCalledTimes(1);
  expect(writeSpy.mock.calls[0][1]).toEqual({
    content: 'Published',
    id: 'post-1',
  });
  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({
    content: 'Published',
    id: 'post-1',
  });
});

test('optimistic records are replaced once the mutation resolves', async () => {
  type CreateCommentInput = { content: string; postId: string };
  type CreateCommentResult = Comment;

  const mutate = vi.fn().mockResolvedValue({
    __typename: 'Comment',
    author: null,
    content: 'Server comment',
    id: 'comment-1',
    post: {
      __typename: 'Post',
      commentCount: 0,
      comments: [],
      content: 'Post',
      id: 'post-1',
    },
  });

  const mutations = {
    addComment: mutation<Comment, CreateCommentInput, CreateCommentResult>('Comment'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [
      {
        fields: { post: { type: 'Post' } },
        type: 'Comment',
      },
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
    ],
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: [],
      content: 'Post',
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'content', 'id']),
  );

  const optimisticId = 'optimistic:comment';
  const CommentView = view<Comment>()({
    content: true,
    id: true,
    post: { id: true },
  });

  const promise = client.mutations.addComment({
    input: { content: 'Optimistic', postId: 'post-1' },
    optimistic: {
      content: 'Optimistic',
      id: optimisticId,
      post: { id: 'post-1' },
    },
    view: CommentView,
  });

  expect(client.store.read(toEntityId('Comment', optimisticId))).toMatchObject({
    content: 'Optimistic',
    id: optimisticId,
  });

  await promise;

  expect(client.store.read(toEntityId('Comment', optimisticId))).toBeUndefined();
  expect(client.store.read(toEntityId('Comment', 'comment-1'))).toMatchObject({
    content: 'Server comment',
    id: 'comment-1',
  });
});

test('mutations insert records into root lists optimistically', async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const mutate = vi.fn().mockResolvedValue({
    __typename: 'Post',
    id: 'post-2',
    title: 'Published',
  });

  const fetchList = vi.fn().mockResolvedValue({
    items: [{ cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'Existing' } }],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const mutations = { createPost: mutation<Post, { title: string }, Post>('Post') };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      mutate,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: { cursor: true, node: PostView },
  };

  const request = {
    posts: { list: PostConnectionView },
  };

  await client.request(request);

  const optimisticId = 'optimistic:post-2';

  const mutationPromise = client.mutations.createPost({
    input: { title: 'Draft' },
    insert: 'after',
    optimistic: { id: optimisticId, title: 'Draft' },
    view: PostView,
  });

  const { posts: optimisticPosts } = client.getRequestResult(request);
  expect(optimisticPosts.items.map(({ node }) => toEntityId('Post', node.id))).toEqual([
    toEntityId('Post', 'post-1'),
    toEntityId('Post', optimisticId),
  ]);

  await mutationPromise;

  const { posts: resolvedPosts } = client.getRequestResult(request);
  expect(resolvedPosts.items.map(({ node }) => toEntityId('Post', node.id))).toEqual([
    toEntityId('Post', 'post-1'),
    toEntityId('Post', 'post-2'),
  ]);
});

test('mutations insert records into paginated root lists optimistically', async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const mutate = vi.fn().mockResolvedValue({
    __typename: 'Post',
    id: 'post-2',
    title: 'Published',
  });

  const fetchList = vi.fn().mockResolvedValue({
    items: [{ cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'Existing' } }],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const mutations = { createPost: mutation<Post, { title: string }, Post>('Post') };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      mutate,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: { cursor: true, node: PostView },
    pagination: { hasNext: true },
  };

  const request = {
    posts: { args: { first: 10 }, list: PostConnectionView },
  };

  await client.request(request);

  const optimisticId = 'optimistic:post-2';

  const mutationPromise = client.mutations.createPost({
    input: { title: 'Draft' },
    insert: 'after',
    optimistic: { id: optimisticId, title: 'Draft' },
    view: PostView,
  });

  const { posts: optimisticPosts } = client.getRequestResult(request);
  expect(optimisticPosts.items.map(({ node }) => toEntityId('Post', node.id))).toEqual([
    toEntityId('Post', 'post-1'),
    toEntityId('Post', optimisticId),
  ]);

  await mutationPromise;

  const { posts: resolvedPosts } = client.getRequestResult(request);
  expect(resolvedPosts.items.map(({ node }) => toEntityId('Post', node.id))).toEqual([
    toEntityId('Post', 'post-1'),
    toEntityId('Post', 'post-2'),
  ]);
});

test('mutations can control root list insertion order', async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const mutate = vi.fn().mockResolvedValue({
    __typename: 'Post',
    id: 'post-3',
    title: 'Later',
  });

  const fetchList = vi.fn().mockResolvedValue({
    items: [
      { cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'First' } },
      { cursor: 'cursor-2', node: { __typename: 'Post', id: 'post-2', title: 'Second' } },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const mutations = { createPost: mutation<Post, { title: string }, Post>('Post') };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      mutate,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: { cursor: true, node: PostView },
  };

  const request = {
    posts: { list: PostConnectionView },
  };

  await client.request(request);

  const { posts: listBefore } = client.getRequestResult(request);

  expect(listBefore.items.map(({ node }) => node?.id)).toEqual(['post-1', 'post-2']);

  const prependPromise = client.mutations.createPost({
    input: { title: 'Prepended' },
    insert: 'before',
    optimistic: { id: 'optimistic:post-3', title: 'Prepended' },
    view: PostView,
  });

  const { posts: listAfter } = client.getRequestResult(request);
  const idsAfter = listAfter.items.map(({ node }) => toEntityId('Post', node.id));
  expect(idsAfter?.[0]).toBe(toEntityId('Post', 'optimistic:post-3'));

  await prependPromise;

  const { posts: listAfterResolution } = client.getRequestResult(request);
  const idsAfterResolution = listAfterResolution.items.map(({ node }) =>
    toEntityId('Post', node.id),
  );
  expect(idsAfterResolution?.[0]).toBe(toEntityId('Post', 'post-3'));

  await client.mutations.createPost({
    input: { title: 'Skip list' },
    insert: 'none',
    optimistic: { id: 'optimistic:post-4', title: 'Skip' },
    view: PostView,
  });

  const { posts: finalList } = client.getRequestResult(request);
  const finalIds = finalList.items.map(({ node }) => toEntityId('Post', node.id));
  expect(finalIds).toContain(toEntityId('Post', 'post-3'));
  expect(finalIds).not.toContain(toEntityId('Post', 'optimistic:post-4'));
});

test('pending root prepends preserve newest-first order while the leading edge is unresolved', async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const createPost = (id: string) =>
    ({
      __typename: 'Post',
      id,
      title: `Post ${id}`,
    }) satisfies Post;

  const fetchList = vi.fn().mockResolvedValue({
    items: [
      { cursor: 'cursor-3', node: createPost('post-3') },
      { cursor: 'cursor-4', node: createPost('post-4') },
    ],
    pagination: { hasNext: false, hasPrevious: true, previousCursor: 'cursor-3' },
  });

  const mutations = { createPost: mutation<Post, { title: string }, Post>('Post') };
  const pendingResponses = [createPost('post-2'), createPost('post-1')];
  const resolveMutations: Array<() => void> = [];
  const mutate = vi.fn(() => {
    const response = pendingResponses[resolveMutations.length]!;
    const { promise, resolve } = Promise.withResolvers<Post>();
    resolveMutations.push(() => resolve(response));
    return promise;
  }) as NonNullable<
    NonNullable<
      Parameters<typeof createClient<[FateRoots, typeof mutations]>>[0]['transport']
    >['mutate']
  >;

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      mutate,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: { cursor: true, node: PostView },
  };
  const request = {
    posts: { list: PostConnectionView },
  };

  await client.request(request);

  const firstPromise = client.mutations.createPost({
    input: { title: 'First pending prepend' },
    insert: 'before',
    optimistic: { id: 'optimistic:post-a', title: 'First pending prepend' },
    view: PostView,
  });
  const secondPromise = client.mutations.createPost({
    input: { title: 'Second pending prepend' },
    insert: 'before',
    optimistic: { id: 'optimistic:post-b', title: 'Second pending prepend' },
    view: PostView,
  });

  const { posts } = client.getRequestResult(request);
  expect(posts.items.map(({ node }) => node.id)).toEqual([
    'optimistic:post-b',
    'optimistic:post-a',
    'post-3',
    'post-4',
  ]);

  resolveMutations[1]?.();
  await secondPromise;
  resolveMutations[0]?.();
  await firstPromise;
});

test('root list inserts stay attached to an unresolved trailing edge while more pages load', async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const createPost = (id: string) =>
    ({
      __typename: 'Post',
      id,
      title: `Post ${id}`,
    }) satisfies Post;

  const fetchList = vi
    .fn()
    .mockResolvedValueOnce({
      items: [
        { cursor: 'cursor-1', node: createPost('post-1') },
        { cursor: 'cursor-2', node: createPost('post-2') },
      ],
      pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-2' },
    })
    .mockResolvedValueOnce({
      items: [
        { cursor: 'cursor-3', node: createPost('post-3') },
        { cursor: 'cursor-4', node: createPost('post-4') },
      ],
      pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-4' },
    })
    .mockResolvedValueOnce({
      items: [
        { cursor: 'cursor-5', node: createPost('post-5') },
        { cursor: 'cursor-6', node: createPost('post-6') },
        { cursor: 'cursor-7', node: createPost('post-7') },
        { cursor: 'cursor-8', node: createPost('post-8') },
        { cursor: 'cursor-9', node: createPost('post-9') },
        { cursor: 'cursor-10', node: createPost('post-10') },
      ],
      pagination: { hasNext: false, hasPrevious: false, nextCursor: 'cursor-10' },
    });

  const mutate = vi.fn().mockResolvedValue(createPost('post-11'));
  const mutations = { createPost: mutation<Post, { title: string }, Post>('Post') };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      mutate,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: {
      cursor: true,
      node: PostView,
    },
    pagination: {
      hasNext: true,
      nextCursor: true,
    },
  };

  const request = {
    posts: { list: PostConnectionView },
  };

  const { posts } = await client.request(request);
  const metadata = (posts as AnyRecord)[ConnectionTag as any] as ConnectionMetadata | undefined;

  const mutationPromise = client.mutations.createPost({
    input: { title: 'Draft' },
    insert: { into: posts, position: 'after' },
    optimistic: { id: 'optimistic:post-11', title: 'Draft' },
    view: PostView,
  });

  expect(client.getRequestResult(request).posts.items.map(({ node }) => node?.id)).toEqual([
    'post-1',
    'post-2',
    'optimistic:post-11',
  ]);

  await mutationPromise;

  expect(client.getRequestResult(request).posts.items.map(({ node }) => node?.id)).toEqual([
    'post-1',
    'post-2',
    'post-11',
  ]);

  await client.loadConnection(PostConnectionView, metadata!, { after: 'cursor-2', first: 2 });

  expect(client.getRequestResult(request).posts.items.map(({ node }) => node?.id)).toEqual([
    'post-1',
    'post-2',
    'post-3',
    'post-4',
    'post-11',
  ]);

  await client.loadConnection(PostConnectionView, metadata!, { after: 'cursor-4', first: 2 });

  expect(client.getRequestResult(request).posts.items.map(({ node }) => node?.id)).toEqual([
    'post-1',
    'post-2',
    'post-3',
    'post-4',
    'post-5',
    'post-6',
    'post-7',
    'post-8',
    'post-9',
    'post-10',
    'post-11',
  ]);
});

test('does not fetch missing fields for optimistic records', async () => {
  type User = { __typename: 'User'; id: string; name: string };
  type Comment = {
    __typename: 'Comment';
    author: User;
    content: string;
    id: string;
  };

  const fetchById = vi.fn(async () => []);
  const mutate = vi.fn(
    async () =>
      ({
        __typename: 'Comment',
        author: { __typename: 'User', id: 'user-1', name: 'Server' },
        content: 'Server',
        id: 'comment-1',
      }) satisfies Comment,
  );

  const mutations = {
    addComment: mutation<Comment, { content: string; postId: string }, Comment>('Comment'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    transport: {
      fetchById,
      // @ts-expect-error This fixture implements only the mutation exercised by the test.
      mutate,
    },
    types: [{ fields: { author: { type: 'User' } }, type: 'Comment' }, { type: 'User' }],
  });

  const CommentView = view<Comment>()({
    author: { name: true },
    content: true,
    id: true,
  });

  const optimisticId = 'optimistic:comment';
  const mutationPromise = client.mutations.addComment({
    input: { content: 'Optimistic', postId: 'post-1' },
    optimistic: {
      author: { __typename: 'User', id: 'optimistic:user-1' },
      content: 'Optimistic',
      id: optimisticId,
    },
    view: CommentView,
  });

  const ref = client.ref<Comment>('Comment', optimisticId, CommentView);
  await client.readView(CommentView, ref);

  expect(fetchById).not.toHaveBeenCalled();

  await mutationPromise;
});

const emptyFunction = () => {};

test('waits for optimistic mutations before fetching missing fields', async () => {
  type Comment = { __typename: 'Comment'; content: string; id: string };

  const fetchById = vi.fn(async () => [
    { __typename: 'Comment', content: 'Server content', id: 'comment-1' },
  ]);

  let resolveMutation: ((value: Comment) => void) | null = emptyFunction;
  const mutate = vi.fn(
    async () =>
      new Promise<Comment>((resolve) => {
        resolveMutation = resolve;
      }),
  );

  const mutations = {
    addComment: mutation<Comment, { content: string; postId: string }, Comment>('Comment'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    transport: {
      fetchById,
      // @ts-expect-error This fixture implements only the mutation exercised by the test.
      mutate,
    },
    types: [{ fields: { content: 'scalar' }, type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ content: true, id: true });

  const mutationPromise = client.mutations.addComment({
    input: { content: 'Draft', postId: 'post-1' },
    optimistic: { id: 'client:comment-1' },
    view: CommentView,
  });

  const optimisticRef = client.ref<Comment>('Comment', 'client:comment-1', CommentView);
  const pending = client.readView(CommentView, optimisticRef);

  expect(fetchById).not.toHaveBeenCalled();

  expect(resolveMutation).not.toBe(emptyFunction);
  resolveMutation({ __typename: 'Comment', id: 'comment-1' } as Comment);
  await mutationPromise;
  await pending;

  const result = await client.readView<
    Comment,
    SelectionOf<typeof CommentView>,
    typeof CommentView
  >(CommentView, client.ref<Comment>('Comment', 'comment-1', CommentView));

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(fetchById).toHaveBeenCalledWith('Comment', ['comment-1'], new Set(['content']), undefined);
  expect(result.data.content).toBe('Server content');
});

test('stops re-requesting unsatisfied selections', async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const fetchById = vi.fn(async () => []);

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ type: 'User' }],
  });

  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const ref = client.ref<User>('User', 'user-1', UserView);

  await expect(Promise.resolve().then(() => client.readView(UserView, ref))).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  expect(fetchById).toHaveBeenCalledTimes(1);

  await expect(Promise.resolve().then(() => client.readView(UserView, ref))).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test(`'readView' fetches missing fields using the selection`, async () => {
  type User = { __typename: 'User'; id: string; name: string };
  type Post = {
    __typename: 'Post';
    author: User;
    content: string;
    id: string;
  };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      author: { __typename: 'User', id: 'user-1', name: 'Alice' },
      content: 'Kiwi',
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: {},
    transport: {
      fetchById,
    },
    types: [{ fields: { author: { type: 'User' } }, type: 'Post' }, { type: 'User' }],
  });

  const postEntityId = toEntityId('Post', 'post-1');
  client.store.merge(postEntityId, { __typename: 'Post', id: 'post-1' }, ['id']);

  const PostView = view<Post>()({
    author: {
      id: true,
      name: true,
    },
    content: true,
    id: true,
  });

  const postRef = client.ref<Post>('Post', 'post-1', PostView);

  const thenable = client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(
    PostView,
    postRef,
  );

  expect(fetchById).toHaveBeenCalledTimes(1);

  expect(fetchById).toHaveBeenCalledWith(
    'Post',
    ['post-1'],
    new Set(['author.id', 'author.name', 'content']),
    undefined,
  );

  const { coverage, data } = await thenable;
  expect(data.content).toBe('Kiwi');
  expect(coverage).toEqual([
    [postEntityId, new Set(['author', 'content', 'id'])],
    [toEntityId('User', 'user-1'), new Set(['id', 'name'])],
  ]);
});

test(`'readDeferred' fetches arg-scoped connection lists independently`, async () => {
  type Comment = { __typename: 'Comment'; content: string; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: string;
  };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      comments: [{ __typename: 'Comment', content: 'Veg', id: 'comment-veg' }],
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { content: 'scalar' }, type: 'Comment' },
    ],
  });

  const CommentView = view<Comment>()({ content: true, id: true });
  const FruitPostView = view<Post>()({
    comments: {
      args: { category: 'fruit', first: 1 },
      items: { node: CommentView },
    },
    id: true,
  });
  const VegPostView = view<Post>()({
    comments: defer({
      args: { category: 'veg', first: 1 },
      items: { node: CommentView },
    }),
    id: true,
  });

  const fruitPlan = getSelectionPlan(FruitPostView, null);
  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: [{ __typename: 'Comment', content: 'Fruit', id: 'comment-fruit' }],
      id: 'post-1',
    },
    fruitPlan.paths,
    fruitPlan,
  );

  const post = unwrap(
    client.readView<Post, SelectionOf<typeof VegPostView>, typeof VegPostView>(
      VegPostView,
      client.ref<Post>('Post', 'post-1', VegPostView),
    ),
  );

  const comments = await client.readDeferred(post.comments);

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(fetchById).toHaveBeenCalledWith(
    'Post',
    ['post-1'],
    new Set(['comments.content', 'comments.id']),
    { comments: { category: 'veg', first: 1 } },
  );
  expect(comments.data.items.map(({ node }) => node.id)).toEqual(['comment-veg']);
});

test(`'readDeferred' preserves numeric owner ids for fetches`, async () => {
  type Comment = { __typename: 'Comment'; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: number;
  };

  const fetchById = vi.fn(async () => []);

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ id: true });
  const PostView = view<Post>()({
    comments: defer({ items: { node: CommentView } }),
    id: true,
  });

  client.write('Post', { __typename: 'Post', id: 1 }, new Set(['id']));
  const post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(
      PostView,
      client.ref<Post>('Post', 1, PostView),
    ),
  );

  await client.readDeferred(post.comments);

  expect(fetchById).toHaveBeenCalledWith('Post', [1], new Set(['comments.id']), undefined);
});

test(`'readDeferred' follows resolved optimistic entity ids`, async () => {
  type Comment = { __typename: 'Comment'; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: string;
  };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      comments: [{ __typename: 'Comment', id: 'comment-1' }],
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ id: true });
  const PostView = view<Post>()({
    comments: defer({ items: { node: CommentView } }),
    id: true,
  });

  client.write('Post', { __typename: 'Post', id: 'optimistic:post-1' }, new Set(['id']));
  client.write('Post', { __typename: 'Post', id: 'post-1' }, new Set(['id']));

  const post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(
      PostView,
      client.ref<Post>('Post', 'optimistic:post-1', PostView),
    ),
  );

  client.resolveOptimisticEntity(
    toEntityId('Post', 'optimistic:post-1'),
    toEntityId('Post', 'post-1'),
  );

  const comments = await client.readDeferred(post.comments);

  expect(fetchById).toHaveBeenCalledWith('Post', ['post-1'], new Set(['comments.id']), undefined);
  expect(comments.data.items.map(({ node }) => node.id)).toEqual(['comment-1']);
});

test(`'readDeferred' retries after a rejected fetch`, async () => {
  type Comment = { __typename: 'Comment'; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: string;
  };

  const fetchById = vi
    .fn()
    .mockRejectedValueOnce(new Error('Network failed'))
    .mockResolvedValueOnce([
      {
        __typename: 'Post',
        comments: [{ __typename: 'Comment', id: 'comment-1' }],
        id: 'post-1',
      },
    ]);

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ id: true });
  const PostView = view<Post>()({
    comments: defer({ items: { node: CommentView } }),
    id: true,
  });

  client.write('Post', { __typename: 'Post', id: 'post-1' }, new Set(['id']));
  const post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(
      PostView,
      client.ref<Post>('Post', 'post-1', PostView),
    ),
  );

  await expect(client.readDeferred(post.comments)).rejects.toThrow('Network failed');

  const comments = await client.readDeferred(post.comments);

  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(comments.data.items.map(({ node }) => node.id)).toEqual(['comment-1']);
});

test(`'readDeferred' does not share pending snapshots across deferred shapes`, async () => {
  type User = { __typename: 'User'; id: string; name: string };
  type Post = {
    __typename: 'Post';
    author: User;
    id: string;
  };

  const resolveFetches: Array<(value: Array<AnyRecord>) => void> = [];
  const fetchById = vi.fn(
    () =>
      new Promise<Array<AnyRecord>>((resolve) => {
        resolveFetches.push(resolve);
      }),
  );

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [
      { fields: { author: { type: 'User' } }, type: 'Post' },
      { fields: { name: 'scalar' }, type: 'User' },
    ],
  });

  const UserView = view<User>()({ name: true });
  const RefPostView = view<Post>()({
    author: defer(UserView),
    id: true,
  });
  const InlinePostView = view<Post>()({
    author: defer({ name: true }),
    id: true,
  });

  client.write('Post', { __typename: 'Post', id: 'post-1' }, new Set(['id']));

  const refPost = unwrap(
    client.readView<Post, SelectionOf<typeof RefPostView>, typeof RefPostView>(
      RefPostView,
      client.ref<Post>('Post', 'post-1', RefPostView),
    ),
  );
  const inlinePost = unwrap(
    client.readView<Post, SelectionOf<typeof InlinePostView>, typeof InlinePostView>(
      InlinePostView,
      client.ref<Post>('Post', 'post-1', InlinePostView),
    ),
  );

  const refSnapshot = client.readDeferred(refPost.author);
  const inlineSnapshot = client.readDeferred(inlinePost.author);

  expect(fetchById).toHaveBeenCalledTimes(2);

  const response = [
    {
      __typename: 'Post',
      author: { __typename: 'User', id: 'user-1', name: 'Ada' },
      id: 'post-1',
    },
  ];
  for (const resolveFetch of resolveFetches) {
    resolveFetch(response);
  }

  const [refResult, inlineResult] = await Promise.all([refSnapshot, inlineSnapshot]);

  expect(refResult.data).toEqual({
    __typename: 'User',
    id: 'user-1',
  });
  expect(refResult.data[ViewsTag]).toEqual(tagsFor(UserView));
  expect(inlineResult.data).toEqual({
    __typename: 'User',
    id: 'user-1',
    name: 'Ada',
  });
  expect((inlineResult.data as AnyRecord)[ViewsTag as any]).toBeUndefined();
});

test(`'readDeferred' fetches no-arg connection lists independently from scoped lists`, async () => {
  type Comment = { __typename: 'Comment'; content: string; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: string;
  };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      comments: [{ __typename: 'Comment', content: 'Default', id: 'comment-default' }],
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { content: 'scalar' }, type: 'Comment' },
    ],
  });

  const CommentView = view<Comment>()({ content: true, id: true });
  const ScopedPostView = view<Post>()({
    comments: {
      args: { category: 'fruit', first: 1 },
      items: { node: CommentView },
    },
    id: true,
  });
  const DefaultPostView = view<Post>()({
    comments: defer({ items: { node: CommentView } }),
    id: true,
  });

  const scopedPlan = getSelectionPlan(ScopedPostView, null);
  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: [{ __typename: 'Comment', content: 'Fruit', id: 'comment-fruit' }],
      id: 'post-1',
    },
    scopedPlan.paths,
    scopedPlan,
  );

  const post = unwrap(
    client.readView<Post, SelectionOf<typeof DefaultPostView>, typeof DefaultPostView>(
      DefaultPostView,
      client.ref<Post>('Post', 'post-1', DefaultPostView),
    ),
  );

  const comments = await client.readDeferred(post.comments);

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(fetchById).toHaveBeenCalledWith(
    'Post',
    ['post-1'],
    new Set(['comments.content', 'comments.id']),
    undefined,
  );
  expect(comments.data.items.map(({ node }) => node.id)).toEqual(['comment-default']);
});

test(`'readDeferred' fetches deferred connection pages without enough cached coverage`, async () => {
  type Comment = { __typename: 'Comment'; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: string;
  };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      comments: {
        items: createCommentConnectionItems(10),
        pagination: { hasNext: false, hasPrevious: false, nextCursor: undefined },
      },
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ id: true });
  const ShortPostView = view<Post>()({
    comments: {
      args: { first: 3 },
      items: { cursor: true, node: CommentView },
      pagination: { hasNext: true },
    },
    id: true,
  });
  const LongPostView = view<Post>()({
    comments: defer({
      args: { first: 10 },
      items: { cursor: true, node: CommentView },
      pagination: { hasNext: true },
    }),
    id: true,
  });

  const shortPlan = getSelectionPlan(ShortPostView, null);
  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: {
        items: createCommentConnectionItems(3),
        pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-3' },
      },
      id: 'post-1',
    },
    shortPlan.paths,
    shortPlan,
  );

  const post = unwrap(
    client.readView<Post, SelectionOf<typeof LongPostView>, typeof LongPostView>(
      LongPostView,
      client.ref<Post>('Post', 'post-1', LongPostView),
    ),
  );

  const comments = await client.readDeferred(post.comments);

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(fetchById).toHaveBeenCalledWith('Post', ['post-1'], new Set(['comments.id']), {
    comments: { first: 10 },
  });
  expect(comments.data.items).toHaveLength(10);
  expect(comments.data.items.at(-1)?.node.id).toBe('comment-10');
});

test(`'request' groups ids by selection before fetching`, async () => {
  type Post = { __typename: 'Post'; content: string; id: string };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      content: 'Banana',
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: {
      fetchById,
    },
    types: [{ type: 'Post' }],
  });

  const postEntityId = toEntityId('Post', 'post-1');
  client.store.merge(postEntityId, { __typename: 'Post', id: 'post-1' }, ['id']);

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  await client.request({
    post: {
      ids: ['post-1'],
      view: PostView,
    },
  });

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(fetchById).toHaveBeenCalledWith('Post', ['post-1'], new Set(['content', 'id']), undefined);
});

test(`'request' forwards nested selection args to by-id transports`, async () => {
  const fetchById = vi.fn().mockResolvedValue([
    {
      __typename: 'Post',
      comments: [],
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: {
      fetchById,
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ id: true });
  const PostView = view<Post>()({
    comments: {
      args: { first: 1 },
      items: { node: CommentView },
    },
    id: true,
  });

  await client.request({
    post: {
      ids: ['post-1'],
      view: PostView,
    },
  });

  expect(fetchById).toHaveBeenCalledWith('Post', ['post-1'], new Set(['comments.id', 'id']), {
    comments: { first: 1 },
  });
});

test(`'request' fetches root queries via the transport`, async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const fetchQuery = vi.fn().mockResolvedValue({ __typename: 'User', id: 'user-1', name: 'Kiwi' });

  const client = createClient({
    roots: { viewer: clientRoot('User') },
    transport: {
      fetchById: vi.fn(),
      fetchQuery,
    },
    types: [{ type: 'User' }],
  });

  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const { viewer } = await client.request({
    viewer: {
      args: { expand: true },
      view: UserView,
    },
  });

  expect(fetchQuery).toHaveBeenCalledTimes(1);
  expect(fetchQuery).toHaveBeenCalledWith('viewer', new Set(['id', 'name']), { expand: true });

  const user = unwrap(
    client.readView<User, SelectionOf<typeof UserView>, typeof UserView>(UserView, viewer),
  );

  expect(user.name).toBe('Kiwi');
});

test('keeps requests for different ID lists separate when IDs contain delimiters', async () => {
  type Note = { __typename: 'Note'; id: string };
  const NoteView = view<Note>()({ id: true });
  const fetchById = vi.fn(async (_type: string, ids: Array<string | number>) =>
    ids.map((id) => ({ id })),
  );
  const client = createClient({
    roots: { notes: clientRoot<Note, 'Note'>('Note') },
    transport: { fetchById },
    types: [{ type: 'Note' }],
  });

  const first = await client.request({ notes: { ids: ['a', 'b'], view: NoteView } });
  const second = await client.request({ notes: { ids: ['a,string:b'], view: NoteView } });

  expect(first.notes).toMatchObject([{ id: 'a' }, { id: 'b' }]);
  expect(second.notes).toMatchObject([{ id: 'a,string:b' }]);
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('keeps numeric IDs separate from strings, including non-finite IDs', () => {
  const NoteView = view<{ __typename: 'Note'; id: string | number }>()({ id: true });
  const ids = [1, '1', Infinity, 'Infinity', -Infinity, '-Infinity', Number.NaN, 'NaN'];
  const descriptors = ids.map((id) =>
    createRequestDescriptor({ notes: { ids: [id], view: NoteView } }, () => 'Note'),
  );

  expect(new Set(descriptors.map(({ key }) => key)).size).toBe(ids.length);
  expect(new Set(descriptors.map(getReadKey)).size).toBe(ids.length);
});

test('preserves Date arguments and caches requests by timestamp', async () => {
  type User = { __typename: 'User'; id: string };
  const UserView = view<User>()({ id: true });
  const fetchQuery = vi.fn().mockResolvedValue({ id: 'user-1' });
  const client = createClient({
    roots: { viewer: clientRoot<User, 'User'>('User') },
    transport: { fetchById: vi.fn(), fetchQuery },
    types: [{ type: 'User' }],
  });

  const request = (since: Date) => client.request({ viewer: { args: { since }, view: UserView } });
  const january = new Date('2026-01-01');
  const february = new Date('2026-02-01');
  await request(january);
  await request(february);
  await request(new Date(january));

  expect(fetchQuery).toHaveBeenCalledTimes(2);
  expect(fetchQuery).toHaveBeenNthCalledWith(1, 'viewer', new Set(['id']), { since: january });
  expect(fetchQuery).toHaveBeenNthCalledWith(2, 'viewer', new Set(['id']), { since: february });
});

test(`'request' caches null root query results`, async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const fetchQuery = vi.fn().mockResolvedValue(null);

  const client = createClient({
    roots: { viewer: clientRoot<User | null, 'User'>('User') },
    transport: {
      fetchById: vi.fn(),
      fetchQuery,
    },
    types: [{ type: 'User' }],
  });

  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const request = {
    viewer: {
      view: UserView,
    },
  };

  await expect(client.request(request)).resolves.toEqual({ viewer: null });
  await expect(client.request(request)).resolves.toEqual({ viewer: null });

  expect(fetchQuery).toHaveBeenCalledTimes(1);
});

test(`'request' fetches view selections via the transport`, async () => {
  const fetchById = vi
    .fn()
    .mockResolvedValue([{ __typename: 'Post', content: 'Apple Banana', id: 'post-1' }]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: {
      fetchById,
    },
    types: [{ type: 'Post' }],
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      id: 'post-1',
    },
    ['id'],
  );

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  await client.request({
    post: {
      ids: ['post-1'],
      view: PostView,
    },
  });

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(fetchById).toHaveBeenCalledWith('Post', ['post-1'], new Set(['content', 'id']), undefined);
});

test(`'request' fetches list selections via the transport`, async () => {
  const fetchList = vi.fn().mockResolvedValue({
    items: [
      {
        cursor: 'cursor-1',
        node: { __typename: 'Comment', content: 'First', id: 'comment-1' },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const client = createClient({
    roots: { comments: clientRoot('Comment') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ type: 'Comment' }],
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  await client.request({
    comments: {
      args: { first: 1 },
      list: CommentView,
    },
  });

  expect(fetchList).toHaveBeenCalledTimes(1);
  expect(fetchList).toHaveBeenCalledWith('comments', new Set(['content', 'id']), { first: 1 });
});

test(`'request' forwards nested selection args to list transports`, async () => {
  const fetchList = vi.fn().mockResolvedValue({
    items: [],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const client = createClient({
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ id: true });
  const PostView = view<Post>()({
    comments: {
      args: { first: 1 },
      items: { node: CommentView },
    },
    id: true,
  });

  await client.request({
    posts: {
      args: { first: 1 },
      list: PostView,
    },
  });

  expect(fetchList).toHaveBeenCalledWith(
    'posts',
    new Set(['comments.id', 'id']),
    {
      first: 1,
    },
    { selectionArgs: { comments: { first: 1 } } },
  );
});

test(`'request' returns connection metadata for root lists and paginates via 'loadConnection'`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchList = vi
    .fn()
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'Hello' } }],
      pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-1' },
    })
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-2', node: { __typename: 'Post', id: 'post-2', title: 'World' } }],
      pagination: { hasNext: false, hasPrevious: false },
    });

  const roots = { posts: clientRoot('Post') };
  const mutations = {};

  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    args: { first: 1 },
    items: {
      cursor: true,
      node: PostView,
    },
    pagination: { hasNext: true, nextCursor: true },
  };

  const request = {
    posts: {
      args: { first: 2 },
      list: PostConnectionView,
    },
  };

  const { posts } = await client.request<typeof request>(request);
  const metadata = (posts as AnyRecord)[ConnectionTag as any] as ConnectionMetadata | undefined;

  expect(fetchList).toHaveBeenCalledWith('posts', new Set(['id', 'title']), { first: 1 });
  expect(metadata?.root).toBe(true);
  expect(metadata?.key).toBeDefined();
  expect(client.store.getListState(metadata!.key)?.ids).toEqual([toEntityId('Post', 'post-1')]);
  expect(metadata?.args).toEqual({ first: 1 });
  expect(posts.items.map(({ node }) => node?.id)).toEqual(['post-1']);
  expect(posts.pagination?.hasNext).toBe(true);
  const firstPostRef = posts.items[0]?.node;

  await client.loadConnection(PostConnectionView, metadata!, { after: 'cursor-1' });

  expect(fetchList).toHaveBeenLastCalledWith('posts', new Set(['id', 'title']), {
    after: 'cursor-1',
    first: 1,
  });

  const updated = client.getRequestResult(request).posts;
  expect(updated.items.map(({ node }) => node?.id)).toEqual(['post-1', 'post-2']);
  expect(updated.items[0]?.node).toBe(firstPostRef);
});

test(`cursorless root list refetches replace the canonical window`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchList = vi
    .fn()
    .mockResolvedValueOnce({
      items: [
        { cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'Stale' } },
        { cursor: 'cursor-2', node: { __typename: 'Post', id: 'post-2', title: 'Fresh' } },
      ],
      pagination: { hasNext: false, hasPrevious: false },
    })
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-2', node: { __typename: 'Post', id: 'post-2', title: 'Fresh' } }],
      pagination: { hasNext: false, hasPrevious: false },
    });

  const roots = { posts: clientRoot('Post') };
  const mutations = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    args: { first: 2 },
    items: {
      cursor: true,
      node: PostView,
    },
    pagination: { hasNext: true, hasPrevious: true },
  };
  const request = { posts: { list: PostConnectionView } };
  const { posts } = await client.request<typeof request>(request);
  const metadata = (posts as AnyRecord)[ConnectionTag as any] as ConnectionMetadata;

  await client.loadConnection(PostConnectionView, metadata, { first: 2 });

  expect(fetchList).toHaveBeenCalledTimes(2);
  expect(client.getRequestResult(request).posts.items.map(({ node }) => node.id)).toEqual([
    'post-2',
  ]);
  expect(client.store.getListState(metadata.key)?.ids).toEqual([toEntityId('Post', 'post-2')]);
});

test(`'request' keys root connection cache by nested node view`, async () => {
  type Post = { __typename: 'Post'; id: string; summary: string; title: string };

  const fetchList = vi.fn().mockResolvedValue({
    items: [
      {
        cursor: 'cursor-1',
        node: {
          __typename: 'Post',
          id: 'post-1',
          summary: 'Short',
          title: 'Full',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const roots = { posts: clientRoot('Post') };
  const mutations = {};

  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { summary: 'scalar', title: 'scalar' }, type: 'Post' }],
  });

  const SummaryView = view<Post>()({ id: true, summary: true });
  const FullView = view<Post>()({ id: true, title: true });

  const summaryRequest = {
    posts: {
      args: { first: 1 },
      list: {
        items: { node: SummaryView },
        pagination: { hasNext: true },
      },
    },
  };
  const fullRequest = {
    posts: {
      args: { first: 1 },
      list: {
        items: { node: FullView },
        pagination: { hasNext: true },
      },
    },
  };

  const [, { posts }] = await Promise.all([
    client.request<typeof summaryRequest>(summaryRequest),
    client.request<typeof fullRequest>(fullRequest),
  ]);

  expect(fetchList).toHaveBeenCalledTimes(2);
  expect(posts.items[0]?.node[ViewsTag]).toEqual(tagsFor(FullView));
});

test(`'request' keeps entity root lists and root connections in separate cache entries`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchList = vi.fn().mockResolvedValue({
    items: [{ cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'Hello' } }],
    pagination: { hasNext: false, hasPrevious: false },
  });

  const roots = { posts: clientRoot('Post') };
  const mutations = {};

  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const plainRequest = {
    posts: { list: PostView },
  };
  const connectionRequest = {
    posts: {
      list: {
        items: { cursor: true, node: PostView },
        pagination: { hasNext: true },
      },
    },
  };

  const plainResult = await client.request<typeof plainRequest>(plainRequest);
  const connectionResult = await client.request<typeof connectionRequest>(connectionRequest);

  expect(client.getRequestKey(plainRequest)).not.toBe(client.getRequestKey(connectionRequest));
  expect(fetchList).toHaveBeenCalledTimes(1);
  expect(Array.isArray(plainResult.posts)).toBe(true);
  expect(connectionResult.posts.items.map(({ node }) => node.id)).toEqual(['post-1']);
  expect(connectionResult.posts.pagination?.hasNext).toBe(false);
});

test(`'request' refetches root lists when existing ids are missing requested fields`, async () => {
  type Post = { __typename: 'Post'; id: string; summary: string; title: string };

  const fetchList = vi
    .fn()
    .mockResolvedValueOnce({
      items: [
        {
          cursor: 'cursor-1',
          node: { __typename: 'Post', id: 'post-1', summary: 'Short' },
        },
      ],
      pagination: { hasNext: false, hasPrevious: false },
    })
    .mockResolvedValueOnce({
      items: [
        {
          cursor: 'cursor-1',
          node: { __typename: 'Post', id: 'post-1', title: 'Full' },
        },
      ],
      pagination: { hasNext: false, hasPrevious: false },
    });

  const roots = { posts: clientRoot('Post') };
  const mutations = {};

  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { summary: 'scalar', title: 'scalar' }, type: 'Post' }],
  });

  const SummaryView = view<Post>()({ id: true, summary: true });
  const TitleView = view<Post>()({ id: true, title: true });

  await client.request({
    posts: {
      args: { first: 1 },
      list: {
        items: { node: SummaryView },
      },
    },
  });

  const { posts } = await client.request({
    posts: {
      args: { first: 1 },
      list: {
        items: { node: TitleView },
      },
    },
  });

  expect(fetchList).toHaveBeenCalledTimes(2);
  expect(posts.items[0]?.node[ViewsTag]).toEqual(tagsFor(TitleView));
});

test(`'request' keeps root list results scoped by args`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchList = vi.fn(async (_name, _select, args) => ({
    items: [
      {
        cursor: `cursor-${String(args?.tag)}`,
        node: {
          __typename: 'Post',
          id: `post-${String(args?.tag)}`,
          title: String(args?.tag),
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const roots = { posts: clientRoot('Post') };
  const mutations = {};

  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: {
      cursor: true,
      node: PostView,
    },
    pagination: { hasNext: true },
  };

  const requestA = {
    posts: {
      args: { tag: 'A' },
      list: PostConnectionView,
    },
  };
  const requestB = {
    posts: {
      args: { tag: 'B' },
      list: PostConnectionView,
    },
  };

  const { posts: postsA } = await client.request<typeof requestA>(requestA);
  const { posts: postsB } = await client.request<typeof requestB>(requestB);
  const currentA = client.getRequestResult(requestA).posts;

  const metadataA = (postsA as AnyRecord)[ConnectionTag as any] as ConnectionMetadata;
  const metadataB = (postsB as AnyRecord)[ConnectionTag as any] as ConnectionMetadata;

  expect(fetchList).toHaveBeenCalledTimes(2);
  expect(postsA.items.map(({ node }) => node.id)).toEqual(['post-A']);
  expect(postsB.items.map(({ node }) => node.id)).toEqual(['post-B']);
  expect(currentA.items.map(({ node }) => node.id)).toEqual(['post-A']);
  expect(metadataA.key).not.toBe(metadataB.key);
});

test(`'request' keeps cursor args in root list request cache keys`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchList = vi
    .fn()
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'First' } }],
      pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-1' },
    })
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-2', node: { __typename: 'Post', id: 'post-2', title: 'Second' } }],
      pagination: { hasNext: false, hasPrevious: true },
    });

  const roots = { posts: clientRoot('Post') };
  const mutations = {};

  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    args: { first: 1 },
    items: {
      cursor: true,
      node: PostView,
    },
  };

  await client.request({
    posts: {
      list: PostConnectionView,
    },
  });

  await client.request({
    posts: {
      args: { after: 'cursor-1' },
      list: PostConnectionView,
    },
  });

  expect(fetchList).toHaveBeenCalledTimes(2);
  expect(fetchList).toHaveBeenLastCalledWith('posts', new Set(['id', 'title']), {
    after: 'cursor-1',
    first: 1,
  });
  expect(
    client
      .getRequestResult({ posts: { list: PostConnectionView } })
      .posts.items.map(({ node }) => node.id),
  ).toEqual(['post-1']);
  expect(
    client
      .getRequestResult({ posts: { args: { after: 'cursor-1' }, list: PostConnectionView } })
      .posts.items.map(({ node }) => node.id),
  ).toEqual(['post-2']);
});

test.each(['forward', 'backward'] as const)(
  '%s cache-first requests preserve an expanded root list and its unchanged boundary',
  async (direction) => {
    const isBackward = direction === 'backward';
    type Post = { __typename: 'Post'; id: string; title: string };
    const nodes: Array<Post> = Array.from({ length: 6 }, (_, index) => ({
      __typename: 'Post',
      id: String(index + 1),
      title: `Post ${index + 1}`,
    }));
    const fetchList = vi.fn(async (_name, _select, args) => arrayToConnection(nodes, { args })!);
    const roots = { posts: clientRoot('Post') };
    const mutations = {};
    const client = createClient<[typeof roots, typeof mutations]>({
      roots,
      transport: {
        async fetchById() {
          return [];
        },
        fetchList,
      },
      types: [{ fields: { title: 'scalar' }, type: 'Post' }],
    });
    const PostView = view<Post>()({ id: true, title: true });
    const request = {
      posts: {
        list: {
          args: isBackward ? { last: 2 } : { first: 2 },
          items: { node: PostView },
          pagination: { hasNext: true, hasPrevious: true, nextCursor: true, previousCursor: true },
        },
      },
    };

    const { posts } = await client.request(request);
    expect(posts.items.map(({ node }) => node.id)).toEqual(isBackward ? ['5', '6'] : ['1', '2']);
    expect(isBackward ? posts.pagination?.hasNext : posts.pagination?.hasPrevious).toBe(false);
    const metadata = (posts as AnyRecord)[ConnectionTag as any] as ConnectionMetadata;

    await client.loadConnection(
      PostView,
      metadata,
      isBackward
        ? { before: posts.pagination?.previousCursor, last: 2 }
        : { after: posts.pagination?.nextCursor, first: 2 },
      { direction },
    );
    expect(fetchList).toHaveBeenCalledTimes(2);
    const expanded = client.getRequestResult(request).posts;
    const expectedIds = isBackward ? ['3', '4', '5', '6'] : ['1', '2', '3', '4'];
    expect(expanded.items.map(({ node }) => node.id)).toEqual(expectedIds);
    // Loading another page must only update the boundary in that direction.
    expect.soft(expanded.pagination).toEqual(
      isBackward
        ? {
            hasNext: false,
            hasPrevious: true,
            nextCursor: '6',
            previousCursor: '3',
          }
        : {
            hasNext: true,
            hasPrevious: false,
            nextCursor: '4',
            previousCursor: undefined,
          },
    );

    // Returning to a screen repeats its cache-first request on the same client.
    // No router, component lifecycle, or garbage collection is needed to reproduce this.
    const revisited = await client.request(request, { mode: 'cache-first' });
    expect.soft(fetchList).toHaveBeenCalledTimes(2);
    expect.soft(revisited.posts.items.map(({ node }) => node.id)).toEqual(expectedIds);

    const refreshed = await client.request(request, { mode: 'network-only' });
    expect(fetchList).toHaveBeenCalledTimes(3);
    expect(refreshed.posts.items.map(({ node }) => node.id)).toEqual(expectedIds);
    expect(refreshed.posts.pagination).toEqual(expanded.pagination);
  },
);

test(`root pagination does not update other arg-scoped root lists`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };
  type CreatePostInput = { title: string };

  const fetchList = vi
    .fn()
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-A1', node: { __typename: 'Post', id: 'post-A1', title: 'A1' } }],
      pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-A1' },
    })
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-B1', node: { __typename: 'Post', id: 'post-B1', title: 'B1' } }],
      pagination: { hasNext: false, hasPrevious: false },
    })
    .mockResolvedValueOnce({
      items: [{ cursor: 'cursor-A2', node: { __typename: 'Post', id: 'post-A2', title: 'A2' } }],
      pagination: { hasNext: false, hasPrevious: false },
    });

  const mutate = vi.fn().mockResolvedValue({
    __typename: 'Post',
    id: 'post-new',
    title: 'New',
  });

  const roots = { posts: clientRoot('Post') };
  const mutations = { createPost: mutation<Post, CreatePostInput, Post>('Post') };

  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
      mutate,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    args: { first: 1 },
    items: {
      cursor: true,
      node: PostView,
    },
    pagination: { hasNext: true, nextCursor: true },
  };

  const requestA = {
    posts: {
      args: { tag: 'A' },
      list: PostConnectionView,
    },
  };
  const requestB = {
    posts: {
      args: { tag: 'B' },
      list: PostConnectionView,
    },
  };

  const { posts: postsA } = await client.request<typeof requestA>(requestA);
  await client.request<typeof requestB>(requestB);

  const metadataA = (postsA as AnyRecord)[ConnectionTag as any] as ConnectionMetadata;
  await client.loadConnection(PostConnectionView, metadataA, { after: 'cursor-A1' });

  expect(client.getRequestResult(requestA).posts.items.map(({ node }) => node.id)).toEqual([
    'post-A1',
    'post-A2',
  ]);
  expect(client.getRequestResult(requestB).posts.items.map(({ node }) => node.id)).toEqual([
    'post-B1',
  ]);

  await client.mutations.createPost({
    input: { title: 'New' },
    optimistic: { id: 'post-new', title: 'New' },
    view: PostView,
  });

  expect(client.getRequestResult(requestA).posts.items.map(({ node }) => node.id)).toEqual([
    'post-A1',
    'post-A2',
  ]);
  expect(client.getRequestResult(requestB).posts.items.map(({ node }) => node.id)).toEqual([
    'post-B1',
  ]);
});

test(`'request' refetches cached data when using 'store-and-network' mode`, async () => {
  type Post = { __typename: 'Post'; content: string; id: string };

  const fetchById = vi
    .fn()
    .mockResolvedValue([{ __typename: 'Post', content: 'Banana', id: 'post-1' }]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  const entityId = toEntityId('Post', 'post-1');
  client.store.merge(
    entityId,
    { __typename: 'Post', content: 'Cached', id: 'post-1' },
    new Set(['__typename', 'content', 'id']),
  );

  await client.request({ post: { ids: ['post-1'], view: PostView } }, { mode: 'cache-first' });

  expect(fetchById).toHaveBeenCalledTimes(0);

  await client.request(
    { post: { ids: ['post-1'], view: PostView } },
    { mode: 'stale-while-revalidate' },
  );

  expect(fetchById).toHaveBeenCalledTimes(1);
});

test(`'request' only fetches once when cache is missing for 'store-and-network'`, async () => {
  type Post = { __typename: 'Post'; content: string; id: string };

  const fetchById = vi
    .fn()
    .mockResolvedValue([{ __typename: 'Post', content: 'Banana', id: 'post-1' }]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  await client.request(
    {
      post: {
        ids: ['post-1'],
        view: PostView,
      },
    },
    { mode: 'stale-while-revalidate' },
  );

  expect(fetchById).toHaveBeenCalledTimes(1);
});

test(`'request' waits for a network response when using 'network' mode`, async () => {
  type Post = { __typename: 'Post'; content: string; id: string };

  let resolveFetch: ((value: Array<Post>) => void) | undefined;
  const fetchById = vi.fn(
    () =>
      new Promise<Array<Post>>((resolve) => {
        resolveFetch = resolve;
      }),
  );

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  const entityId = toEntityId('Post', 'post-1');
  client.store.merge(
    entityId,
    { __typename: 'Post', content: 'Cached', id: 'post-1' },
    new Set(['__typename', 'content', 'id']),
  );

  let resolved = false;
  const promise = client
    .request(
      {
        post: {
          ids: ['post-1'],
          type: 'Post',
          view: PostView,
        },
      },
      { mode: 'network-only' },
    )
    .then(() => {
      resolved = true;
      return resolved;
    });

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(resolved).toBe(false);

  resolveFetch?.([{ __typename: 'Post', content: 'Banana', id: 'post-1' }]);

  expect(await promise).toBe(true);
});

test(`'request' refetches every time for 'network-only' mode`, async () => {
  type Post = { __typename: 'Post'; content: string; id: string };

  const fetchById = vi
    .fn()
    .mockResolvedValueOnce([{ __typename: 'Post', content: 'First', id: 'post-1' }])
    .mockResolvedValueOnce([{ __typename: 'Post', content: 'Second', id: 'post-1' }]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const request = { post: { ids: ['post-1'], view: PostView } };

  await client.request(request, { mode: 'network-only' });
  await client.request(request, { mode: 'network-only' });

  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({
    content: 'Second',
  });
});

test(`'request' revalidates every time for 'stale-while-revalidate' mode`, async () => {
  type Post = { __typename: 'Post'; content: string; id: string };

  const fetchById = vi
    .fn()
    .mockResolvedValueOnce([{ __typename: 'Post', content: 'First', id: 'post-1' }])
    .mockResolvedValueOnce([{ __typename: 'Post', content: 'Second', id: 'post-1' }]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const request = { post: { ids: ['post-1'], view: PostView } };

  await client.request(request, { mode: 'stale-while-revalidate' });
  await client.request(request, { mode: 'stale-while-revalidate' });

  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({
    content: 'Second',
  });
});

test(`'request' retries cache-first requests after a rejection`, async () => {
  type Post = { __typename: 'Post'; id: string };

  const fetchById = vi
    .fn()
    .mockRejectedValueOnce(new Error('temporary'))
    .mockResolvedValueOnce([{ __typename: 'Post', id: 'post-1' }]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true });
  const request = { post: { id: 'post-1', view: PostView } };
  const firstRequest = client.request(request);

  await expect(firstRequest).rejects.toThrow('temporary');

  const retriedRequest = client.request(request);
  expect(retriedRequest).toBe(firstRequest);

  await expect(retriedRequest).resolves.toEqual({
    post: expect.objectContaining({ id: 'post-1' }),
  });

  expect(fetchById).toHaveBeenCalledTimes(2);
});

test(`'request' reuses the same handle after cache-first fulfillment`, async () => {
  type Post = { __typename: 'Post'; content: string; id: string };

  const fetchById = vi
    .fn()
    .mockResolvedValue([{ __typename: 'Post', content: 'Apple', id: 'post-1' }]);

  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  const request = Object.freeze({
    post: Object.freeze({
      id: 'post-1',
      view: PostView,
    }),
  });

  const firstRequest = client.request(request);

  await expect(firstRequest).resolves.toEqual({
    post: expect.objectContaining({ id: 'post-1' }),
  });

  const secondRequest = client.request(request);
  expect(secondRequest).toBe(firstRequest);

  const requests = client['requests'];
  expect(requests.size).toBe(1);
  expect([...requests.values()][0]?.get('cache-first')).toBe(firstRequest);

  await expect(secondRequest).resolves.toEqual({
    post: expect.objectContaining({ id: 'post-1' }),
  });

  expect(fetchById).toHaveBeenCalledTimes(1);
});

test(`'readView' returns list metadata when available`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
  });

  const commentAId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    commentAId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Apple',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const commentBId = toEntityId('Comment', 'comment-2');
  client.store.merge(
    commentBId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Banana',
      id: 'comment-2',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );

  const postId = toEntityId('Post', 'post-1');
  const commentIds = [commentAId, commentBId];
  client.store.setList(getListKey(postId, 'comments'), {
    cursors: ['cursor-a', 'cursor-b'],
    ids: commentIds,
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-b',
    },
  });

  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs(commentIds),
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  const PostView = view<Post>()({
    comments: {
      items: {
        cursor: true,
        node: CommentView,
      },
      pagination: {
        hasNext: true,
        nextCursor: true,
      },
    },
    id: true,
  });

  const postRef = client.ref<Post>('Post', 'post-1', PostView);

  const result = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );

  expect(result.comments?.items).toHaveLength(2);
  expect(result.comments?.items?.map(({ node }) => node?.id)).toEqual(['comment-1', 'comment-2']);
  expect(result.comments?.items?.[0]?.cursor).toBe('cursor-a');
  expect(result.comments?.items?.[1]?.cursor).toBe('cursor-b');
  expect(result.comments?.pagination).toEqual({
    hasNext: true,
    nextCursor: 'cursor-b',
  });
});

test('stores connection lists using argument hashes', () => {
  type Comment = { __typename: 'Comment'; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: string;
  };

  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ id: true });
  const PostView = view<Post>()({
    comments: {
      args: { after: 'cursor-10', first: 3 },
      items: { node: CommentView },
    },
  });

  const plan = getSelectionPlan(PostView, null);

  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: {
        items: [
          { node: { __typename: 'Comment', id: 'comment-1' } },
          { node: { __typename: 'Comment', id: 'comment-2' } },
        ],
      },
      id: 'post-1',
    },
    plan.paths,
    plan,
  );

  const postId = toEntityId('Post', 'post-1');
  expect(
    client.store.getList(getListKey(postId, 'comments', plan.args.get('comments')?.hash)),
  ).toEqual([toEntityId('Comment', 'comment-1'), toEntityId('Comment', 'comment-2')]);
});

test(`'loadConnection' scopes args to the connection field`, async () => {
  const fetchById = vi.fn(async () => [
    {
      comments: {
        items: [
          {
            cursor: 'cursor-2',
            node: {
              __typename: 'Comment',
              content: 'Second comment',
              id: 'comment-2',
            },
          },
        ],
        pagination: {
          hasNext: false,
          hasPrevious: true,
        },
      },
    },
  ]);

  const client = createClient({
    roots: {},
    transport: {
      fetchById,
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: [],
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );

  const metadata = {
    args: { first: 2 },
    field: 'comments',
    hash: 'hash',
    key: getListKey(postId, 'comments', 'hash'),
    owner: postId,
    procedure: 'Post.comments',
    type: 'Comment',
  } satisfies ConnectionMetadata;

  await client.loadConnection(CommentView, metadata, { after: 'cursor-1' });

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(fetchById).toHaveBeenCalledWith(
    'Post',
    ['post-1'],
    new Set(['comments.content', 'comments.id']),
    { comments: { after: 'cursor-1', first: 2 } },
  );
});

test('nested connection inserts stay attached to an unresolved trailing edge while more pages load', async () => {
  type CreateCommentInput = { content: string; postId: string };
  type CommentConnectionResult = {
    items: Array<{ cursor?: string; node: { id: string } | null }>;
    pagination?: { hasNext?: boolean; nextCursor?: string };
  };

  const createComment = (id: string) =>
    ({
      __typename: 'Comment',
      author: null,
      content: `Comment ${id}`,
      id,
    }) satisfies Comment;

  const fetchById = vi
    .fn()
    .mockResolvedValueOnce([
      {
        __typename: 'Post',
        comments: {
          items: [
            { cursor: 'cursor-3', node: createComment('comment-3') },
            { cursor: 'cursor-4', node: createComment('comment-4') },
          ],
          pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-4' },
        },
        id: 'post-1',
      },
    ])
    .mockResolvedValueOnce([
      {
        __typename: 'Post',
        comments: {
          items: [
            { cursor: 'cursor-5', node: createComment('comment-5') },
            { cursor: 'cursor-6', node: createComment('comment-6') },
            { cursor: 'cursor-7', node: createComment('comment-7') },
            { cursor: 'cursor-8', node: createComment('comment-8') },
            { cursor: 'cursor-9', node: createComment('comment-9') },
            { cursor: 'cursor-10', node: createComment('comment-10') },
          ],
          pagination: { hasNext: false, hasPrevious: false, nextCursor: 'cursor-10' },
        },
        id: 'post-1',
      },
    ]);

  const mutate = vi.fn().mockResolvedValue({
    __typename: 'Comment',
    author: null,
    content: 'Comment comment-11',
    id: 'comment-11',
    post: {
      __typename: 'Post',
      comments: [],
      content: 'Post',
      id: 'post-1',
      likes: 0,
    },
  } satisfies Comment);

  const mutations = {
    addComment: mutation<Comment, CreateCommentInput, Comment>('Comment'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      fetchById,
      mutate,
    },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { post: { type: 'Post' } }, type: 'Comment' },
    ],
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
    post: { id: true },
  });

  const CommentConnectionView = {
    args: { first: 2 },
    items: {
      cursor: true,
      node: CommentView,
    },
    pagination: {
      hasNext: true,
      nextCursor: true,
    },
  };

  const PostView = view<Post>()({
    comments: CommentConnectionView,
    id: true,
  });

  const plan = getSelectionPlan(PostView, null);

  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: {
        items: [
          { cursor: 'cursor-1', node: createComment('comment-1') },
          { cursor: 'cursor-2', node: createComment('comment-2') },
        ],
        pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-2' },
      },
      id: 'post-1',
    },
    plan.paths,
    plan,
  );

  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const initialPost = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );

  const mutationPromise = client.mutations.addComment({
    input: { content: 'Draft', postId: 'post-1' },
    insert: { into: initialPost.comments, position: 'after' },
    optimistic: {
      author: null,
      content: 'Draft',
      id: 'optimistic:comment-11',
      post: { id: 'post-1' },
    },
    view: CommentView,
  });

  let post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );
  let comments = post.comments as CommentConnectionResult;

  expect(comments.items.map(({ node }) => node?.id)).toEqual([
    'comment-1',
    'comment-2',
    'optimistic:comment-11',
  ]);

  await mutationPromise;

  post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );
  comments = post.comments as CommentConnectionResult;
  const metadata = (comments as AnyRecord)[ConnectionTag as any] as ConnectionMetadata | undefined;

  expect(comments.items.map(({ node }) => node?.id)).toEqual([
    'comment-1',
    'comment-2',
    'comment-11',
  ]);

  await client.loadConnection(CommentConnectionView, metadata!, { after: 'cursor-2' });

  post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );
  comments = post.comments as CommentConnectionResult;
  expect(comments.items.map(({ node }) => node?.id)).toEqual([
    'comment-1',
    'comment-2',
    'comment-3',
    'comment-4',
    'comment-11',
  ]);

  await client.loadConnection(CommentConnectionView, metadata!, { after: 'cursor-4' });

  post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );
  comments = post.comments as CommentConnectionResult;
  expect(comments.items.map(({ node }) => node?.id)).toEqual([
    'comment-1',
    'comment-2',
    'comment-3',
    'comment-4',
    'comment-5',
    'comment-6',
    'comment-7',
    'comment-8',
    'comment-9',
    'comment-10',
    'comment-11',
  ]);
});

test('pending optimistic nested prepends stay visible in plain list views', async () => {
  type CreateCommentInput = { content: string; postId: string };

  const createComment = (id: string) =>
    ({
      __typename: 'Comment',
      author: null,
      content: `Comment ${id}`,
      id,
    }) satisfies Comment;

  const mutations = {
    addComment: mutation<Comment, CreateCommentInput, Comment>('Comment'),
  };
  let resolveMutation: ((value: Comment) => void) | undefined;
  const mutate = vi.fn(
    () =>
      new Promise<Comment>((resolve) => {
        resolveMutation = resolve;
      }),
  ) as NonNullable<
    NonNullable<
      Parameters<typeof createClient<[FateRoots, typeof mutations]>>[0]['transport']
    >['mutate']
  >;

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { post: { type: 'Post' } }, type: 'Comment' },
    ],
  });

  const CommentView = view<Comment>()({
    content: true,
    id: true,
    post: { id: true },
  });
  const CommentConnectionView = {
    items: {
      node: CommentView,
    },
    pagination: {
      hasPrevious: true,
      previousCursor: true,
    },
  };
  const PostConnectionView = view<Post>()({
    comments: CommentConnectionView,
    id: true,
  });
  const PlainPostView = view<Post>()({
    comments: view<Comment>()({
      content: true,
      id: true,
    }),
    id: true,
  });

  const plan = getSelectionPlan(PostConnectionView, null);

  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: {
        items: [
          { cursor: 'cursor-3', node: createComment('comment-3') },
          { cursor: 'cursor-4', node: createComment('comment-4') },
        ],
        pagination: { hasNext: false, hasPrevious: true, previousCursor: 'cursor-3' },
      },
      id: 'post-1',
    },
    plan.paths,
    plan,
  );

  const postRef = client.ref<Post>('Post', 'post-1', PlainPostView);

  const mutationPromise = client.mutations.addComment({
    input: { content: 'Draft', postId: 'post-1' },
    insert: 'before',
    optimistic: {
      author: null,
      content: 'Draft',
      id: 'optimistic:comment-2',
      post: { id: 'post-1' },
    },
    view: CommentView,
  });

  let post = unwrap(
    client.readView<Post, SelectionOf<typeof PlainPostView>, typeof PlainPostView>(
      PlainPostView,
      postRef,
    ),
  );
  expect(post.comments.map((comment) => comment?.id)).toEqual([
    'optimistic:comment-2',
    'comment-3',
    'comment-4',
  ]);

  resolveMutation?.({
    __typename: 'Comment',
    author: null,
    content: 'Comment comment-2',
    id: 'comment-2',
    post: {
      __typename: 'Post',
      comments: [],
      content: 'Post',
      id: 'post-1',
      likes: 0,
    },
  });
  await mutationPromise;

  post = unwrap(
    client.readView<Post, SelectionOf<typeof PlainPostView>, typeof PlainPostView>(
      PlainPostView,
      postRef,
    ),
  );
  expect(post.comments.map((comment) => comment?.id)).toEqual([
    'comment-2',
    'comment-3',
    'comment-4',
  ]);
});

test(`mutation results with arrays mark nested fields as fetched`, async () => {
  type CommentResult = { __typename: 'Comment'; content: string; id: string };
  type UpdatePostInput = { id: string };
  type UpdatePostResult = {
    __typename: 'Post';
    comments: Array<CommentResult>;
    id: string;
  };

  const mutate = vi.fn().mockResolvedValue({
    __typename: 'Post',
    comments: [
      {
        __typename: 'Comment',
        content: 'Banana from mutation',
        id: 'comment-1',
      },
    ],
    id: 'post-1',
  } satisfies UpdatePostResult);

  const mutations = {
    updatePost: mutation<Post, UpdatePostInput, UpdatePostResult>('Post'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate,
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  await client.mutations.updatePost({
    input: { id: 'post-1' },
  });

  const commentEntityId = toEntityId('Comment', 'comment-1');
  expect(client.store.read(commentEntityId)).toMatchObject({
    __typename: 'Comment',
    content: 'Banana from mutation',
    id: 'comment-1',
  });

  const missing = client.store.missingForSelection(commentEntityId, ['content', 'id']);

  expect(missing).toEqual(new Set());
});

test(`mutation results with connections reuse view args and hydrate nodes`, async () => {
  type UpdatePostInput = { id: string };
  type UpdatePostResult = {
    __typename: 'Post';
    comments: {
      items: Array<{
        cursor: string;
        node: Comment;
      }>;
      pagination: {
        hasNext: boolean;
        hasPrevious: boolean;
        nextCursor?: string;
        previousCursor?: string;
      };
    };
    id: string;
  };

  const fetchById = vi.fn(async () => []);
  const mutate = vi.fn(
    async (key: 'updatePost', input: unknown, select: Set<string>, selectionArgs?: unknown) => {
      expect(key).toBe('updatePost');
      expect(select).toBeInstanceOf(Set);
      expect(selectionArgs).toEqual({ comments: { first: 1 } });
      expect(input).toEqual({ id: 'post-1' });

      return {
        __typename: 'Post',
        comments: {
          items: [
            {
              cursor: 'comment-1',
              node: {
                __typename: 'Comment',
                author: {
                  __typename: 'User',
                  id: 'user-1',
                  name: 'Alice',
                },
                content: 'Banana from mutation',
                id: 'comment-1',
              },
            },
          ],
          pagination: {
            hasNext: false,
            hasPrevious: false,
            nextCursor: undefined,
            previousCursor: undefined,
          },
        },
        id: 'post-1',
      } satisfies UpdatePostResult;
    },
  );

  const mutations = {
    updatePost: mutation<Post, UpdatePostInput, UpdatePostResult>('Post'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      fetchById,
      mutate: mutate as any,
    },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { author: { type: 'User' } }, type: 'Comment' },
      { type: 'User' },
    ],
  });

  const CommentView = view<Comment>()({
    author: {
      id: true,
      name: true,
    },
    content: true,
    id: true,
  });
  const PostView = view<Post>()({
    comments: {
      args: { first: 1 },
      items: { node: CommentView },
    },
    id: true,
  });

  await client.mutations.updatePost({
    input: { id: 'post-1' },
    view: PostView,
  });

  expect(mutate).toHaveBeenCalledWith('updatePost', { id: 'post-1' }, expect.any(Set), {
    comments: { first: 1 },
  });
  expect(fetchById).not.toHaveBeenCalled();

  const commentEntityId = toEntityId('Comment', 'comment-1');
  expect(
    client.store.missingForSelection(commentEntityId, [
      'author',
      'author.id',
      'author.name',
      'content',
      'id',
    ]),
  ).toEqual(new Set());

  const commentRef = client.ref<Comment>('Comment', 'comment-1', CommentView);
  const comment = unwrap(
    client.readView<Comment, SelectionOf<typeof CommentView>, typeof CommentView>(
      CommentView,
      commentRef,
    ),
  );

  expect(comment.id).toBe('comment-1');
  expect(comment.content).toBe('Banana from mutation');
  expect(comment.author).toEqual({
    __typename: 'User',
    id: 'user-1',
    name: 'Alice',
  });

  const postPlan = getSelectionPlan(PostView, null);
  const listKey = getListKey(
    toEntityId('Post', 'post-1'),
    'comments',
    postPlan.args.get('comments')?.hash,
  );
  expect(client.store.getList(listKey)).toEqual([toEntityId('Comment', 'comment-1')]);
});

test('mutations do not reset previously loaded connection entries', async () => {
  type UpdatePostInput = { id: string };
  type UpdatePostResult = {
    __typename: 'Post';
    comments: {
      items: Array<{ cursor: string; node: Comment }>;
      pagination: { hasNext: boolean; nextCursor?: string };
    };
    id: string;
  };

  const mutate = vi
    .fn<(key: 'updatePost', input: unknown, select: Set<string>) => Promise<UpdatePostResult>>()
    .mockResolvedValue({
      __typename: 'Post',
      comments: {
        items: [
          {
            cursor: 'cursor-1',
            node: {
              __typename: 'Comment',
              author: null,
              content: 'Updated comment',
              id: 'comment-1',
            },
          },
        ],
        pagination: { hasNext: true, nextCursor: 'cursor-1' },
      },
      id: 'post-1',
    });

  const mutations = {
    updatePost: mutation<Post, UpdatePostInput, UpdatePostResult>('Post'),
  };

  const client = createClient<[FateRoots, typeof mutations]>({
    mutations,
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
      mutate: mutate as any,
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ content: true, id: true });
  const PostView = view<Post>()({
    comments: {
      args: { first: 1 },
      items: { cursor: true, node: CommentView },
      pagination: { hasNext: true, nextCursor: true },
    },
    id: true,
  });

  const plan = getSelectionPlan(PostView, null);
  const postId = toEntityId('Post', 'post-1');
  const commentAId = toEntityId('Comment', 'comment-1');
  const commentBId = toEntityId('Comment', 'comment-2');
  const listKey = getListKey(postId, 'comments', plan.args.get('comments')?.hash);

  client.store.merge(
    commentAId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Original comment',
      id: 'comment-1',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );
  client.store.merge(
    commentBId,
    {
      __typename: 'Comment',
      author: null,
      content: 'Second comment',
      id: 'comment-2',
    },
    new Set(['__typename', 'author', 'content', 'id']),
  );
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([commentAId, commentBId]),
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'id']),
  );
  client.store.setList(listKey, {
    ids: [commentAId, commentBId],
    pagination: { hasNext: true, hasPrevious: false, nextCursor: 'cursor-2' },
  });

  await client.mutations.updatePost({
    input: { id: 'post-1' },
    view: PostView,
  });

  expect(client.store.getList(listKey)).toEqual([commentAId, commentBId]);
  const postRecord = client.store.read(postId);
  expect(getNodeRefIds(postRecord?.comments)).toEqual([commentAId, commentBId]);
  expect(client.store.read(commentAId)).toMatchObject({
    content: 'Updated comment',
    id: 'comment-1',
  });
});

test('notifies parent subscribers when nested connection metadata changes', () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });

  const CommentView = view<Comment>()({ content: true, id: true });
  const PostView = view<Post>()({
    comments: {
      args: { first: 1 },
      items: { cursor: true, node: CommentView },
      pagination: { hasNext: true, nextCursor: true },
    },
    id: true,
  });
  const plan = getSelectionPlan(PostView, null);

  const writePost = (cursor: string, pagination: { hasNext: boolean; nextCursor: string }) =>
    client.write(
      'Post',
      {
        __typename: 'Post',
        comments: {
          items: [
            {
              cursor,
              node: {
                __typename: 'Comment',
                author: null,
                content: 'Comment',
                id: 'comment-1',
              },
            },
          ],
          pagination: { hasPrevious: false, ...pagination },
        },
        id: 'post-1',
      },
      plan.paths,
      plan,
    );

  writePost('cursor-1', { hasNext: true, nextCursor: 'cursor-1' });

  const postId = toEntityId('Post', 'post-1');
  const subscriber = vi.fn();
  client.store.subscribe(postId, new Set(['comments']), subscriber);

  writePost('cursor-2', { hasNext: false, nextCursor: 'cursor-2' });

  expect(subscriber).toHaveBeenCalledTimes(1);

  const postRef = client.ref<Post>('Post', 'post-1', PostView);
  const post = unwrap(
    client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, postRef),
  );
  const comments = post.comments;

  expect(comments.items[0]?.cursor).toBe('cursor-2');
  expect(comments.pagination).toEqual({
    hasNext: false,
    nextCursor: 'cursor-2',
  });
});

test(`'write' registers list state for entity lists`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
  });

  client.write(
    'Post',
    {
      __typename: 'Post',
      comments: [
        { __typename: 'Comment', content: 'First', id: 'comment-1' },
        { __typename: 'Comment', content: 'Second', id: 'comment-2' },
      ],
      content: 'Example',
      id: 'post-1',
    },
    new Set([
      '__typename',
      'comments',
      'comments.__typename',
      'comments.content',
      'comments.id',
      'content',
      'id',
    ]),
  );

  const postId = toEntityId('Post', 'post-1');
  const commentIds = [toEntityId('Comment', 'comment-1'), toEntityId('Comment', 'comment-2')];

  expect(client.store.getList(getListKey(postId, 'comments'))).toEqual(commentIds);
});

test(`'linkParentLists' maintains list registrations for parent entities`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      {
        fields: { comments: { listOf: 'Comment' } },
        type: 'Post',
      },
      {
        fields: { post: { type: 'Post' } },
        type: 'Comment',
      },
    ],
  });

  const postId = toEntityId('Post', 'post-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: [],
      content: 'Example',
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'content', 'id']),
  );

  client.write(
    'Comment',
    {
      __typename: 'Comment',
      content: 'Banana',
      id: 'comment-1',
      post: { __typename: 'Post', id: 'post-1' },
    },
    new Set(['__typename', 'content', 'id', 'post', 'post.__typename', 'post.id']),
    undefined,
    'after',
  );

  const commentId = toEntityId('Comment', 'comment-1');
  expect(client.store.getList(getListKey(postId, 'comments'))).toEqual([commentId]);
});

test('implicit inserts respect a null parent field while updating loaded filtered lists', () => {
  const client = createClient({
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { post: { type: 'Post' } }, type: 'Comment' },
    ],
  });
  const post = toEntityId('Post', '1');
  client.store.merge(post, { comments: null, id: '1' }, new Set(['comments', 'id']));
  const filtered = getListKey(post, 'comments', 'filtered');
  client.store.setList(filtered, { ids: [] });
  client.write(
    'Comment',
    { id: '2', post: { id: '1' } },
    new Set(['id', 'post', 'post.id']),
    undefined,
    'after',
  );
  expect(client.store.getList(filtered)).toEqual([toEntityId('Comment', '2')]);
  expect(client.store.read(post)?.comments).toBeNull();
  expect(client.store.getListState(getListKey(post, 'comments'))).toBeUndefined();
});

test(`'linkParentLists' keeps unresolved inserts pending across scoped lists`, () => {
  const client = createClient({
    roots: {},
    transport: {
      async fetchById() {
        return [];
      },
    },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { post: { type: 'Post' } }, type: 'Comment' },
    ],
  });

  const postId = toEntityId('Post', 'post-1');
  const existingCommentId = toEntityId('Comment', 'comment-1');
  client.store.merge(
    postId,
    {
      __typename: 'Post',
      comments: createNodeRefs([existingCommentId]),
      content: 'Example',
      id: 'post-1',
    },
    new Set(['__typename', 'comments', 'content', 'id']),
  );

  const pagination = {
    hasNext: true,
    hasPrevious: false,
    nextCursor: 'next-cursor',
    previousCursor: 'prev-cursor',
  };
  const defaultListKey = getListKey(postId, 'comments');
  const scopedListKey = getListKey(postId, 'comments', 'filtered');
  client.store.setList(defaultListKey, {
    cursors: ['cursor-1'],
    ids: [existingCommentId],
    pagination,
  });
  client.store.setList(scopedListKey, {
    cursors: ['cursor-1'],
    ids: [existingCommentId],
    pagination,
  });

  client.write(
    'Comment',
    {
      __typename: 'Comment',
      content: 'Banana',
      id: 'comment-2',
      post: { __typename: 'Post', id: 'post-1' },
    },
    new Set(['__typename', 'content', 'id', 'post', 'post.__typename', 'post.id']),
    undefined,
    'after',
  );

  const newCommentId = toEntityId('Comment', 'comment-2');
  expect(client.store.getListState(defaultListKey)).toEqual({
    cursors: ['cursor-1'],
    ids: [existingCommentId],
    pagination,
    pendingAfterIds: [newCommentId],
  });
  expect(client.store.getListState(scopedListKey)).toEqual({
    cursors: ['cursor-1'],
    ids: [existingCommentId],
    pagination,
    pendingAfterIds: [newCommentId],
  });
});

test.each([undefined, 'filter-id'])(
  'keeps the connection owner separate from nested pagination arguments (id: %s)',
  async (id) => {
    const fetchById = vi.fn(async () => []);
    const client = createClient({
      roots: {},
      transport: { fetchById },
      types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
    });
    const CommentView = view<Comment>()({ content: true, id: true });
    const args = id ? { first: 2, id } : { first: 2 };

    const PostView = view<Post>()({ comments: { args, items: { node: CommentView } }, id: true });
    const plan = getSelectionPlan(PostView, null);
    client.write('Post', { comments: [], id: 'post-1' }, plan.paths, plan);
    const snapshot = await client.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(
      PostView,
      client.ref('Post', 'post-1', PostView),
    );
    const metadata = (
      snapshot.data.comments as typeof snapshot.data.comments & {
        [ConnectionTag]: ConnectionMetadata;
      }
    )[ConnectionTag];
    expect(metadata.args).toEqual(args);

    await client.loadConnection(CommentView, metadata, { after: 'cursor-1' });

    expect(fetchById).toHaveBeenCalledExactlyOnceWith(
      'Post',
      ['post-1'],
      new Set(['comments.content', 'comments.id']),
      { comments: { ...args, after: 'cursor-1' } },
    );
  },
);

test('keeps concrete refetch coverage independent for sibling records', async () => {
  type Team = { __typename: 'Team'; id: string; slug: string };
  type Group = { __typename: 'Group'; id: string; members: Array<User | Team> };
  const client = createClient({
    roots: {
      group: clientRoot<Group, 'Group'>('Group'),
      team: clientRoot<Team, 'Team'>('Team'),
      user: clientRoot<User, 'User'>('User'),
    },
    transport: {
      fetchById: async () => [],
      fetchQuery: async () => ({
        id: 'group',
        members: {
          items: [
            { node: { __typename: 'User', id: 'first', name: 'First' } },
            { node: { __typename: 'User', id: 'second' } },
            { node: { __typename: 'Team', id: 'third', slug: 'third-team' } },
          ],
        },
      }),
    },
    types: [
      {
        fields: { members: { listOf: 'Node', possibleTypes: ['User', 'Team'] } },
        type: 'Group',
      },
      { possibleTypes: ['User', 'Team'], type: 'Node' },
      { refetch: { args: { name: { field: 'name' } }, root: 'user' }, type: 'User' },
      { refetch: { args: { slug: { field: 'slug' } }, root: 'team' }, type: 'Team' },
    ],
  });
  const Members = view<Group>()({ members: { items: { node: { id: true } } } });
  await client.request({ group: { view: Members } });
  expect(client.store.read('User:first')).toMatchObject({ name: 'First' });
  expect(client.store.missingForSelection('User:first', ['name'])).toEqual(new Set());
  expect(client.store.missingForSelection('User:second', ['name'])).toEqual(new Set(['name']));
  expect(client.store.read('Team:third')).toMatchObject({ slug: 'third-team' });
  expect(client.store.missingForSelection('Team:third', ['slug'])).toEqual(new Set());
});
