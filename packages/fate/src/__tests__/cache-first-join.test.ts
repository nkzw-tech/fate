import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createPersistence } from '../persistence.ts';
import { toEntityId } from '../ref.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Post = { __typename: 'Post'; content: string; id: string; likes: number };
type ListResult = Awaited<ReturnType<NonNullable<Transport['fetchList']>>>;

const PostView = view<Post>()({ content: true, id: true });
const PostLikesView = view<Post>()({ id: true, likes: true });

// Let reads started in the same tick reach the transport (and any batching) first.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const page = (first: number, content = 'Apple'): ListResult => ({
  items: Array.from({ length: first }, (_, index) => ({
    cursor: `post-${index + 1}`,
    node: { __typename: 'Post', content, id: `post-${index + 1}`, likes: 1 },
  })),
  pagination: { hasNext: true, hasPrevious: false },
});

const setup = ({ persist = false } = {}) => {
  const pending: Array<{
    first: number;
    reject: (error: unknown) => void;
    resolve: (value: ListResult) => void;
  }> = [];
  const fetchList = vi.fn<NonNullable<Transport['fetchList']>>(
    (_procedure, _select, args) =>
      new Promise<ListResult>((resolve, reject) => {
        pending.push({ first: args?.first as number, reject, resolve });
      }),
  );
  const respond = (index: number, content?: string) =>
    pending[index]!.resolve(page(pending[index]!.first, content));
  const roots = { posts: clientRoot<{ items: Array<{ node: Post }> }, 'Post'>('Post') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: persist
      ? createPersistence({ key: 'cache-first-join', storage: memoryStorage() })
      : undefined,
    roots,
    transport: { fetchById: async () => [], fetchList },
    types: [{ type: 'Post' }],
  });
  const contents = (result: { posts: ReadonlyArray<{ id: string | number }> }) =>
    result.posts.map(({ id }) => client.store.read(toEntityId('Post', id))?.content);
  return { client, contents, fetchList, pending, respond };
};

const posts = (first = 2, list: typeof PostView | typeof PostLikesView = PostView) => ({
  posts: { args: { first }, list },
});

test.each(['network-only', 'stale-while-revalidate'] as const)(
  `'cache-first' joins an in-flight '%s' read of the same request`,
  async (mode) => {
    const { client, contents, fetchList, respond } = setup();

    const full = client.request(posts(), { mode });
    await flush();
    expect(fetchList).toHaveBeenCalledTimes(1);

    const cacheFirst = client.request(posts());
    const render = client.prepareRequestForRender(posts(), undefined).promise;
    await flush();
    expect(fetchList).toHaveBeenCalledTimes(1);

    respond(0);
    for (const result of await Promise.all([full, cacheFirst, render])) {
      expect(contents(result)).toEqual(['Apple', 'Apple']);
    }
    expect(fetchList).toHaveBeenCalledTimes(1);
  },
);

test(`'cache-first' fetches on its own when the shared read rejects`, async () => {
  const { client, contents, fetchList, pending, respond } = setup();

  const full = client.request(posts(), { mode: 'network-only' });
  await flush();
  const render = client.prepareRequestForRender(posts(), undefined).promise;
  await flush();
  expect(fetchList).toHaveBeenCalledTimes(1);

  pending[0]!.reject(new Error('Prefetch failed'));
  await expect(full).rejects.toThrow('Prefetch failed');

  await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2));
  respond(1);
  expect(contents(await render)).toEqual(['Apple', 'Apple']);

  // The render handle is not stuck on the shared read's rejection.
  expect(client.prepareRequestForRender(posts(), undefined).promise).toBe(render);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test(`'cache-first' fetches again after an earlier full read rejected`, async () => {
  const { client, contents, fetchList, pending, respond } = setup();

  const full = client.request(posts(), { mode: 'network-only' });
  await flush();
  pending[0]!.reject(new Error('Prefetch failed'));
  await expect(full).rejects.toThrow('Prefetch failed');

  const render = client.prepareRequestForRender(posts(), undefined).promise;
  await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2));
  respond(1);
  expect(contents(await render)).toEqual(['Apple', 'Apple']);
});

test(`'cache-first' does not join an in-flight read of a different selection`, async () => {
  const { client, fetchList, respond } = setup();

  const full = client.request(posts(2, PostLikesView), { mode: 'network-only' });
  await flush();
  const cacheFirst = client.request(posts());
  await flush();
  expect(fetchList).toHaveBeenCalledTimes(2);

  respond(0);
  respond(1);
  await Promise.all([full, cacheFirst]);
});

test(`'cache-first' does not join an in-flight read with different list args`, async () => {
  const { client, fetchList, pending, respond } = setup();

  const full = client.request(posts(2), { mode: 'network-only' });
  await flush();
  const cacheFirst = client.request(posts(3));
  await flush();
  expect(fetchList).toHaveBeenCalledTimes(2);
  expect(pending.map(({ first }) => first)).toEqual([2, 3]);

  respond(0);
  respond(1);
  const [fullResult, cacheFirstResult] = await Promise.all([full, cacheFirst]);
  expect(fullResult.posts).toHaveLength(2);
  expect(cacheFirstResult.posts).toHaveLength(3);
});

test(`'cache-first' does not wait for an in-flight read when the store has the data`, async () => {
  const { client, contents, fetchList, respond } = setup();

  const initial = client.request(posts());
  await flush();
  respond(0);
  await initial;

  const full = client.request(posts(), { mode: 'network-only' });
  await flush();
  expect(fetchList).toHaveBeenCalledTimes(2);

  // A signal skips the cached cache-first handle, so this reaches the read itself.
  let settled = false;
  const uncached = client
    .request(posts(), { signal: new AbortController().signal })
    .then((result) => {
      settled = true;
      return result;
    });
  await flush();
  expect(settled).toBe(true);
  expect(contents(await uncached)).toEqual(['Apple', 'Apple']);
  expect(fetchList).toHaveBeenCalledTimes(2);

  respond(1, 'Banana');
  expect(contents(await full)).toEqual(['Banana', 'Banana']);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test(`'cache-first' aborted while waiting rejects without cancelling the shared read`, async () => {
  const { client, contents, fetchList, respond } = setup();

  const full = client.request(posts(), { mode: 'network-only' });
  await flush();
  const controller = new AbortController();
  const cacheFirst = client.request(posts(), { signal: controller.signal });
  await flush();
  expect(fetchList).toHaveBeenCalledTimes(1);

  controller.abort(new Error('Left the page'));
  await expect(cacheFirst).rejects.toThrow('Left the page');

  respond(0);
  expect(contents(await full)).toEqual(['Apple', 'Apple']);
  expect(fetchList).toHaveBeenCalledTimes(1);
});

test(`'cache-first' joins an in-flight full read with the same persist maxAge`, async () => {
  const { client, contents, fetchList, respond } = setup({ persist: true });
  try {
    await client.persistence!.ready;
    const full = client.request(posts(), { mode: 'network-only', persist: { maxAge: 60_000 } });
    await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(1));

    const cacheFirst = client.request(posts(), { persist: { maxAge: 60_000 } });
    await flush();
    await flush();
    expect(fetchList).toHaveBeenCalledTimes(1);

    respond(0);
    for (const result of await Promise.all([full, cacheFirst])) {
      expect(contents(result)).toEqual(['Apple', 'Apple']);
    }
    expect(fetchList).toHaveBeenCalledTimes(1);
  } finally {
    client.persistence!.dispose();
  }
});

test(`'cache-first' does not join an in-flight full read with a different persist maxAge`, async () => {
  const { client, contents, fetchList, respond } = setup({ persist: true });
  try {
    await client.persistence!.ready;
    const full = client.request(posts(), { mode: 'network-only', persist: { maxAge: 60_000 } });
    await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(1));

    const cacheFirst = client.request(posts(), { persist: { maxAge: 30_000 } });
    await vi.waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2));

    respond(0);
    respond(1);
    for (const result of await Promise.all([full, cacheFirst])) {
      expect(contents(result)).toEqual(['Apple', 'Apple']);
    }
  } finally {
    client.persistence!.dispose();
  }
});
