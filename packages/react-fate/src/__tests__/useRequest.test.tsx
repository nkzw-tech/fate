/**
 * @vitest-environment happy-dom
 */

import {
  createClient,
  clientRoot,
  defer,
  toEntityId,
  view,
  type Deferred,
  type RequestOptions,
  type ViewRef,
} from '@nkzw/fate';
import { act, Activity, StrictMode, Suspense, use, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, expectTypeOf, onTestFinished, test, vi } from 'vite-plus/test';
import { FateClient } from '../context.tsx';
import { useListView, useView } from '../index.tsx';
import { useRequest } from '../useRequest.tsx';

// @ts-expect-error React 🤷‍♂️
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; content: string; id: string };

type User = { __typename: 'User'; id: string; name: string };

type Comment = { __typename: 'Comment'; content: string; id: string };

type PostWithAuthor = Post & { author: User };

type PostWithComments = Post & { comments: Array<Comment> };

const DeferredCommentView = view<Comment>()({
  content: true,
  id: true,
});

const DeferredCommentConnectionView = {
  items: { node: DeferredCommentView },
};

const DeferredUserView = view<User>()({
  id: true,
  name: true,
});

const DeferredCommentRow = ({ comment }: { comment: ViewRef<'Comment'> }) => {
  const commentData = useView(DeferredCommentView, comment);
  return <span>{commentData.content}</span>;
};

const DeferredComments = ({
  comments,
}: {
  comments: Deferred<{ items: ReadonlyArray<{ node: ViewRef<'Comment'> }> }>;
}) => {
  const [items] = useListView(DeferredCommentConnectionView, comments);
  return (
    <span>
      {items.map(({ node }) => (
        <DeferredCommentRow comment={node} key={node.id} />
      ))}
    </span>
  );
};

const DeferredAuthor = ({ author }: { author: Deferred<ViewRef<'User'>> }) => {
  const authorData = useView(DeferredUserView, author);
  return <span>{authorData.name}</span>;
};

const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const jsonRoundTrip = <T,>(value: T): T => {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Verify JSON transport compatibility.
  return JSON.parse(JSON.stringify(value)) as T;
};

test.each([
  { mode: { staleAfter: 0 }, timeout: undefined },
  { mode: undefined, timeout: undefined },
  { mode: 'network-only', timeout: undefined },
  { mode: 'network-only', timeout: 5000 },
  { mode: 'stale-while-revalidate', timeout: undefined },
  { mode: 'stale-while-revalidate', timeout: 5000 },
] as const)(
  'refreshes $mode ($timeout) when a keyed component replaces its owner',
  async (options) => {
    let content = 'Before';
    const committed: Array<string> = [];
    const fetchById = vi.fn(async () => [{ __typename: 'Post', content, id: 'post-1' }]);
    const client = createClient({
      requestMode: options.mode === undefined ? { staleAfter: 0 } : 'cache-first',
      roots: { post: clientRoot('Post') },
      transport: { fetchById },
      types: [{ fields: { content: 'scalar' }, type: 'Post' }],
    });
    const PostView = view<Post>()({ content: true, id: true });
    const Component = () => {
      const { post } = useRequest({ post: { id: 'post-1', view: PostView } }, options);
      const { content } = useView(PostView, post);
      useLayoutEffect(() => {
        committed.push(content);
      }, [content]);
      return <span>{content}</span>;
    };
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (key: number) => (
      <FateClient client={client}>
        <Suspense fallback={<span>Loading</span>}>
          <Component key={key} />
        </Suspense>
      </FateClient>
    );

    try {
      await act(async () => {
        root.render(render(0));
        await flushAsync();
      });
      expect(container.textContent).toBe('Before');
      expect(fetchById).toHaveBeenCalledTimes(1);

      content = 'After';
      await act(async () => {
        root.render(render(1));
        await flushAsync();
      });
      expect(fetchById).toHaveBeenCalledTimes(2);
      expect(container.textContent).toBe('After');
      if (options.mode === 'network-only') {
        // A refresh after committing the old value is not a network-only fix.
        expect(committed).toEqual(['Before', 'After']);
      }
    } finally {
      await act(async () => root.unmount());
    }
  },
);

test('shares a pending network-only request and refreshes a mount retried after commit', async () => {
  const blocker = Promise.withResolvers<void>();
  let content = 'Shared';
  const fetchById = vi.fn(async () => [{ __typename: 'Post', content, id: 'post-1' }]);
  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ fields: { content: 'scalar' }, type: 'Post' }],
  });
  const PostView = view<Post>()({ content: true, id: true });
  const Component = ({ delayed = false }: { delayed?: boolean }) => {
    const { post } = useRequest(
      { post: { id: 'post-1', view: PostView } },
      { mode: 'network-only' },
    );
    if (delayed) {
      use(blocker.promise);
    }
    return <span>{useView(PostView, post).content}</span>;
  };
  const container = document.createElement('div');
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(
        <FateClient client={client}>
          <Suspense fallback={<span>First loading</span>}>
            <Component />
          </Suspense>
          <Suspense fallback={<span>Second loading</span>}>
            <Component delayed />
          </Suspense>
        </FateClient>,
      );
      await flushAsync();
    });
    expect(container.textContent).toBe('SharedSecond loading');
    expect(fetchById).toHaveBeenCalledTimes(1);

    content = 'Fresh';
    await act(async () => {
      blocker.resolve();
      await flushAsync();
    });
    expect(container.textContent).toBe('FreshFresh');
    expect(fetchById).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

test('releases the shared network-only preparation after commit', async () => {
  const fetchById = vi.fn().mockResolvedValue([
    {
      __typename: 'Post',
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: {
      post: clientRoot('Post'),
    },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    id: true,
  });

  const request = { post: { ids: ['post-1'], view: PostView } };
  const requestKey = client.getRequestKey(request);
  const releaseSpy = vi.spyOn(client, 'releaseRequestKey');

  const Component = () => {
    useRequest(request, { mode: 'network-only' });
    return <span>Post</span>;
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={client}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );

    await flushAsync();
  });

  expect(fetchById).toHaveBeenCalledTimes(1);
  expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(
    requestKey,
    'network-only',
    expect.any(Object),
  );

  await act(async () => {
    reactRoot.unmount();
    await flushAsync();
  });

  expect(releaseSpy).toHaveBeenCalledTimes(1);
});

test('retains cache-first requests while mounted and disposes them on unmount', async () => {
  const fetchById = vi.fn().mockResolvedValue([
    {
      __typename: 'Post',
      content: 'Apple',
      id: 'post-1',
    },
  ]);

  const client = createClient({
    gcReleaseBufferSize: 0,
    roots: {
      post: clientRoot('Post'),
    },
    transport: { fetchById },
    types: [{ fields: { content: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  const request = { post: { id: 'post-1', view: PostView } };
  const postId = toEntityId('Post', 'post-1');

  const Component = () => {
    useRequest(request);
    return <span>Post</span>;
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={client}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );

    await flushAsync();
  });

  expect(client.store.read(postId)).toMatchObject({ content: 'Apple' });

  await act(async () => {
    reactRoot.unmount();
    await flushAsync();
  });

  expect(client.store.read(postId)).toBeUndefined();
});

test.each(['network-only', 'stale-while-revalidate'] as const)(
  'retains mounted %s data through Strict Mode effect replay',
  async (mode) => {
    const fetchById = vi
      .fn()
      .mockResolvedValue([{ __typename: 'Post', content: 'Apple', id: 'post-1' }]);
    const client = createClient({
      gcReleaseBufferSize: 0,
      roots: { post: clientRoot('Post') },
      transport: { fetchById },
      types: [{ fields: { content: 'scalar' }, type: 'Post' }],
    });
    const PostView = view<Post>()({ content: true, id: true });
    const postId = toEntityId('Post', 'post-1');
    const Component = () => {
      const { post } = useRequest(
        { post: { id: 'post-1', view: PostView } },
        { mode, timeout: 5000 },
      );
      return <span>{useView(PostView, post).content}</span>;
    };
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <FateClient client={client}>
            <StrictMode>
              <Suspense fallback="Loading">
                <Component />
              </Suspense>
            </StrictMode>
          </FateClient>,
        );
        await flushAsync();
      });
      await act(async () => {
        client.gc();
        await flushAsync();
      });
      expect(client.store.read(postId)).toMatchObject({ content: 'Apple' });
      expect(container.textContent).toBe('Apple');
      expect(fetchById).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        root.unmount();
        await flushAsync();
      });
    }
    expect(client.store.read(postId)).toBeUndefined();
  },
);

function setupActivity(mode: RequestOptions['mode'], gcReleaseBufferSize = 0) {
  const fetchList = vi.fn(async () => ({
    items: [{ cursor: 'c1', node: { __typename: 'Post', content: 'Apple', id: '1' } }],
    pagination: { hasNext: false, hasPrevious: false },
  }));
  const viewerData = { __typename: 'User', id: 'me', name: 'Ada' };
  const fetchQuery = vi.fn(async () => viewerData);
  const fetchById = vi.fn(async (_type: string, _ids: ReadonlyArray<string | number>) => []);
  const client = createClient({
    gcReleaseBufferSize,
    roots: { post: clientRoot('Post'), posts: clientRoot('Post'), viewer: clientRoot('User') },
    transport: { fetchById, fetchList, fetchQuery },
    types: [{ type: 'Post' }, { type: 'User' }],
  });
  const PostView = view<Post>()({ content: true, id: true });
  const UserView = view<User>()({ id: true, name: true });
  const request = {
    post: { id: 'absent', view: PostView },
    posts: { list: PostView },
    viewer: { view: UserView },
  };
  const renders: Array<string> = [];
  const Row = ({ post }: { post: ViewRef<'Post'> }) => useView(PostView, post).content;
  const Feed = ({ mounted }: { mounted?: boolean }) => {
    const { posts, viewer } = useRequest(request, {
      mode,
      retention: mounted ? 'mounted' : undefined,
    });
    const user = useView(UserView, viewer);
    renders.push(`${user ? user.name : 'No viewer'}:${posts.length}`);
    return (
      <>
        {user ? user.name : 'No viewer'}:
        {posts.map((post) => (
          <Row key={post.id} post={post} />
        ))}
      </>
    );
  };

  const container = document.createElement('div');
  const root = createRoot(container);
  const feed = <Feed />;
  const render = (visibility: 'hidden' | 'visible', child = feed, sibling = false) =>
    act(async () => {
      root.render(
        <StrictMode>
          <FateClient client={client}>
            <Suspense fallback="Loading">
              <Activity mode={visibility}>{child}</Activity>
            </Suspense>
            {sibling && (
              <Suspense fallback="Loading">
                <Feed />
              </Suspense>
            )}
          </FateClient>
        </StrictMode>,
      );
      await flushAsync();
    });

  onTestFinished(async () => {
    await act(async () => root.unmount());
  });
  const expectReads = (count: number) => {
    expect(fetchList).toHaveBeenCalledTimes(count);
    expect(fetchQuery).toHaveBeenCalledTimes(count);
    // Reconnecting old views must not trigger by-id reads for the viewer or rows.
    for (const [type, ids] of fetchById.mock.calls) {
      expect([type, ids]).toEqual(['Post', ['absent']]);
    }
    expect(new Set(renders)).toEqual(new Set(['Ada:1']));
  };
  const reveal = async (sibling = false) => {
    expect(client.store.read(toEntityId('Post', '1'))).toBeUndefined();
    const pending = Promise.withResolvers<typeof viewerData>();
    fetchQuery.mockReturnValueOnce(pending.promise);
    await render('visible', feed, sibling);
    expect(container.textContent).toContain('Loading');
    await act(async () => {
      pending.resolve(viewerData);
      await flushAsync();
    });
    expect(container.textContent).toBe(sibling ? 'Ada:AppleAda:Apple' : 'Ada:Apple');
  };
  return { client, container, expectReads, Feed, fetchQuery, render, request, reveal };
}

test.each(['cache-first', 'network-only', 'stale-while-revalidate', { staleAfter: 1000 }] as const)(
  'recovers collected %s requests when Activity reveals a stable child',
  async (mode) => {
    const { container, expectReads, render, reveal } = setupActivity(mode);
    await render('visible');
    expect(container.textContent).toBe('Ada:Apple');
    await render('hidden');
    expectReads(1);
    await reveal();
    expectReads(2);
  },
);

test('reconnecting a resolved optimistic ref lets the query choose the current viewer', async () => {
  const { client, container, expectReads, fetchQuery, render } = setupActivity('cache-first');
  const handle = client.retain({ viewer: { id: 'me', view: DeferredUserView } });
  try {
    await render('visible');
    await render('hidden');
    client.resolveOptimisticEntity('User:me', 'User:saved');
    client.gc();
    fetchQuery.mockResolvedValueOnce({ __typename: 'User', id: 'other', name: 'Ada' });
    await render('visible');
    expect(container.textContent).toBe('Ada:Apple');
    expectReads(2);
  } finally {
    handle.dispose();
  }
});

test('reconnecting old rows does not fetch a partially restored relationship', async () => {
  const author = { __typename: 'User', id: 'a', name: 'Ada' };
  const post = { __typename: 'Post', author, id: '1' };
  const fetchById = vi.fn(async () => [post]);
  const fetchList = vi.fn(async () => ({
    items: [{ cursor: 'c1', node: post }],
    pagination: { hasNext: false, hasPrevious: false },
  }));
  const client = createClient({
    gcReleaseBufferSize: 0,
    roots: { posts: clientRoot('Post'), user: clientRoot('User') },
    transport: { fetchById, fetchList },
    types: [{ fields: { author: { type: 'User' } }, type: 'Post' }, { type: 'User' }],
  });
  const PostView = view<PostWithAuthor>()({ author: { id: true, name: true }, id: true });
  const Row = ({ post }: { post: ViewRef<'Post'> }) => useView(PostView, post).author.name;
  function Feed() {
    const { posts } = useRequest({ posts: { list: PostView } });
    return <Row post={posts[0]} />;
  }
  const feed = <Feed />;
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (mode: 'hidden' | 'visible') =>
    act(async () => {
      root.render(
        <FateClient client={client}>
          <Suspense fallback="Loading">
            <Activity mode={mode}>{feed}</Activity>
          </Suspense>
        </FateClient>,
      );
    });
  const handle = client.retain({ user: { id: 'a', view: DeferredUserView } });
  try {
    await render('visible');
    expect(container.textContent).toBe('Ada');
    await render('hidden');
    client.gc();
    // The previous author still exists, but the post now points at an incomplete one.
    client.write(
      'Post',
      { ...post, author: { __typename: 'User', id: 'b' } },
      new Set(['id', 'author.id']),
    );
    fetchList.mockResolvedValueOnce({
      items: [{ cursor: 'c1', node: { ...post, author: { ...author, id: 'b', name: 'Bea' } } }],
      pagination: { hasNext: false, hasPrevious: false },
    });
    await render('visible');
    expect(container.textContent).toBe('Bea');
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    handle.dispose();
    await act(async () => root.unmount());
  }
});

test('revealing buffered data accepts stale lists and known by-id misses', async () => {
  const { client, container, expectReads, Feed, render, request } = setupActivity(
    'network-only',
    10,
  );
  await render('visible');
  await render('hidden');
  client.invalidate([client.getRequestResult(request).posts]);
  client.gc();
  await render('visible', <Feed />);
  expect(container.textContent).toBe('Ada:Apple');
  expectReads(1);
});

test('a fresh sibling shares the pending recovery across Suspense boundaries', async () => {
  const { expectReads, render, reveal } = setupActivity('network-only');
  await render('visible');
  await render('hidden');
  await reveal(true);
  expectReads(2);
});

test('a completed hidden recovery does not satisfy a later network-only mount', async () => {
  const { expectReads, Feed, render } = setupActivity('network-only');
  await render('visible');
  await render('hidden');
  const hidden = <Feed />;
  await render('hidden', hidden);
  expectReads(2);
  await render('hidden', hidden, true);
  expectReads(3);
});

test('changing retention on reveal still recovers collected data', async () => {
  const { expectReads, Feed, render, reveal } = setupActivity('cache-first');
  const mounted = <Feed mounted />;
  await render('visible', mounted);
  await render('hidden', mounted);
  await reveal();
  expectReads(2);
});

test('recovers an initially hidden Activity collected before its first reveal', async () => {
  const { client, expectReads, render, reveal } = setupActivity('cache-first');
  await render('hidden');
  client.gc();
  await reveal();
  expectReads(2);
});

test('recovers again after GC collects a hidden pre-render', async () => {
  const { client, expectReads, Feed, render, reveal } = setupActivity('cache-first');
  await render('visible');
  await render('hidden');
  await render('hidden', <Feed />);
  expectReads(2);
  client.gc();
  await reveal();
  expectReads(3);
});

test('preserves the order of Suspense reads when two requests recover together', async () => {
  const roots = { user: clientRoot('User') };
  const client = createClient({
    gcReleaseBufferSize: 0,
    roots,
    transport: {
      fetchById: async (_, ids) => ids.map((id) => ({ __typename: 'User', id, name: id })),
    },
    types: [{ type: 'User' }],
  });
  const UserView = view<User>()({ id: true, name: true });
  const useUser = (id: string) => {
    const request = { user: { id, view: UserView } };
    const { user } = useRequest<typeof request, typeof roots>(request);
    return useView(UserView, user);
  };
  const Pair = () => (
    <>
      {useUser('A')?.name}
      {useUser('B')?.name}
    </>
  );
  const container = document.createElement('div');
  const onRecoverableError = vi.fn();
  const root = createRoot(container, { onRecoverableError });
  const render = (mode: 'visible' | 'hidden') =>
    act(async () => {
      root.render(
        <FateClient client={client}>
          <Suspense fallback="Loading">
            <Activity mode={mode}>
              <Pair />
            </Activity>
          </Suspense>
        </FateClient>,
      );
    });
  try {
    await render('visible');
    await render('hidden');
    await render('visible');
    expect(container.textContent).toBe('AB');
    expect(onRecoverableError).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

test('distinguishes a collected query from a cached null when revealing a stable child', async () => {
  const fetchQuery = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({
    __typename: 'User',
    id: 'me',
    name: 'Ada',
  });
  const client = createClient({
    gcReleaseBufferSize: 0,
    roots: { viewer: clientRoot('User') },
    transport: { fetchById: vi.fn(), fetchQuery },
    types: [{ type: 'User' }],
  });
  const UserView = view<User>()({ id: true, name: true });
  const Viewer = () => {
    const { viewer } = useRequest({ viewer: { view: UserView } });
    return useView(UserView, viewer)?.name ?? 'Guest';
  };
  const child = <Viewer />;
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (mode: 'hidden' | 'visible') =>
    act(async () => {
      root.render(
        <FateClient client={client}>
          <Suspense fallback="Loading">
            <Activity mode={mode}>{child}</Activity>
          </Suspense>
        </FateClient>,
      );
    });
  try {
    await render('visible');
    expect(container.textContent).toBe('Guest');
    await render('hidden');
    await render('visible');
    expect(container.textContent).toBe('Ada');
    expect(fetchQuery).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

test('supports requesting a single node through `byId` calls', async () => {
  const fetchById = vi.fn().mockResolvedValue([
    {
      __typename: 'Post',
      content: 'Apple',
      id: 'post-1',
    },
  ]);

  const roots = {
    post: clientRoot('Post'),
  };
  const mutations = {};

  const client = createClient<[typeof roots, typeof mutations]>({
    roots,
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });

  const request = { post: { id: 'post-1', view: PostView } };
  const renders: Array<string> = [];

  const Component = () => {
    const { post: postRef } = useRequest<typeof request, typeof roots>(request);
    const post = useView(PostView, postRef);
    renders.push(post.content);
    return <span>{post.content}</span>;
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={client}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );
  });

  expect(renders).toEqual(['Apple']);
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test('deferred connection fields suspend inside their own boundary', async () => {
  const comments = Promise.withResolvers<Array<unknown>>();
  const fetchById = vi.fn((_type: string, _ids: Array<string | number>, select: Set<string>) => {
    const paths = [...select];
    if (paths.some((path) => path.startsWith('comments.'))) {
      return comments.promise;
    }

    return Promise.resolve([
      {
        __typename: 'Post',
        content: 'Apple',
        id: 'post-1',
      },
    ]);
  });

  const roots = {
    post: clientRoot('Post'),
  };
  const client = createClient({
    roots,
    transport: { fetchById },
    types: [
      { fields: { comments: { listOf: 'Comment' }, content: 'scalar' }, type: 'Post' },
      { fields: { content: 'scalar' }, type: 'Comment' },
    ],
  });

  const PostView = view<PostWithComments>()({
    comments: defer(DeferredCommentConnectionView),
    content: true,
    id: true,
  });

  const Component = () => {
    const { post: postRef } = useRequest({ post: { id: 'post-1', view: PostView } });
    const post = useView(PostView, postRef);
    return (
      <>
        <span>{post.content}</span>
        <Suspense fallback={<span>Loading comments</span>}>
          <DeferredComments comments={post.comments} />
        </Suspense>
      </>
    );
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={client}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );

    await flushAsync();
  });

  expect(container.textContent).toBe('AppleLoading comments');
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect([...fetchById.mock.calls[0]![2]]).toEqual(['content', 'id']);
  expect([...fetchById.mock.calls[1]![2]]).toEqual(['comments.content', 'comments.id']);

  await act(async () => {
    comments.resolve([
      {
        __typename: 'Post',
        comments: [
          {
            __typename: 'Comment',
            content: 'Banana',
            id: 'comment-1',
          },
        ],
        id: 'post-1',
      },
    ]);
    await flushAsync();
  });

  expect(container.textContent).toBe('AppleBanana');
});

test('deferred entity fields resolve through useView inside their own boundary', async () => {
  const author = Promise.withResolvers<Array<unknown>>();
  const fetchById = vi.fn((_type: string, _ids: Array<string | number>, select: Set<string>) => {
    const paths = [...select];
    if (paths.some((path) => path.startsWith('author.'))) {
      return author.promise;
    }

    return Promise.resolve([
      {
        __typename: 'Post',
        content: 'Apple',
        id: 'post-1',
      },
    ]);
  });

  const roots = {
    post: clientRoot('Post'),
  };
  const client = createClient({
    roots,
    transport: { fetchById },
    types: [
      { fields: { author: { type: 'User' }, content: 'scalar' }, type: 'Post' },
      { fields: { name: 'scalar' }, type: 'User' },
    ],
  });

  const PostView = view<PostWithAuthor>()({
    author: defer(DeferredUserView),
    content: true,
    id: true,
  });

  const Component = () => {
    const { post: postRef } = useRequest({ post: { id: 'post-1', view: PostView } });
    const post = useView(PostView, postRef);
    return (
      <>
        <span>{post.content}</span>
        <Suspense fallback={<span>Loading author</span>}>
          <DeferredAuthor author={post.author} />
        </Suspense>
      </>
    );
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={client}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );

    await flushAsync();
  });

  expect(container.textContent).toBe('AppleLoading author');

  await act(async () => {
    author.resolve([
      {
        __typename: 'Post',
        author: { __typename: 'User', id: 'user-1', name: 'Banana' },
        id: 'post-1',
      },
    ]);
    await flushAsync();
  });

  expect(container.textContent).toBe('AppleBanana');

  await act(async () => {
    client.write(
      'User',
      {
        __typename: 'User',
        id: 'user-1',
        name: 'Cherry',
      },
      new Set(['name']),
    );
    await flushAsync();
  });

  expect(container.textContent).toBe('AppleCherry');
});

test('renders cache-first requests from hydrated SSR state without refetching', async () => {
  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  const roots = {
    post: clientRoot('Post'),
  };
  const server = createClient({
    roots,
    transport: { fetchById: vi.fn() },
    types: [{ fields: { content: 'scalar' }, type: 'Post' }],
  });
  server.write(
    'Post',
    {
      __typename: 'Post',
      content: 'Hydrated',
      id: 'post-1',
    },
    new Set(['content', 'id']),
  );

  const fetchById = vi.fn();
  const browser = createClient({
    roots,
    transport: { fetchById },
    types: [{ fields: { content: 'scalar' }, type: 'Post' }],
  });
  browser.hydrate(jsonRoundTrip(server.dehydrate()));

  const Component = () => {
    const { post } = useRequest({ post: { id: 'post-1', view: PostView } });
    return <span>{useView(PostView, post).content}</span>;
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={browser}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );
  });

  expect(container.textContent).toBe('Hydrated');
  expect(fetchById).not.toHaveBeenCalled();
});

test.each([undefined, 5000])(
  'keeps a replacement reader prepared after the old cleanup (timeout=%s)',
  async (timeout) => {
    const fetchById = vi
      .fn()
      .mockResolvedValue([{ __typename: 'Post', content: 'Apple', id: 'post-1' }]);
    const client = createClient({
      roots: { post: clientRoot('Post') },
      transport: { fetchById },
      types: [{ fields: { content: 'scalar' }, type: 'Post' }],
    });
    const PostView = view<Post>()({ content: true, id: true });
    const request = { post: { id: 'post-1', view: PostView } };
    const options = { mode: 'network-only', timeout } as const;
    const Component = ({ count }: { count: number }) => {
      const { post } = useRequest({ post: { id: 'post-1', view: PostView } }, options);
      return (
        <span>
          {useView(PostView, post).content}:{count}
        </span>
      );
    };
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (key: number, count = 0) => (
      <FateClient client={client}>
        <Suspense fallback="Loading">
          <Component count={count} key={key} />
        </Suspense>
      </FateClient>
    );

    try {
      await act(async () => {
        root.render(render(0));
        await flushAsync();
      });
      expect(container.textContent).toBe('Apple:0');
      expect(fetchById).toHaveBeenCalledTimes(1);

      fetchById.mockResolvedValue([{ __typename: 'Post', content: 'Banana', id: 'post-1' }]);
      await act(async () => {
        await client.request(request, options);
        root.render(render(1));
        await flushAsync();
      });
      expect(container.textContent).toBe('Banana:0');
      // A timed imperative read has its own deadline and preparation.
      const fetches = timeout === undefined ? 2 : 3;
      expect(fetchById).toHaveBeenCalledTimes(fetches);

      await act(async () => {
        root.render(render(1, 1));
        await flushAsync();
      });
      expect(container.textContent).toBe('Banana:1');
      expect(fetchById).toHaveBeenCalledTimes(fetches);
    } finally {
      await act(async () => root.unmount());
    }
  },
);

test('does not refetch network-only inline requests during rerenders with the same key', async () => {
  const fetchById = vi.fn().mockResolvedValue([
    {
      __typename: 'Post',
      content: 'Apple',
      id: 'post-1',
    },
  ]);

  const client = createClient({
    roots: {
      post: clientRoot('Post'),
    },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  let rerender: (() => void) | undefined;

  const Component = () => {
    const [count, setCount] = useState(0);
    rerender = () => setCount((value) => value + 1);
    useRequest(
      {
        post: { id: 'post-1', view: PostView },
      },
      { mode: 'network-only' },
    );
    return <span>{count}</span>;
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={client}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );

    await flushAsync();
  });

  await act(async () => {
    rerender?.();
    await flushAsync();
  });

  expect(fetchById).toHaveBeenCalledTimes(1);
});

test('refetches network-only inline requests when the request key changes', async () => {
  const fetchById = vi.fn(async (_type: string, ids: Array<string | number>) =>
    ids.map((id) => ({
      __typename: 'Post',
      content: `Post ${id}`,
      id: String(id),
    })),
  );

  const client = createClient({
    roots: {
      post: clientRoot('Post'),
    },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });

  const PostView = view<Post>()({
    content: true,
    id: true,
  });
  let setPostId: ((id: string) => void) | undefined;

  const Component = () => {
    const [postId, setStatePostId] = useState('post-1');
    setPostId = setStatePostId;
    const { post } = useRequest(
      {
        post: { id: postId, view: PostView },
      },
      { mode: 'network-only' },
    );
    return <span>{post.id}</span>;
  };

  const container = document.createElement('div');
  const reactRoot = createRoot(container);

  await act(async () => {
    reactRoot.render(
      <FateClient client={client}>
        <Suspense fallback={null}>
          <Component />
        </Suspense>
      </FateClient>,
    );

    await flushAsync();
  });

  await act(async () => {
    setPostId?.('post-2');
    await flushAsync();
  });

  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(fetchById).toHaveBeenNthCalledWith(
    1,
    'Post',
    ['post-1'],
    new Set(['content', 'id']),
    undefined,
  );
  expect(fetchById).toHaveBeenNthCalledWith(
    2,
    'Post',
    ['post-2'],
    new Set(['content', 'id']),
    undefined,
  );
});

test('makes regular queries nullable or not depending on the root types', async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const roots = {
    user: clientRoot<User, 'User'>('User'),
    viewer: clientRoot<User | null, 'User'>('User'),
  };

  const UserView = view<User>()({
    id: true,
    name: true,
  });

  const request = { user: { view: UserView }, viewer: { view: UserView } };

  const Component = () => {
    const { user, viewer } = useRequest<typeof request, typeof roots>({
      user: { view: UserView },
      viewer: { view: UserView },
    });

    const cached = useRequest<typeof request, typeof roots>(request, { mode: 'cache-only' });
    expectTypeOf(cached?.user).toEqualTypeOf<ViewRef<'User'> | undefined>();
    expectTypeOf(cached?.viewer).toEqualTypeOf<ViewRef<'User'> | null | undefined>();
    expectTypeOf(user).toEqualTypeOf<ViewRef<'User'>>();
    expectTypeOf(viewer).toEqualTypeOf<ViewRef<'User'> | null>();
  };

  // eslint-disable-next-line no-unused-expressions, @typescript-eslint/no-unused-expressions
  Component;
});

test('cache-only requests observe misses and later writes without fetching or suspending', async () => {
  const fetchById = vi.fn(async () => [{ id: '1', name: 'Sam' }]);
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient({
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  const selected = view<User>()({ name: true });
  const request = { user: { id: '1', view: selected } };
  function Cached() {
    const result = useRequest<typeof request, typeof roots>(request, { mode: 'cache-only' });
    const user = useView(selected, result?.user);
    return <span>{user?.name ?? 'missing'}</span>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <FateClient client={client}>
        <Suspense fallback="loading">
          <Cached />
        </Suspense>
      </FateClient>,
    ),
  );
  expect(container.textContent).toBe('missing');
  expect(fetchById).not.toHaveBeenCalled();
  await act(async () => client.write('User', { id: '1', name: 'Maxima' }, new Set(['name'])));
  expect(container.textContent).toBe('Maxima');
  expect(fetchById).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('switching offline while a request is pending keeps local state and skips its Suspense gate', async () => {
  const pending = Promise.withResolvers<Array<{ id: string; name: string }>>();
  const fetchById = vi.fn(() => pending.promise);
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient({
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  const selected = view<User>()({ name: true });
  const request = { user: { id: '1', view: selected } };
  let setCount: ((count: number) => void) | undefined;
  function Screen({ online }: { online: boolean }) {
    const [count, update] = useState(0);
    setCount = update;
    const result = useRequest<typeof request, typeof roots>(request, {
      mode: online ? 'network-only' : 'cache-only',
    });
    const user = useView(selected, result?.user);
    return (
      <span>
        {count}:{user?.name ?? 'missing'}
      </span>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (online: boolean) =>
    act(async () =>
      root.render(
        <FateClient client={client}>
          <Suspense fallback="loading">
            <Screen online={online} />
          </Suspense>
        </FateClient>,
      ),
    );
  await render(false);
  await act(async () => setCount?.(7));
  await render(true);
  await render(false);
  expect(container.textContent).toBe('7:missing');
  expect(fetchById).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve([{ id: '1', name: 'Sam' }]));
  expect(container.textContent).toBe('7:Sam');
  await render(true);
  expect(container.textContent).toBe('7:Sam');
  await act(async () => root.unmount());
});

test('a Suspense query with child arguments satisfies a cache-only summary of the same root', async () => {
  const roots = { user: clientRoot<User, 'User'>('User') };
  const fetchQuery = vi.fn(async () => ({ id: '1', name: 'Sam' }));
  const client = createClient({
    roots,
    transport: { fetchById: async () => [], fetchQuery },
    types: [{ type: 'User' }],
  });
  const summary = { user: { args: { username: 'Sam' }, view: view<User>()({ id: true }) } };
  const detail = {
    user: {
      args: { username: 'Sam' },
      view: view<User>()({ id: true, name: { args: { locale: 'en' } } }),
    },
  };
  function Screen() {
    const cached = useRequest<typeof summary, typeof roots>(summary, { mode: 'cache-only' });
    const loaded = useRequest<typeof detail, typeof roots>(detail, { mode: 'network-only' });
    return (
      <span>
        {cached?.user ? 'cached' : 'missing'}:{loaded.user.id}
      </span>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <FateClient client={client}>
        <Suspense fallback="loading">
          <Screen />
        </Suspense>
      </FateClient>,
    ),
  );
  expect(container.textContent).toBe('cached:1');
  expect(fetchQuery).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('renders a viewer after its empty connection implicitly fetches a slug locator', async () => {
  type Map = { __typename: 'Map'; id: string; slug: string };
  type Viewer = { __typename: 'User'; id: string; maps: Array<Map>; username: string };
  const ViewerView = view<Viewer>()({
    maps: { args: { first: 1 }, items: { node: { id: true } } },
  });
  const fetchQuery = vi.fn(async () => ({
    __typename: 'User',
    id: '1',
    maps: { items: [], pagination: { hasNext: false, hasPrevious: false } },
    username: 'Sam',
  }));
  const client = createClient({
    roots: { viewer: clientRoot<Viewer, 'User'>('User') },
    transport: { fetchById: vi.fn(async () => []), fetchQuery },
    types: [
      { fields: { maps: { listOf: 'Map' } }, type: 'User' },
      { refetch: { args: { slug: { field: 'slug' } }, root: 'map' }, type: 'Map' },
    ],
  });
  function Viewer() {
    const { viewer } = useRequest({ viewer: { view: ViewerView } }, { mode: 'network-only' });
    const data = useView(ViewerView, viewer);
    return <span>{data?.maps.items.length}</span>;
  }
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Suspense fallback="Loading">
            <Viewer />
          </Suspense>
        </FateClient>,
      ),
    );
    expect(element.textContent).toBe('0');
    expect(fetchQuery).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

test('a cache-first request mounted during an in-flight network-only request of the same request shares it', async () => {
  const PostView = view<Post>()({ content: true, id: true });
  const response = Promise.withResolvers<void>();
  const fetchList = vi.fn(async () => {
    await response.promise;
    return {
      items: [
        { cursor: 'post-1', node: { __typename: 'Post', content: 'Prefetched', id: 'post-1' } },
      ],
      pagination: { hasNext: false, hasPrevious: false },
    };
  });
  const roots = { posts: clientRoot<{ items: Array<{ node: Post }> }, 'Post'>('Post') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById: vi.fn(), fetchList },
    types: [{ fields: { content: 'scalar' }, type: 'Post' }],
  });
  const request = { posts: { args: { first: 1 }, list: PostView } };
  const Row = ({ post }: { post: ViewRef<'Post'> }) => (
    <span>{useView(PostView, post).content}</span>
  );
  const Component = () => {
    const { posts } = useRequest(request);
    return posts.map((post) => <Row key={post.id} post={post} />);
  };
  const container = document.createElement('div');
  const root = createRoot(container);

  try {
    const prefetch = client.request(request, { mode: 'network-only' });
    await act(async () => {
      await flushAsync();
    });
    expect(fetchList).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(
        <FateClient client={client}>
          <Suspense fallback={<span>Loading</span>}>
            <Component />
          </Suspense>
        </FateClient>,
      );
      await flushAsync();
    });
    expect(container.textContent).toBe('Loading');

    await act(async () => {
      response.resolve();
      await prefetch;
      await flushAsync();
    });
    expect(container.textContent).toBe('Prefetched');
    expect(fetchList).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

test.each([
  ['cache-only', false],
  ['cache-only', true],
  ['network-only', false],
  ['network-only', true],
] as const)('mounted retention for %s readers (switch to default: %s)', async (mode, change) => {
  const fetchById = vi.fn().mockResolvedValue([{ content: 'Apple', id: '1' }]);
  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });
  const request = { post: { id: '1', view: view<Post>()({ content: true }) } };
  client.write('Post', { content: 'Apple', id: '1' }, new Set(['content']));
  function Row({ buffered }: { buffered: boolean }) {
    const data = useRequest(request, { mode, retention: buffered ? undefined : 'mounted' });
    return data?.post.id;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (buffered: boolean) =>
    act(async () =>
      root.render(
        <FateClient client={client}>
          <Row buffered={buffered} />
        </FateClient>,
      ),
    );
  await render(false);
  if (change) {
    await render(true);
  }
  client.gc();
  expect(container.textContent).toBe('1');
  expect(client.store.read('Post:1')).toBeDefined();
  await act(async () => root.unmount());
  client.gc();
  expect(client.store.read('Post:1') !== undefined).toBe(change);
  expect(fetchById).toHaveBeenCalledTimes(mode === 'cache-only' ? 0 : 1);
});
