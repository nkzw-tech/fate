/**
 * @vitest-environment happy-dom
 */
import { clientRoot, createClient, defer, type RequestOptions, view } from '@nkzw/fate';
import { act } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { useView } from 'react-fate';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import prefetchContext from '../prefetch-context.ts';
import {
  FatePage,
  type FatePageMode,
  VoidFateClient,
  type VoidFateSnapshot,
  usePageRequest,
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
const makeClient = (gcReleaseBufferSize?: number) =>
  createClient({
    gcReleaseBufferSize,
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

test('a late prefetch revalidates a hydrated page when only the query changes', async () => {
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
  await render();
  await act(() => context.fate.request(next.signal, request));
  expect(fetchById).toHaveBeenCalledOnce();
  expect(container.textContent).toBe('fresh');
});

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

test.fails('a prefetch loads deferred fields when the request asks for them', async () => {
  // Proposal: a `deferred: 'include'` request option, so a page that uses
  // `defer` can prefetch its deferred sections. Neither `RequestOptions` nor
  // the prefetch context's options have the key yet. The cast passes it at
  // runtime, where the context forwards it to `client.request`, which ignores
  // it today.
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
  } as RequestOptions);
  fetchDeferred.mockClear();
  const { data } = await client.readView(DeferredPost, client.ref('Post', '1', DeferredPost));
  const { data: ref } = await client.readDeferred(data.author);
  expect((await client.readView(AuthorView, ref)).data.name).toBe('Ada');
  // Fails today: the prefetch loaded only the eager fields, so the page
  // fetches the author again when its section renders.
  expect(fetchDeferred).not.toHaveBeenCalled();
});
