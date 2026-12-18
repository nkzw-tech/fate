/**
 * @vitest-environment happy-dom
 */
import { clientRoot, createClient, defer, toEntityId, view } from '@nkzw/fate';
import { Activity, act, StrictMode, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { useView } from 'react-fate';
import { afterEach, expect, onTestFinished, test, vi } from 'vite-plus/test';
import prefetchContext from '../prefetch-context.ts';
import {
  FatePage,
  type FatePageMode,
  VoidFateClient,
  type VoidFateSnapshot,
  usePageRequest,
  usePageRequestObserver,
} from '../react.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({
  prefetchScope: {},
  prefetchSignal: undefined as AbortSignal | undefined,
  url: new URL('https://example.com/post/1'),
}));
vi.mock('@void/react', () => ({ useRouter: () => router }));
vi.mock('react-fate/client', () => ({ createFateClient: () => client }));

type Post = { __typename: 'Post'; body: string; id: string; title: string };
const Detail = view<Post>()({ body: true, title: true });
const Summary = view<Post>()({ title: true });
const request = { post: { id: '1', view: Detail } };
const post = { body: 'fresh', id: '1', title: 'New' };
const fetchById = vi.fn(async (): Promise<Array<Partial<Post>>> => [post]);
const makeClient = (gcReleaseBufferSize?: number, requestMode?: FatePageMode | 'network-only') =>
  createClient({
    gcReleaseBufferSize,
    requestMode,
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });
let client: ReturnType<typeof makeClient>;
const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;
const context = prefetchContext(router);

function PostBody({ id = '1', mode }: { id?: string; mode: FatePageMode }) {
  const { post } = usePageRequest({ post: { id, view: Detail } }, { mode });
  return <p>{useView(Detail, post).body}</p>;
}

const page = (snapshot?: VoidFateSnapshot, id = '1') => (
  <FatePage
    missing={null}
    preview="loading"
    record="1"
    unavailable={null}
    {...(snapshot ? { snapshot, status: 'found' as const } : { status: 'navigated' as const })}
  >
    {(mode) => <PostBody id={id} mode={mode} />}
  </FatePage>
);

const render = (show = true, userId = 'a', snapshot?: VoidFateSnapshot) =>
  act(async () => {
    root.render(<VoidFateClient userId={userId}>{show && page(snapshot)}</VoidFateClient>);
  });
async function setup(instance = makeClient(0)) {
  client = instance;
  root = createRoot(container);
  const controller = new AbortController();
  router.prefetchSignal = controller.signal;
  await render(false);
  return controller;
}
afterEach(() => {
  act(() => root.unmount());
});

function NestedSection() {
  const { post } = usePageRequest(request);
  return <p>{useView(Detail, post).body}</p>;
}

test.each([
  ['inherited', false],
  ['inherited', true],
  ['explicit', false],
  ['explicit', true],
  ['client', false],
  ['outside', false],
  ['outside', true],
] as const)('reads with the %s page mode (prefetch = %s)', async (mode, prefetch) => {
  const requestMode =
    mode === 'client' || mode === 'explicit' ? 'stale-while-revalidate' : undefined;
  await setup(makeClient(0, requestMode));
  if (!prefetch) {
    router.prefetchSignal = undefined;
  }
  client.write('Post', { ...post, body: 'stale' }, new Set(['title', 'body']));
  await act(async () => {
    root.render(
      <VoidFateClient userId="a">
        {mode === 'outside' || mode === 'client' ? (
          <NestedSection />
        ) : (
          <FatePage
            missing={null}
            preview="loading"
            record="1"
            status="navigated"
            unavailable={null}
          >
            <section>
              {mode === 'inherited' ? <NestedSection /> : <PostBody mode="cache-first" />}
            </section>
          </FatePage>
        )}
      </VoidFateClient>,
    );
  });
  const refresh = mode === 'inherited' || mode === 'client';
  expect(fetchById).toHaveBeenCalledTimes(refresh ? 1 : 0);
  expect(container.textContent).toBe(refresh ? 'fresh' : 'stale');
});

test.each(['prefetch', 'page'])(
  'shares a cache-first miss when the %s starts first',
  async (first) => {
    const { signal } = await setup();
    const response = Promise.withResolvers<Array<typeof post>>();
    fetchById.mockReturnValueOnce(response.promise);
    const prefetch = () => context.fate.request(signal, request);
    const pending = first === 'prefetch' ? prefetch() : undefined;
    await act(async () => {
      root.render(
        <VoidFateClient userId="a">
          <PostBody mode="cache-first" />
        </VoidFateClient>,
      );
    });
    const done = pending ?? prefetch();
    await act(async () => {
      response.resolve([post]);
      await done;
    });
    expect(container.textContent).toBe('fresh');
    expect(fetchById).toHaveBeenCalledOnce();
  },
);

test('a visit shares a pending prefetch and takes ownership of its data', async () => {
  const controller = await setup();
  const response = Promise.withResolvers<Array<typeof post>>();
  fetchById.mockReturnValueOnce(response.promise);
  const pending = context.fate.request(controller.signal, request);
  await render();
  expect(container.textContent).toBe('loading');
  await act(async () => {
    response.resolve([post]);
    await pending;
  });
  controller.abort();
  client.gc();
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledOnce();
});

test('duplicate prefetches wait for the same data and reuse it after completion', async () => {
  const { signal } = await setup();
  const response = Promise.withResolvers<Array<typeof post>>();
  fetchById.mockReturnValueOnce(response.promise);
  const first = context.fate.request(signal, request);
  const second = context.fate
    .request(signal, { ...request })
    .then(() => client.store.read('Post:1'));
  await Promise.resolve();
  response.resolve([post]);
  await first;
  expect(await second).toMatchObject({ body: 'fresh' });
  await context.fate.request(signal, request);
  expect(fetchById).toHaveBeenCalledOnce();
});

test('duplicate prefetches share a rejection and the next call retries', async () => {
  const { signal } = await setup();
  const response = Promise.withResolvers<Array<typeof post>>();
  fetchById.mockReturnValueOnce(response.promise);
  const first = context.fate.request(signal, request);
  const second = context.fate.request(signal, request);
  const error = new Error('offline');
  response.reject(error);
  expect(await Promise.allSettled([first, second])).toEqual([
    { reason: error, status: 'rejected' },
    { reason: error, status: 'rejected' },
  ]);
  await context.fate.request(signal, request);
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a narrower prefetch cannot suppress a full refresh', async () => {
  const { signal } = await setup();
  client.write('Post', { ...post, body: 'stale' }, new Set(['title', 'body']));
  fetchById.mockResolvedValueOnce([{ id: '1', title: 'New' }]);
  await context.fate.request(signal, { post: { id: '1', view: Summary } });
  await render();
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe('fresh');
});

test('a cold prefetch context arriving after the page does not repeat its request', async () => {
  const { signal } = await setup();
  await render();
  await context.fate.request(signal, request);
  expect(fetchById).toHaveBeenCalledOnce();
});

test('successive one-shot visits each refresh while the prefetch context loads', async () => {
  const first = await setup();
  fetchById.mockResolvedValueOnce([{ ...post, body: 'first' }]);
  await render();
  expect(container.textContent).toBe('first');
  first.abort();
  const { signal } = new AbortController();
  router.prefetchSignal = signal;
  await render();
  await act(() => context.fate.request(signal, request));
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe('fresh');
});

test('a late prefetch waits for a pending page read', async () => {
  const { signal } = await setup();
  const response = Promise.withResolvers<Array<typeof post>>();
  fetchById.mockReturnValueOnce(response.promise);
  await render();
  expect(container.textContent).toBe('loading');
  const result = context.fate.request(signal, request).then(() => client.store.read('Post:1'));
  await Promise.resolve();
  await act(async () => {
    response.resolve([post]);
    expect(await result).toMatchObject({ body: 'fresh' });
  });
  expect(fetchById).toHaveBeenCalledOnce();
});

test('a cold page failure does not start a second request on render retry', async () => {
  await setup();
  fetchById.mockRejectedValueOnce(new Error('offline'));
  await expect(Promise.resolve(render())).rejects.toThrow('offline');
  expect(fetchById).toHaveBeenCalledOnce();
});

test('an immediate refresh failure leaves stale data for the first render', async () => {
  const { signal } = await setup();
  client.write('Post', { ...post, body: 'stale' }, new Set(['title', 'body']));
  fetchById.mockRejectedValueOnce(new Error('offline'));
  await render();
  expect(container.textContent).toBe('stale');
  expect(fetchById).toHaveBeenCalledOnce();
  await act(() => context.fate.request(signal, request));
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a late context observes a failed background refresh and the next visit retries', async () => {
  const { signal } = await setup();
  client.write('Post', { ...post, body: 'stale' }, new Set(['title', 'body']));
  const response = Promise.withResolvers<Array<typeof post>>();
  fetchById.mockReturnValueOnce(response.promise);
  await render();
  expect(container.textContent).toBe('stale');
  const refresh = context.fate.request(signal, request);
  await act(async () => {
    response.reject(new Error('offline'));
    await expect(refresh).rejects.toThrow('offline');
  });
  await render(false);
  await render();
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a page-first read survives unmount and GC until the prefetch expires', async () => {
  const controller = await setup();
  await render();
  await context.fate.request(controller.signal, request);
  await render(false);
  client.gc();
  expect(client.store.read('Post:1')).toBeDefined();
  await render();
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledOnce();
  await render(false);
  controller.abort();
  client.gc();
  expect(client.store.read('Post:1')).toBeUndefined();
});

test('retains completed data until Void releases the prefetch', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  client.gc();
  expect(client.store.read('Post:1')).toBeDefined();
  controller.abort();
  client.gc();
  expect(client.store.read('Post:1')).toBeUndefined();
});

test('the tab context follows a client change and releases the previous hold', async () => {
  const { signal } = await setup();
  await context.fate.request(signal, request);
  const previous = client;
  client = makeClient(0);
  await render(false, 'b');
  previous.gc();
  expect(previous.store.read('Post:1')).toBeUndefined();
  await context.fate.request(new AbortController().signal, request);
  expect(client.store.read('Post:1')).toBeDefined();
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a failed prefetch leaves the page free to fetch again', async () => {
  const { signal } = await setup();
  fetchById.mockRejectedValueOnce(new Error('offline'));
  await expect(context.fate.request(signal, request)).rejects.toThrow('offline');
  await render();
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe('fresh');
});

test('a different persistence lifetime still revalidates the page', async () => {
  const { signal } = await setup();
  await context.fate.request(signal, request, { persist: { maxAge: 1000 } });
  await render();
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a completed prefetch serves the visit and a refresh updates it once', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  client.gc();
  await render();
  expect(fetchById).toHaveBeenCalledOnce();
  controller.abort();
  router.prefetchSignal = new AbortController().signal;
  fetchById.mockResolvedValueOnce([{ ...post, body: 'updated' }]);
  await act(() => context.fate.request(router.prefetchSignal!, request));
  await render();
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe('updated');
});

test('a same-page action clears the prefetch without restarting the mounted read', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  await render();
  controller.abort();
  router.prefetchSignal = undefined;
  const snapshot = { ...client.dehydrate(), id: crypto.randomUUID() };
  await render(true, 'a', snapshot);
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledOnce();

  router.prefetchSignal = new AbortController().signal;
  fetchById.mockResolvedValueOnce([{ ...post, body: 'updated' }]);
  await render();
  expect(container.textContent).toBe('updated');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

const selectPost = (id: string) =>
  act(async () => {
    root.render(<VoidFateClient userId="a">{page(undefined, id)}</VoidFateClient>);
  });

test('after an action, changing requests cannot reuse the expired prefetch', async () => {
  const controller = await setup(makeClient());
  fetchById.mockResolvedValueOnce([{ ...post, body: 'original' }]);
  await context.fate.request(controller.signal, request);
  await selectPost('1');
  controller.abort();
  router.prefetchSignal = undefined;
  await selectPost('1');
  expect(fetchById).toHaveBeenCalledOnce();
  fetchById.mockResolvedValueOnce([{ ...post, body: 'second', id: '2' }]);
  await selectPost('2');
  expect(container.textContent).toBe('second');
  expect(client.store.read('Post:1')).toBeDefined();
  await selectPost('1');
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledTimes(3);
});

test('changing the query without a matching prefetch still refreshes the page', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  await render();
  controller.abort();
  router.prefetchSignal = undefined;
  router.url = new URL('https://example.com/post/1?view=other');
  await render();
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test.each(['late', 'partial'])(
  'a %s prefetch revalidates a hydrated page when only the query changes',
  async (kind) => {
    router.prefetchSignal = undefined;
    router.url = new URL('https://example.com/post/1');
    client = makeClient(0);
    fetchById.mockResolvedValueOnce([{ ...post, body: 'SSR' }]);
    await client.request(request);
    const snapshot = { ...client.dehydrate(), id: crypto.randomUUID() };
    const tree = <VoidFateClient userId="a">{page(snapshot)}</VoidFateClient>;
    container.innerHTML = renderToString(tree);
    client = makeClient(0);
    fetchById.mockClear();
    await act(async () => {
      root = hydrateRoot(container, tree);
    });
    expect(container.textContent).toBe('SSR');
    expect(fetchById).not.toHaveBeenCalled();
    const next = new AbortController();
    router.prefetchSignal = next.signal;
    router.url = new URL('https://example.com/post/1?view=full');
    if (kind === 'partial') {
      fetchById.mockResolvedValueOnce([{ id: '1', title: 'New' }]);
      await act(() => context.fate.request(next.signal, { post: { id: '1', view: Summary } }));
      await render();
      expect(fetchById).toHaveBeenCalledTimes(2);
    } else {
      await render();
      await act(() => context.fate.request(next.signal, request));
      expect(fetchById).toHaveBeenCalledOnce();
    }
    expect(container.textContent).toBe('fresh');
  },
);

test.each([true, false])(
  'computes one request key per render with prefetch = %s',
  async (prefetched) => {
    await setup();
    if (!prefetched) {
      router.prefetchSignal = undefined;
    }
    await render();
    const spy = vi.spyOn(client, 'getRequestKey');
    await render();
    expect(spy).toHaveBeenCalledOnce();
  },
);

test('a refresh with a partial prefetch still revalidates the full request', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  await render();
  controller.abort();
  const { signal } = new AbortController();
  router.prefetchSignal = signal;
  fetchById
    .mockResolvedValueOnce([{ id: '1', title: 'changed' }])
    .mockResolvedValueOnce([{ ...post, body: 'updated' }]);
  await act(() => context.fate.request(signal, { post: { id: '1', view: Summary } }));
  await render();
  expect(container.textContent).toBe('updated');
  expect(fetchById).toHaveBeenCalledTimes(3);
});

test('releasing a consumed prefetch does not refresh the mounted reader', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  await render();
  controller.abort();
  await render();
  expect(fetchById).toHaveBeenCalledOnce();
});

test('a prefetch loads deferred fields when the request asks for them', async () => {
  type Author = { __typename: 'User'; id: string; name: string };
  const AuthorView = view<Author>()({ id: true, name: true });
  const DeferredPost = view<Post & { author: Author }>()({
    author: defer(AuthorView),
    title: true,
  });
  const deferredRequest = { post: { id: '1', view: DeferredPost } };
  const author = { __typename: 'User', id: '7', name: 'Ada' } as const;
  // Returns the author only when a read selects it.
  const fetchDeferred = vi.fn(
    async (_type: string, _ids: Array<string | number>, select: Iterable<string>) => [
      { ...post, ...(new Set(select).has('author.name') && { author }) },
    ],
  );
  const { signal } = await setup(
    createClient({
      gcReleaseBufferSize: 0,
      roots: { post: clientRoot('Post') },
      transport: { fetchById: fetchDeferred },
      types: [{ fields: { author: { type: 'User' } }, type: 'Post' }, { type: 'User' }],
    }),
  );
  await context.fate.request(signal, deferredRequest, {
    deferred: 'include',
  });
  expect(fetchDeferred).toHaveBeenCalledOnce();
  client.gc();
  await context.fate.request(signal, deferredRequest);
  expect(fetchDeferred).toHaveBeenCalledOnce();
  fetchDeferred.mockClear();
  const { data } = await client.readView(DeferredPost, client.ref('Post', '1', DeferredPost));
  const { data: ref } = await client.readDeferred(data.author);
  expect((await client.readView(AuthorView, ref)).data.name).toBe('Ada');
  expect(fetchDeferred).not.toHaveBeenCalled();
});

test.each([
  ['cache-first', false],
  ['stale-while-revalidate', false],
  ['stale-while-revalidate', true],
] as const)(
  'a %s page can join a pending prefetch that includes deferred fields (invalidated: %s)',
  async (mode, invalidated) => {
    const Profile = view<Post>()({ body: defer(true), title: true });
    const query = { post: { view: Profile } };
    const response = Promise.withResolvers<typeof post>();
    const fetchQuery = vi.fn(() => response.promise);
    const { signal } = await setup(
      createClient({
        roots: { post: clientRoot('Post') },
        transport: { fetchById, fetchQuery },
        types: [{ type: 'Post' }],
      }),
    );
    if (invalidated) {
      fetchQuery.mockResolvedValueOnce({ ...post, title: 'Old' });
      await client.request(query);
      client.store.invalidateRecord(toEntityId('Post', '1'));
      fetchQuery.mockClear();
    }
    function Page() {
      const { post } = usePageRequest(query, { mode });
      return <p>{useView(Profile, post!).title}</p>;
    }
    const pending = context.fate.request(signal, query, { deferred: 'include' });
    await act(async () =>
      root.render(
        <VoidFateClient userId="a">
          <Page />
        </VoidFateClient>,
      ),
    );
    await act(async () => {
      response.resolve(post);
      await pending;
    });
    expect(container.textContent).toBe('New');
    expect(fetchQuery).toHaveBeenCalledOnce();
  },
);

test('a hover prefetch skips data the page fetched a moment ago', async () => {
  let now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  const mode = { staleAfter: 30_000 };
  await setup();
  await client.request(request, { mode: 'network-only' });
  expect(fetchById).toHaveBeenCalledOnce();

  // The user hovers a link back to the same page a second later. Void starts a
  // new prefetch visit with its own signal.
  now += 1000;
  await context.fate.request(new AbortController().signal, request, { mode });
  expect(fetchById).toHaveBeenCalledOnce();

  // Once the data is old, the next hover still refreshes it.
  now += 60 * 60 * 1000;
  await context.fate.request(new AbortController().signal, request, { mode });
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
});

test('timed prefetch waits for the refresh and lets a failed visit retry', async () => {
  const { signal } = await setup();
  await client.request(request);
  const refresh = Promise.withResolvers<Array<Post>>();
  fetchById.mockImplementationOnce(() => refresh.promise);
  const prefetch = () => context.fate.request(signal, request, { mode: { staleAfter: 0 } });
  const pending = prefetch();
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  refresh.reject(new Error('offline'));
  await expect(pending).rejects.toThrow('offline');
  await prefetch();
  expect(fetchById).toHaveBeenCalledTimes(3);
});

test('prefetch and render share the supplied client until it changes', async () => {
  client = makeClient();
  root = createRoot(container);
  const controller = new AbortController();
  router.prefetchSignal = controller.signal;
  const first = makeClient();
  const second = makeClient();
  const close = vi.spyOn(first, 'closeLiveSubscriptions');
  const show = (current: typeof client, visible: boolean) =>
    act(async () => {
      root.render(<VoidFateClient client={current}>{visible && page()}</VoidFateClient>);
    });
  await show(first, false);
  await context.fate.request(controller.signal, request);
  expect(first.store.read('Post:1')).toBeDefined();
  await show(first, true);
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledOnce();

  await show(second, false);
  expect(close).not.toHaveBeenCalled();
  await context.fate.request(controller.signal, request);
  expect(second.store.read('Post:1')).toBeDefined();
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(client.store.read('Post:1')).toBeUndefined();
});

test('an abandoned prefetch releases the transport before it completes', async () => {
  const controller = await setup();
  const run = vi.spyOn(client, 'request');
  const pending = context.fate.request(controller.signal, request);
  const signal = run.mock.calls[0]?.[1]?.signal;
  controller.abort();
  await pending.catch(() => {});
  expect(signal?.aborted).toBe(true);
});

test('a non-suspending page can show its editor immediately and share link intent', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  function Editor() {
    const { data } = usePageRequestObserver(request);
    return <textarea defaultValue={data?.post.id} />;
  }
  await act(async () => {
    root.render(
      <VoidFateClient userId="a">
        <Editor />
      </VoidFateClient>,
    );
  });
  expect(container.querySelector('textarea')?.value).toBe('1');
  expect(fetchById).toHaveBeenCalledOnce();
});

function ObservedPost() {
  const { data } = usePageRequestObserver(request);
  return <p>{useView(Detail, data?.post)?.body}</p>;
}

test('a network-only client checks access even after a completed prefetch', async () => {
  const controller = await setup(makeClient(0, 'network-only'));
  await context.fate.request(controller.signal, request);
  fetchById.mockResolvedValueOnce([{ ...post, body: 'checked' }]);
  await act(async () =>
    root.render(
      <VoidFateClient userId="a">
        <ObservedPost />
      </VoidFateClient>,
    ),
  );
  expect(container.textContent).toBe('checked');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

const renderEditor = (mode: 'hidden' | 'visible', editor = <ObservedPost />) =>
  root.render(
    <VoidFateClient userId="a">
      <Activity mode={mode}>{editor}</Activity>
    </VoidFateClient>,
  );
const showEditor = (mode: 'hidden' | 'visible') => act(async () => renderEditor(mode));

test('a pending editor becomes visible again after Activity hides it', async () => {
  await setup();
  fetchById.mockImplementationOnce(() => new Promise(() => {}));
  await showEditor('visible');
  await showEditor('hidden');
  await showEditor('visible');
  expect(container.textContent).toBe('fresh');
});

test('cancelling a queued refresh does not start a second fetch', async () => {
  await setup();
  let refresh!: () => Promise<void>;
  function Editor() {
    const { cancel, observer } = usePageRequestObserver(request);
    refresh = () => {
      const pending = observer.getSnapshot().refetch();
      cancel();
      return pending.then(() => {});
    };
    return null;
  }
  await act(async () =>
    root.render(
      <VoidFateClient userId="a">
        <Editor />
      </VoidFateClient>,
    ),
  );
  await expect(refresh()).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchById).toHaveBeenCalledOnce();
});

test('an expiring link does not cancel the mounted page refresh', async () => {
  const controller = await setup();
  await client.request(request);
  let finish!: () => void;
  fetchById.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([{ ...post, body: 'refreshed' }]);
      }),
  );
  const prefetch = context.fate.request(controller.signal, request).catch(() => {});
  await render();
  await act(async () => {
    controller.abort();
    finish();
    await prefetch;
  });
  expect(container.textContent).toBe('refreshed');
});

test('StrictMode does not interrupt the first visible observer', async () => {
  await setup();
  await act(async () => {
    root.render(
      <StrictMode>
        <VoidFateClient userId="a">
          <ObservedPost />
        </VoidFateClient>
      </StrictMode>,
    );
  });
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledOnce();
});

test('showing an Activity restores a released editor after garbage collection', async () => {
  await setup(makeClient(0));
  await showEditor('visible');
  expect(container.textContent).toBe('fresh');
  await showEditor('hidden');
  client.gc();
  expect(client.store.read('Post:1')).toBeUndefined();
  await showEditor('visible');
  expect(container.textContent).toBe('fresh');
});

test('rendering one request leaves a different pending hover cancellable', async () => {
  const controller = await setup();
  await context.fate.request(controller.signal, request);
  const run = vi.spyOn(client, 'request');
  let finish!: () => void;
  fetchById.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([{ ...post, id: '2' }]);
      }),
  );
  const pending = context.fate
    .request(controller.signal, { post: { id: '2', view: Detail } })
    .catch(() => {});
  await render();
  expect(container.textContent).toBe('fresh');
  controller.abort();
  finish();
  await pending;
  expect(run.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});

test('Activity can reopen while its first request is still aborting', async () => {
  await setup();
  fetchById.mockImplementationOnce(() => new Promise(() => {}));
  await showEditor('visible');
  await act(async () => {
    flushSync(() => renderEditor('hidden'));
    await Promise.resolve();
    flushSync(() => renderEditor('visible'));
  });
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('explicit cancellation supersedes an Activity restart', async () => {
  await setup();
  fetchById.mockImplementationOnce(() => new Promise(() => {}));
  let stop!: () => void;
  function Editor() {
    stop = usePageRequestObserver(request).cancel;
    return null;
  }
  await act(async () => renderEditor('visible', <Editor />));
  await act(async () => {
    flushSync(() => renderEditor('hidden', <Editor />));
    await Promise.resolve();
    flushSync(() => renderEditor('visible', <Editor />));
    stop();
  });
  expect(fetchById).toHaveBeenCalledOnce();
});

test('a cancelled hidden read does not prevent a later cold open', async () => {
  await setup(makeClient(0));
  let cancel!: () => void;
  function Editor() {
    const page = usePageRequestObserver(request);
    cancel = page.cancel;
    return <p>{useView(Detail, page.data?.post)?.body}</p>;
  }
  await act(async () => renderEditor('visible', <Editor />));
  expect(container.textContent).toBe('fresh');
  await act(async () => renderEditor('hidden', <Editor />));
  client.write('Post', { ...post, body: 'live' }, new Set(['title', 'body']));
  cancel();
  client.gc();
  expect(client.store.read('Post:1')).toBeUndefined();
  await act(async () => renderEditor('visible', <Editor />));
  expect(container.textContent).toBe('fresh');
});

test.each(['cancel', 'evict', 'synchronous', 'before hide'])(
  'a live update supersedes hidden editor refresh (%s)',
  async (action) => {
    await setup(makeClient(action === 'evict' ? 0 : 8));
    let page!: ReturnType<typeof usePageRequestObserver<typeof request>>;
    function Editor() {
      page = usePageRequestObserver(request);
      return <p>{useView(Detail, page.data?.post)?.body}</p>;
    }
    await act(async () => renderEditor('visible', <Editor />));
    fetchById.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => {
      void page.observer
        .getSnapshot()
        .refetch()
        .catch(() => {});
    });
    await act(async () => {
      if (action === 'before hide') {
        client.write('Post', { ...post, body: 'live' }, new Set(['title', 'body']));
        page.cancel();
        flushSync(() => renderEditor('hidden', <Editor />));
        return;
      }
      flushSync(() => renderEditor('hidden', <Editor />));
      if (action !== 'synchronous') {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      client.write('Post', { ...post, body: 'live' }, new Set(['title', 'body']));
      page.cancel();
    });
    if (action === 'evict') {
      client.gc();
    }
    await act(async () => renderEditor('visible', <Editor />));
    expect(container.textContent).toBe(action === 'evict' ? 'fresh' : 'live');
    expect(fetchById).toHaveBeenCalledTimes(action === 'evict' ? 3 : 2);
  },
);

test('a rapid reveal restores an evicted editor while its cancelled refresh settles', async () => {
  await setup(makeClient(0));
  let page!: ReturnType<typeof usePageRequestObserver<typeof request>>;
  function Editor() {
    page = usePageRequestObserver(request);
    return <p>{useView(Detail, page.data?.post)?.body}</p>;
  }
  await act(async () => renderEditor('visible', <Editor />));
  expect(container.textContent).toBe('fresh');
  fetchById.mockResolvedValueOnce([{ ...post, body: 'restored' }]);
  await act(async () => {
    const pending = page.observer.getSnapshot().refetch();
    flushSync(() => renderEditor('hidden', <Editor />));
    page.cancel();
    client.gc();
    expect(client.store.read('Post:1')).toBeUndefined();
    flushSync(() => renderEditor('visible', <Editor />));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
  expect(container.textContent).toBe('restored');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a hidden editor resumes an interrupted revalidation when it still has stale data', async () => {
  await setup(makeClient(8, 'stale-while-revalidate'));
  client.write('Post', { ...post, body: 'stale' }, new Set(['title', 'body']));
  fetchById.mockImplementationOnce(() => new Promise(() => {}));
  await showEditor('visible');
  expect(container.textContent).toBe('stale');
  await showEditor('hidden');
  await showEditor('visible');
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a second subscriber keeps a cold editor request alive while hidden', async () => {
  await setup();
  const pending = Promise.withResolvers<Array<Partial<Post>>>();
  fetchById.mockReturnValueOnce(pending.promise);
  let page!: ReturnType<typeof usePageRequestObserver<typeof request>>;
  function Editor() {
    page = usePageRequestObserver(request);
    return <p>{useView(Detail, page.data?.post)?.body}</p>;
  }
  await act(async () => renderEditor('visible', <Editor />));
  const unsubscribe = page.observer.subscribe(() => {});
  onTestFinished(unsubscribe);
  await act(async () => renderEditor('hidden', <Editor />));
  await act(async () => pending.resolve([post]));
  await act(async () => renderEditor('visible', <Editor />));
  expect(container.textContent).toBe('fresh');
  expect(fetchById).toHaveBeenCalledOnce();
});

test('explicit cancellation in a reveal layout effect suppresses an interrupted cold read', async () => {
  await setup();
  fetchById.mockImplementationOnce(() => new Promise(() => {}));
  let page!: ReturnType<typeof usePageRequestObserver<typeof request>>;
  function Editor({ stop }: { stop?: boolean }) {
    page = usePageRequestObserver(request);
    const { cancel } = page;
    useLayoutEffect(() => {
      if (stop) {
        cancel();
      }
    }, [cancel, stop]);
    return <p>{useView(Detail, page.data?.post)?.body}</p>;
  }
  await act(async () => renderEditor('visible', <Editor />));
  await act(async () => renderEditor('hidden', <Editor />));
  await act(async () => renderEditor('visible', <Editor stop />));
  expect(fetchById).toHaveBeenCalledOnce();
  await act(async () => {
    await page.observer.getSnapshot().refetch();
  });
  expect(container.textContent).toBe('fresh');
});

test.each(['invalidate', 'replace'] as const)(
  '%s follows a pending page prefetch with one new read',
  async (policy) => {
    const { signal } = await setup();
    const pane = client.observeRequest(request);
    const stop = pane.subscribe(() => {});
    await pane.getSnapshot().refetch();
    const slow = Promise.withResolvers<Array<typeof post>>();
    fetchById.mockReturnValueOnce(slow.promise);
    const pending = context.fate.request(signal, request, { mode: { staleAfter: 0 } });
    await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
    const wake = client.refetchObserved({ policy, request });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    slow.resolve([{ ...post, body: 'old' }]);
    await Promise.all([pending, wake]);
    expect(fetchById).toHaveBeenCalledTimes(3);
    expect(client.peekView(Detail, client.ref('Post', '1', Detail))?.data.body).toBe('fresh');
    stop();
  },
);

test('a page can hide cached results across a denied refresh and retry without rendering fetch transitions', async () => {
  await setup();
  let page!: ReturnType<typeof usePageRequestObserver<typeof request>>;
  let renders = 0;
  function Editor() {
    renders++;
    page = usePageRequestObserver(request);
    return <p>{page.error ? 'denied' : page.data?.post.id}</p>;
  }
  await act(async () => renderEditor('visible', <Editor />));
  expect(container.textContent).toBe('1');
  const before = renders;
  await act(async () => {
    await page.observer.getSnapshot().refetch();
  });
  expect(renders).toBe(before);
  fetchById.mockRejectedValueOnce(new Error('denied'));
  await act(async () => {
    await page.observer
      .getSnapshot()
      .refetch()
      .catch(() => {});
  });
  expect(container.textContent).toBe('denied');
  const response = Promise.withResolvers<Array<typeof post>>();
  fetchById.mockReturnValueOnce(response.promise);
  let retry!: Promise<unknown>;
  await act(async () => {
    retry = page.observer.getSnapshot().refetch();
  });
  expect(container.textContent).toBe('denied');
  await act(async () => {
    response.resolve([post]);
    await retry;
  });
  expect(container.textContent).toBe('1');
  expect(fetchById).toHaveBeenCalledTimes(4);
});
