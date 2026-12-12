/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view, type ViewRef } from '@nkzw/fate';
import { RouterContext } from '@void/react';
import { act, type ReactNode, useEffect } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { useRequest, useView } from 'react-fate';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { ssrProxy, type VoidRouter } from 'void/pages-client';
import { setActiveVoidFateClient } from '../active-client.ts';
import { type FatePageRouter, getVoidFatePageMode, type VoidFateSnapshot } from '../page.ts';
import voidFatePrefetchContext, { VOID_FATE_PREFETCH_RETAIN_MS } from '../prefetch-context.ts';
import { FatePage, type FatePageMode, VoidFateClient } from '../react.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const roots = {
  post: clientRoot('Post'),
  posts: clientRoot<{ items: Array<{ node: Post }> }, 'Post'>('Post'),
};
const types = [{ fields: { title: 'scalar' }, type: 'Post' }] as const;
const posts = new Map<string, Post>([
  ['1', { __typename: 'Post', id: '1', title: 'First' }],
  ['2', { __typename: 'Post', id: '2', title: 'Second' }],
]);

const fetchById = vi.fn(async (_type: string, ids: ReadonlyArray<string | number>) =>
  ids.flatMap((id) => posts.get(String(id)) ?? []),
);

const fetchList = vi.fn(async () => ({
  items: [...posts.values()].map((node) => ({ cursor: node.id, node })),
  pagination: { hasNext: false, hasPrevious: false },
}));

const makeClient = () =>
  createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById, fetchList },
    types,
  });
type Client = ReturnType<typeof makeClient>;

const clients = vi.hoisted(() => [] as Array<unknown>);

vi.mock('react-fate/client', () => ({
  createFateClient: () => {
    const client = makeClient();
    clients.push(client);
    return client;
  },
}));

const lastClient = () => clients.at(-1) as Client;

// The page and its `prefetch` share one request, so they share a key.
const postRequest = (id: string) => ({ post: { id, view: PostView } }) as const;

// Stands in for Void's client router (voidzero-dev/void#1169). Void keys page
// prefetches by destination, so a hash or an absolute URL doesn't matter.
const prefetched = new Set<string>();
const isPrefetched = vi.fn((href: string) => {
  const url = new URL(href, 'http://localhost');
  return prefetched.has(url.pathname + url.search);
});
const routerAt = (path: string): VoidRouter & FatePageRouter =>
  Object.create(ssrProxy, {
    isPrefetched: { value: isPrefetched },
    url: { value: new URL(path, 'http://localhost') },
  });

const modes: Array<FatePageMode> = [];

function PostTitle({ id, mode }: { id: string; mode: FatePageMode }) {
  const { post } = useRequest(postRequest(id), { mode });
  return <h1>{useView(PostView, post).title}</h1>;
}

const pageProps = {
  missing: 'Missing',
  preview: 'Preview',
  unavailable: 'Unavailable',
} as const;

const navigatedPost = (id: string) => (
  <FatePage {...pageProps} record={id} status="navigated">
    {(mode) => {
      modes.push(mode);
      return <PostTitle id={id} mode={mode} />;
    }}
  </FatePage>
);

const roots_: Array<ReturnType<typeof createRoot>> = [];

const app = (path: string, page: ReactNode) => (
  <VoidFateClient>
    <RouterContext.Provider value={routerAt(path)}>{page}</RouterContext.Provider>
  </VoidFateClient>
);

const mount = async (path: string, page: ReactNode) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  roots_.push(root);
  const render = (nextPath: string, next: ReactNode) =>
    act(async () => {
      root.render(app(nextPath, next));
    });
  await render(path, page);
  return { container, render };
};

// Renders `page` on the server, then hydrates it in the browser like a full page load.
const mountFullLoad = async (path: string, page: ReactNode) => {
  const container = document.createElement('div');
  container.innerHTML = renderToString(app(path, page));
  let root: Root | undefined;
  await act(async () => {
    root = hydrateRoot(container, app(path, page));
  });
  roots_.push(root!);
  const render = (nextPath: string, next: ReactNode) =>
    act(async () => {
      root!.render(app(nextPath, next));
    });
  return { container, render };
};

const dehydratePost = async (id: string) => {
  const server = makeClient();
  await server.request(postRequest(id));
  // `prefetch` gives each snapshot an id.
  const snapshot: VoidFateSnapshot = { ...server.dehydrate(), id: crypto.randomUUID() };
  fetchById.mockClear();
  return snapshot;
};

afterEach(() => {
  for (const root of roots_.splice(0)) {
    act(() => root.unmount());
  }
  clients.length = 0;
  modes.length = 0;
  prefetched.clear();
  fetchById.mockClear();
  fetchList.mockClear();
  isPrefetched.mockClear();
  lifecycle.length = 0;
  posts.set('1', { __typename: 'Post', id: '1', title: 'First' });
});

test('getVoidFatePageMode reads a full page load or a page prefetch cache-first', () => {
  prefetched.add('/post/1');
  const router = routerAt('/post/1');
  expect(getVoidFatePageMode('found', true, router)).toBe('cache-first');
  // A snapshot that arrives with a client navigation isn't used.
  expect(getVoidFatePageMode('found', false, router)).toBe('stale-while-revalidate');
  // No page `prefetch` can run before a full page load.
  expect(getVoidFatePageMode('navigated', true, router)).toBe('stale-while-revalidate');
  expect(isPrefetched).not.toHaveBeenCalled();

  expect(getVoidFatePageMode('navigated', false, router)).toBe('cache-first');
  expect(getVoidFatePageMode('navigated', false, routerAt('/post/2'))).toBe(
    'stale-while-revalidate',
  );
  expect(getVoidFatePageMode('missing', true, router)).toBe('stale-while-revalidate');
});

test('getVoidFatePageMode passes the page URL to router.isPrefetched as is', () => {
  prefetched.add('/post/1?tab=comments');
  expect(getVoidFatePageMode('navigated', false, routerAt('/post/1?tab=comments#reply'))).toBe(
    'cache-first',
  );
  expect(isPrefetched).toHaveBeenLastCalledWith('http://localhost/post/1?tab=comments#reply');
});

test('context.fate.request fetches from the network through the mounted client', async () => {
  await mount('/', null);
  const client = lastClient();
  await client.request(postRequest('1'));
  posts.set('1', { __typename: 'Post', id: '1', title: 'Edited' });
  fetchById.mockClear();
  const request = vi.spyOn(client, 'request');

  const { fate } = voidFatePrefetchContext();
  const persist = { maxAge: 60_000 };
  await act(() => fate.request(postRequest('1'), { persist }));

  expect(request).toHaveBeenCalledWith(postRequest('1'), { mode: 'network-only', persist });
  expect(fetchById).toHaveBeenCalledOnce();
  const { post } = await client.request(postRequest('1'));
  expect((await client.readView(PostView, post)).data.title).toBe('Edited');
});

test('context.fate.request rejects when the request fails or no client is mounted', async () => {
  const { fate } = voidFatePrefetchContext();
  await expect(fate.request(postRequest('1'))).rejects.toThrow('<VoidFateClient>');

  await mount('/', null);
  const error = new Error('Offline');
  fetchById.mockRejectedValueOnce(error);
  // A rejection reaches Void, which calls `prefetch` again on the next intent.
  await expect(fate.request(postRequest('1'))).rejects.toBe(error);

  for (const root of roots_.splice(0)) {
    act(() => root.unmount());
  }
  await expect(fate.request(postRequest('1'))).rejects.toThrow('<VoidFateClient>');
});

test('context.fate.request keeps prefetched data through garbage collection until the page reads it', async () => {
  const { container, render } = await mount('/', null);
  const { fate } = voidFatePrefetchContext();
  await act(() => fate.request(postRequest('1')));
  fetchById.mockClear();

  // Leaving the current page releases its requests, which collects garbage.
  lastClient().gc();
  prefetched.add('/post/1');
  await render('/post/1', navigatedPost('1'));

  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
  expect(fetchById).not.toHaveBeenCalled();
});

test('context.fate.request lets go of prefetched data after a while or when it fails', async () => {
  await mount('/', null);
  const client = lastClient();
  const retain = client.retain.bind(client);
  const disposals: Array<ReturnType<typeof vi.fn>> = [];
  vi.spyOn(client, 'retain').mockImplementation((request) => {
    const dispose = vi.fn(retain(request).dispose);
    disposals.push(dispose);
    return { dispose };
  });
  const { fate } = voidFatePrefetchContext();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await fate.request(postRequest('1'));
    // A later prefetch of the same request replaces the earlier hold.
    await fate.request(postRequest('1'));
    expect(disposals.map((dispose) => dispose.mock.calls.length)).toEqual([1, 0]);

    vi.advanceTimersByTime(VOID_FATE_PREFETCH_RETAIN_MS - 1);
    expect(disposals[1]).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(disposals[1]).toHaveBeenCalledOnce();

    fetchById.mockRejectedValueOnce(new Error('Offline'));
    await expect(fate.request(postRequest('2'))).rejects.toThrow('Offline');
    expect(disposals[2]).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

const mountClient = async (userId: string) => {
  const root = createRoot(document.createElement('div'));
  roots_.push(root);
  const render = (nextUserId: string) =>
    act(async () => {
      root.render(<VoidFateClient userId={nextUserId}>{null}</VoidFateClient>);
    });
  await render(userId);
  return { render, root };
};

test('repeated prefetches of a request keep other released requests cached', async () => {
  const client = createClient<[typeof roots, Record<never, never>]>({
    gcReleaseBufferSize: 1,
    roots,
    transport: { fetchById, fetchList },
    types,
  });
  const deactivate = setActiveVoidFateClient(client);
  try {
    // A page the visitor left: released, but kept in fate's release buffer.
    await client.request(postRequest('2'));
    client.retain(postRequest('2')).dispose();

    const { fate } = voidFatePrefetchContext();
    await fate.request(postRequest('1'));
    await fate.request(postRequest('1'));
    client.gc();
    fetchById.mockClear();

    await client.request(postRequest('2'));
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    deactivate();
  }
});

test('context.fate.request uses the newest mounted VoidFateClient', async () => {
  const { fate } = voidFatePrefetchContext();
  const requestedBy = async () => {
    const spies = (clients as Array<Client>).map((client) => vi.spyOn(client, 'request'));
    await act(() => fate.request(postRequest('1')));
    const index = spies.findIndex((spy) => spy.mock.calls.length > 0);
    for (const spy of spies) {
      spy.mockRestore();
    }
    return index;
  };

  const older = await mountClient('a');
  const newer = await mountClient('b');
  expect(await requestedBy()).toBe(1);

  // Signing in as someone else creates a new client, which takes over.
  await older.render('c');
  expect(clients).toHaveLength(3);
  expect(await requestedBy()).toBe(2);

  act(() => older.root.unmount());
  expect(await requestedBy()).toBe(1);
  act(() => newer.root.unmount());
  await expect(fate.request(postRequest('1'))).rejects.toThrow('<VoidFateClient>');
});

const foundPost = (snapshot: VoidFateSnapshot) => (
  <FatePage {...pageProps} record="1" snapshot={snapshot} status="found">
    {(mode) => {
      modes.push(mode);
      return <PostTitle id="1" mode={mode} />;
    }}
  </FatePage>
);

test('FatePage reads a full page load from the snapshot without asking the router', async () => {
  prefetched.add('/post/1');
  const { container } = await mountFullLoad('/post/1', foundPost(await dehydratePost('1')));

  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
  expect(isPrefetched).not.toHaveBeenCalled();
  expect(fetchById).not.toHaveBeenCalled();
});

test('FatePage refreshes a found client navigation without using its snapshot', async () => {
  posts.set('1', { __typename: 'Post', id: '1', title: 'Old' });
  const snapshot = await dehydratePost('1');
  posts.set('1', { __typename: 'Post', id: '1', title: 'First' });
  // Even after a page `prefetch`, the snapshot may be older than the client's data.
  prefetched.add('/post/1');

  const { container } = await mount('/post/1', foundPost(snapshot));

  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
  expect(isPrefetched).not.toHaveBeenCalled();
  expect(fetchById).toHaveBeenCalledOnce();
});

test('FatePage reads a prefetched navigation cache-first', async () => {
  prefetched.add('/post/1');
  const { container } = await mount('/post/1#comments', navigatedPost('1'));

  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
  expect(isPrefetched).toHaveBeenCalledWith('http://localhost/post/1#comments');
});

test('FatePage refreshes an unprefetched navigation in the background', async () => {
  await mount('/', null);
  await lastClient().request(postRequest('1'));
  posts.set('1', { __typename: 'Post', id: '1', title: 'Edited' });
  fetchById.mockClear();

  const { container } = await mount('/post/1', navigatedPost('1'));

  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
  expect(fetchById).toHaveBeenCalledOnce();
  expect(container.textContent).toBe('Edited');
});

test('FatePage keeps its mode across store updates and picks again for another record', async () => {
  prefetched.add('/post/1');
  const { container, render } = await mount('/post/1', navigatedPost('1'));
  expect(container.textContent).toBe('First');

  // The prefetch entry expires and the store changes while the page is shown.
  prefetched.clear();
  posts.set('1', { __typename: 'Post', id: '1', title: 'Edited' });
  await act(() => lastClient().request(postRequest('1'), { mode: 'network-only' }));
  await render('/post/1', navigatedPost('1'));
  await render('/post/1#comments', navigatedPost('1'));
  expect(container.textContent).toBe('Edited');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));

  modes.length = 0;
  await render('/post/2', navigatedPost('2'));
  expect(container.textContent).toBe('Second');
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
});

const lifecycle: Array<string> = [];
function Lifecycle({ children }: { children: ReactNode }) {
  useEffect(() => {
    lifecycle.push('mount');
    return () => {
      lifecycle.push('unmount');
    };
  }, []);
  return children;
}

const trackedPage = (mode: FatePageMode) => {
  modes.push(mode);
  return (
    <Lifecycle>
      <PostTitle id="1" mode={mode} />
    </Lifecycle>
  );
};

const trackedPost = (
  status: 'found' | 'navigated',
  snapshot: VoidFateSnapshot,
  record: string | null = '1',
) =>
  status === 'found' ? (
    <FatePage {...pageProps} record={record} snapshot={snapshot} status="found">
      {trackedPage}
    </FatePage>
  ) : (
    <FatePage {...pageProps} record="1" status="navigated">
      {trackedPage}
    </FatePage>
  );

test('FatePage keeps its tree and mode when a full page load turns into a navigation at the same URL', async () => {
  const snapshot = await dehydratePost('1');
  const { container, render } = await mountFullLoad('/post/1', trackedPost('found', snapshot));
  expect(container.textContent).toBe('First');

  // `router.refresh()` and actions rerun the loader, which `prefetchPage`
  // answers as a client navigation, and a raw `prefetch` answers with a new snapshot.
  await render('/post/1', trackedPost('navigated', snapshot));
  await render('/post/1', trackedPost('found', await dehydratePost('1')));

  expect(container.textContent).toBe('First');
  expect(lifecycle.splice(0)).toEqual(['mount']);
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
  expect(fetchById).not.toHaveBeenCalled();
  expect(isPrefetched).not.toHaveBeenCalled();
});

test('FatePage keeps its tree and mode when a navigation reloads as found at the same URL', async () => {
  await mount('/', null);
  await lastClient().request(postRequest('1'));
  posts.set('1', { __typename: 'Post', id: '1', title: 'Old' });
  const snapshot = await dehydratePost('1');
  posts.set('1', { __typename: 'Post', id: '1', title: 'First' });

  const { container, render } = await mount('/post/1', trackedPost('navigated', snapshot));
  expect(container.textContent).toBe('First');
  expect(fetchById).toHaveBeenCalledOnce();

  fetchById.mockClear();
  await render('/post/1', trackedPost('found', snapshot));

  // The page doesn't hydrate a snapshot that arrives with a client navigation.
  expect(container.textContent).toBe('First');
  expect(lifecycle.splice(0)).toEqual(['mount']);
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
  expect(fetchById).not.toHaveBeenCalled();
});

test('FatePage starts fresh for each new snapshot of a page without a record', async () => {
  const { container, render } = await mountFullLoad(
    '/post/1',
    trackedPost('found', await dehydratePost('1'), null),
  );
  expect(new Set(modes)).toEqual(new Set(['cache-first']));

  modes.length = 0;
  posts.set('1', { __typename: 'Post', id: '1', title: 'Edited' });
  await render('/post/1', trackedPost('found', await dehydratePost('1'), null));

  expect(container.textContent).toBe('Edited');
  expect(lifecycle.splice(0)).toEqual(['mount', 'unmount', 'mount']);
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
  expect(fetchById).toHaveBeenCalledOnce();
});

test('FatePage picks a mode when a missing record turns into a page at the same URL', async () => {
  const page = (status: 'missing' | 'navigated') => (
    <FatePage {...pageProps} record="1" status={status}>
      {(mode) => {
        modes.push(mode);
        return <PostTitle id="1" mode={mode} />;
      }}
    </FatePage>
  );
  const { container, render } = await mount('/post/1', page('missing'));
  expect(container.textContent).toBe('Missing');

  prefetched.add('/post/1');
  await render('/post/1', page('navigated'));
  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
});

test('FatePage picks again when the record changes at the same URL', async () => {
  prefetched.add('/post');
  const page = (id: string) => (
    <FatePage {...pageProps} record={id} status="navigated">
      {(mode) => {
        modes.push(mode);
        return <PostTitle id={id} mode={mode} />;
      }}
    </FatePage>
  );
  const { container, render } = await mount('/post', page('1'));
  expect(new Set(modes)).toEqual(new Set(['cache-first']));

  modes.length = 0;
  prefetched.clear();
  await render('/post', page('2'));
  expect(container.textContent).toBe('Second');
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
});

const trackedNavigation = (
  <FatePage {...pageProps} record="1" status="navigated">
    {trackedPage}
  </FatePage>
);

test('FatePage keeps its tree and picks again when a navigated page moves to another URL', async () => {
  const { container, render } = await mount('/post/1', trackedNavigation);
  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
  expect(fetchById).toHaveBeenCalledOnce();

  modes.length = 0;
  fetchById.mockClear();
  prefetched.add('/post/1?tab=comments');
  await render('/post/1?tab=comments', trackedNavigation);

  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
  expect(lifecycle).toEqual(['mount']);
  expect(fetchById).not.toHaveBeenCalled();
});

test("FatePage keeps a found page's mode when its URL changes", async () => {
  // For example, a prerendered page opened with a query string picks it up
  // after it hydrates.
  const snapshot = await dehydratePost('1');
  const { container, render } = await mountFullLoad('/post/1', trackedPost('found', snapshot));
  prefetched.add('/post/1?ref=feed');
  await render('/post/1?ref=feed', trackedPost('found', snapshot));
  // Turning into a navigation at the new URL keeps the mode too.
  await render('/post/1?ref=feed', trackedPost('navigated', snapshot));

  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
  expect(lifecycle).toEqual(['mount']);
  expect(isPrefetched).not.toHaveBeenCalled();
  expect(fetchById).not.toHaveBeenCalled();
});

test('FatePage renders a navigated page on the server without asking the router', () => {
  // Void's server router doesn't track page prefetches.
  prefetched.add('/post/1');
  expect(renderToString(app('/post/1', navigatedPost('1')))).toContain('Preview');
  expect(isPrefetched).not.toHaveBeenCalled();
});

// Depends on nkzw-tech/fate#49, which lets a `cache-first` read join an
// in-flight `network-only` read of the same request. Until it lands, the page
// sends a second request. Remove `.fails` once it merges.
test.fails('a prefetched navigation fetches its data once', async () => {
  const response = Promise.withResolvers<void>();
  fetchList.mockImplementationOnce(async () => {
    await response.promise;
    return {
      items: [...posts.values()].map((node) => ({ cursor: node.id, node })),
      pagination: { hasNext: false, hasPrevious: false },
    };
  });
  const postsRequest = { posts: { args: { first: 2 }, list: PostView } } as const;
  function Posts({ mode }: { mode: FatePageMode }) {
    const { posts } = useRequest(postsRequest, { mode });
    return posts.map((post) => <PostItem key={post.id} post={post} />);
  }
  function PostItem({ post }: { post: ViewRef<'Post'> }) {
    return <span>{useView(PostView, post).title}</span>;
  }
  const { container, render } = await mount('/', null);

  // Void calls the page's `prefetch` as the visit starts, then renders the page
  // while that request is still in flight.
  const { fate } = voidFatePrefetchContext();
  const prefetch = fate.request(postsRequest);
  await vi.waitFor(() => expect(fetchList).toHaveBeenCalledOnce());
  prefetched.add('/posts');
  await render(
    '/posts',
    <FatePage {...pageProps} record="posts" status="navigated">
      {(mode) => {
        modes.push(mode);
        return <Posts mode={mode} />;
      }}
    </FatePage>,
  );
  expect(container.textContent).toBe('Preview');
  await act(async () => {
    response.resolve();
    await prefetch;
  });

  expect(container.textContent).toBe('FirstSecond');
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
  expect(fetchList).toHaveBeenCalledOnce();
});
