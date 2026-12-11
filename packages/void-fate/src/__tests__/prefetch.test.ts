/**
 * @vitest-environment node
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { FateRequestError } from '@nkzw/fate/server';
import { expect, test, vi } from 'vite-plus/test';
import { orMissing, prefetch, prefetchPage } from '../server.ts';

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const roots = { post: clientRoot('Post') };
const posts = new Map<string, Post>([['1', { __typename: 'Post', id: '1', title: 'Hello' }]]);

const fetchById = vi.fn(async (_type: string, ids: ReadonlyArray<string | number>) =>
  ids.flatMap((id) => posts.get(String(id)) ?? []),
);
const closeLiveSubscriptions = vi.fn();
const options = vi.hoisted(() => [] as Array<unknown>);

const makeClient = () =>
  createClient({
    roots,
    transport: { fetchById },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

type Client = ReturnType<typeof makeClient>;

vi.mock('@nkzw/fate/client', () => ({
  createFateClient: (clientOptions: unknown) => {
    options.push(clientOptions);
    const client = makeClient();
    vi.spyOn(client, 'closeLiveSubscriptions').mockImplementation(closeLiveSubscriptions);
    return client;
  },
}));

test('prefetch returns a snapshot of what `load` requested and its value', async () => {
  const headers = { cookie: 'session=1' };
  const { snapshot, value } = await prefetch(
    async (fate: Client) => {
      const { post } = await fate.request({ post: { id: '1', view: PostView } });
      return (await fate.readView(PostView, post)).data.title;
    },
    { headers },
  );

  expect(value).toBe('Hello');
  expect(options.at(-1)).toEqual({ headers });
  expect(closeLiveSubscriptions).toHaveBeenCalledOnce();

  fetchById.mockClear();
  const browser = makeClient();
  browser.hydrate(snapshot);
  const { post } = await browser.request({ post: { id: '1', view: PostView } });
  expect((await browser.readView(PostView, post)).data.title).toBe('Hello');
  expect(fetchById).not.toHaveBeenCalled();
});

test('prefetch uses a fresh client for every call', async () => {
  const first = await prefetch((fate: Client) =>
    fate.request({ post: { id: '1', view: PostView } }),
  );
  const { snapshot } = await prefetch(() => null);
  // Each snapshot has its own id, which `FatePage` uses to tell visits apart.
  expect(snapshot.id).toEqual(expect.any(String));
  expect(snapshot.id).not.toBe(first.snapshot.id);
  const browser = makeClient();
  browser.hydrate(snapshot);
  await browser.request({ post: { id: '1', view: PostView } });
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('prefetch closes the client when `load` fails', async () => {
  const error = new Error('Failed');
  await expect(
    prefetch(() => {
      throw error;
    }),
  ).rejects.toBe(error);
  expect(closeLiveSubscriptions).toHaveBeenCalledOnce();
});

test('orMissing returns `null` for a missing record and the value otherwise', async () => {
  const { value } = await prefetch(async (fate: Client) => {
    const { post } = await fate.request({ post: { id: 'missing', view: PostView } });
    expect(post).not.toBeNull();
    const missing = await orMissing(() => fate.readView(PostView, post));
    const { post: found } = await fate.request({ post: { id: '1', view: PostView } });
    return { found: await orMissing(() => fate.readView(PostView, found)), missing };
  });

  expect(value.missing).toBeNull();
  expect(value.found?.data.title).toBe('Hello');
});

test('orMissing rethrows other errors', async () => {
  const forbidden = new FateRequestError('FORBIDDEN', 'Nope');
  await expect(orMissing(() => Promise.reject(forbidden))).rejects.toBe(forbidden);
  await expect(
    orMissing(() => {
      throw new FateRequestError('NOT_FOUND', 'Gone');
    }),
  ).resolves.toBeNull();
  await expect(orMissing(() => 'value')).resolves.toBe('value');
});

// Mirrors how Void answers `c.isClientNavigation()` and `c.isPrefetch()` in a
// page loader (voidzero-dev/void#1168).
const pageRequest = (headers: Record<string, string>) => {
  const vary: Array<string> = [];
  const pages = headers['X-VoidPages'] === 'true';
  return {
    isClientNavigation: vi.fn(() => pages),
    isPrefetch: vi.fn(() => {
      vary.push('Purpose');
      return pages && headers.Purpose === 'prefetch';
    }),
    vary,
  };
};

const loadTitle = async (fate: Client) => {
  const { post } = await fate.request({ post: { id: '1', view: PostView } });
  return (await fate.readView(PostView, post)).data.title;
};

test('prefetchPage prefetches a full page load', async () => {
  const c = pageRequest({});
  const result = await prefetchPage(c, loadTitle, { headers: { cookie: 'session=1' } });

  expect(result?.value).toBe('Hello');
  expect(result?.snapshot).toBeDefined();
  expect(options.at(-1)).toEqual({ headers: { cookie: 'session=1' } });
  expect(c.isPrefetch).not.toHaveBeenCalled();
  expect(c.vary).toEqual([]);
});

test.each([
  ['a client navigation', { 'X-VoidPages': 'true' }],
  ['a Link prefetch', { Purpose: 'prefetch', 'X-VoidPages': 'true' }],
  ['a prerendered page data file', { 'X-VoidPages': 'true', 'X-VoidPages-Prerender': 'true' }],
])('prefetchPage skips `load` for %s', async (_, headers) => {
  const c = pageRequest(headers);
  const load = vi.fn(loadTitle);
  fetchById.mockClear();

  await expect(prefetchPage(c, load)).resolves.toBeNull();
  expect(load).not.toHaveBeenCalled();
  expect(fetchById).not.toHaveBeenCalled();
  // Asking about prefetches would stop the click from reusing the prefetch.
  expect(c.isPrefetch).not.toHaveBeenCalled();
  expect(c.vary).toEqual([]);
});

test('prefetchPage prefetches every request on Void versions without c.isClientNavigation()', async () => {
  // A loader context from a Void release before voidzero-dev/void#1168.
  const c = { req: { header: () => 'true' } };
  const result = await prefetchPage(c, loadTitle);
  expect(result?.value).toBe('Hello');
});
