/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { createPersistence, type PersistenceStorage } from '@nkzw/fate/persistence';
import { act, Suspense, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { FateClient, useRequest, useView } from '../index.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; content: string; id: string };

const PostView = view<Post>()({ content: true, id: true });
const roots = { post: clientRoot<Post, 'Post'>('Post') };
const types = [{ fields: { content: 'scalar' as const }, type: 'Post' }];
const request = { post: { id: 'post-1', view: PostView } };
const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// In-memory storage whose reads can be held, like a slow IndexedDB, until the
// test releases them.
const slowStorage = () => {
  const values = new Map<string, unknown>();
  let held: PromiseWithResolvers<void> | undefined;
  const wait = () => held?.promise;
  const storage: PersistenceStorage = {
    exclusive: (_key, run) => run(),
    async read(key) {
      await wait();
      return structuredClone(values.get(key));
    },
    async scan(prefix, after, limit = 64) {
      await wait();
      return [...values.keys()]
        .filter((key) => key.startsWith(prefix) && (!after || key > after))
        .sort()
        .slice(0, limit)
        .map((key) => ({ key, value: structuredClone(values.get(key)) }));
    },
    async writeBatch(entries) {
      for (const [key, value] of structuredClone(entries)) {
        if (value === undefined) {
          values.delete(key);
        } else {
          values.set(key, value);
        }
      }
    },
  };
  return {
    hold: () => {
      held = Promise.withResolvers<void>();
    },
    release: () => {
      held?.resolve();
      held = undefined;
    },
    storage,
  };
};

const setup = (persistence: 'none' | 'ready' | 'restoring', retention?: 'mounted') => {
  const disk = slowStorage();
  if (persistence === 'restoring') {
    disk.hold();
  }
  // Every fetch answers when the test says.
  const responses: Array<(content: string) => void> = [];
  const fetchById = vi.fn(async () => {
    const response = Promise.withResolvers<string>();
    responses.push(response.resolve);
    return [{ __typename: 'Post', content: await response.promise, id: 'post-1' }];
  });
  const client = createClient({
    persistence:
      persistence === 'none'
        ? undefined
        : createPersistence({ key: 'swr-remount', storage: disk.storage }),
    roots,
    transport: { fetchById },
    types,
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const fallbacks: Array<string> = [];

  // Records each fallback that reaches the screen, not renders React discards.
  function Fallback() {
    useLayoutEffect(() => {
      fallbacks.push(client.persistence?.getSnapshot().status ?? 'no persistence');
    }, []);
    return 'loading';
  }

  function Home() {
    const { post } = useRequest<typeof request, typeof roots>(request, {
      mode: 'stale-while-revalidate',
      retention,
    });
    return <span>{useView(PostView, post).content}</span>;
  }

  // Navigating to another page unmounts Home. Navigating back mounts it again.
  const render = (page: 'home' | 'other') =>
    act(async () => {
      root.render(
        <FateClient client={client}>
          <Suspense fallback={<Fallback />}>{page === 'home' ? <Home /> : 'other'}</Suspense>
        </FateClient>,
      );
    });

  onTestFinished(async () => {
    disk.release();
    await act(async () => root.unmount());
    client.persistence?.dispose();
  });

  return {
    client,
    container,
    disk,
    fallbacks,
    fetchById,
    render,
    respond: (content: string) =>
      act(async () => {
        await vi.waitFor(() => expect(responses.length).toBeGreaterThan(0));
        responses.shift()!(content);
        await flushAsync();
      }),
  };
};

// The app warms the cache, keeps the request's data in memory, and renders Home once.
const warm = async ({
  client,
  container,
  fetchById,
  render,
  respond,
}: ReturnType<typeof setup>) => {
  const warming = client.request(request);
  await respond('Apple');
  await act(() => warming);
  client.retain(request);
  await render('home');
  await respond('Apple');
  expect(container.textContent).toBe('Apple');
  expect(fetchById).toHaveBeenCalledTimes(2);
  await render('other');
  expect(container.textContent).toBe('other');
};

test('a stale-while-revalidate remount renders in-memory data without suspending', async () => {
  const page = setup('none');
  const { container, fallbacks, fetchById, render, respond } = page;
  await warm(page);

  // Navigate back to Home.
  fallbacks.length = 0;
  await render('home');

  // The data is in memory, so Home shows it at once and revalidates in the background.
  expect(fallbacks).toEqual([]);
  expect(container.textContent).toBe('Apple');
  expect(fetchById).toHaveBeenCalledTimes(3);
  await respond('Banana');
  expect(fallbacks).toEqual([]);
  expect(container.textContent).toBe('Banana');
});

test('a stale-while-revalidate remount renders in-memory data without waiting for its disk restore', async () => {
  const page = setup('ready');
  const { client, container, disk, fallbacks, fetchById, render, respond } = page;
  await act(() => client.persistence!.ready);
  await warm(page);

  // Navigate back to Home while reading the request's persisted record from disk is slow.
  fallbacks.length = 0;
  disk.hold();
  await render('home');
  await act(flushAsync);

  // The data is in memory, so Home shows it at once and revalidates in the background.
  expect(client.persistence!.getSnapshot().status).toBe('ready');
  expect(fallbacks).toEqual([]);
  expect(container.textContent).toBe('Apple');
  expect(fetchById).toHaveBeenCalledTimes(3);
  await respond('Banana');
  expect(container.textContent).toBe('Banana');

  await act(async () => disk.release());
  expect(fallbacks).toEqual([]);
  expect(container.textContent).toBe('Banana');
});

test('a stale-while-revalidate remount renders hydrated data while persistence is still restoring', async () => {
  const { client, container, disk, fallbacks, fetchById, render, respond } = setup('restoring');

  // The page's server snapshot reaches the client before the startup restore finishes.
  const server = createClient({ roots, transport: { fetchById: vi.fn() }, types });
  server.write('Post', { content: 'Apple', id: 'post-1' }, new Set(['content', 'id']));
  await act(async () => client.hydrate(server.dehydrate()));
  client.retain(request);
  expect(client.persistence!.getSnapshot().status).toBe('restoring');

  await render('home');
  await render('other');
  await render('home');
  await act(flushAsync);

  // Neither mount needs anything from disk to show the hydrated post.
  expect(client.persistence!.getSnapshot().status).toBe('restoring');
  expect(fallbacks).toEqual([]);
  expect(container.textContent).toBe('Apple');

  // Network requests wait for the startup restore, so revalidation follows it.
  expect(fetchById).not.toHaveBeenCalled();
  await act(async () => {
    disk.release();
    await client.persistence!.ready;
    await flushAsync();
  });
  expect(fetchById).toHaveBeenCalledTimes(1);
  await respond('Banana');
  expect(fallbacks).toEqual([]);
  expect(container.textContent).toBe('Banana');
});

test('an incomplete selection still waits for restore and the missing fields', async () => {
  const { client, container, disk, fetchById, render, respond } = setup('restoring');
  client.write('Post', { id: 'post-1' }, new Set(['id']));
  await render('home');
  expect(container.textContent).toBe('loading');
  expect(fetchById).not.toHaveBeenCalled();
  await act(async () => {
    disk.release();
    await client.persistence!.ready;
    await flushAsync();
  });
  expect(container.textContent).toBe('loading');
  await respond('Banana');
  expect(container.textContent).toBe('Banana');
  expect(fetchById).toHaveBeenCalledOnce();
});

test('cancelling a warm revalidation during startup prevents a late fetch', async () => {
  const { client, disk, fetchById } = setup('restoring');
  client.write('Post', { content: 'Apple', id: 'post-1' }, new Set(['content', 'id']));
  const controller = new AbortController();
  const { promise } = client.prepareRequestForRender(request, {
    mode: 'stale-while-revalidate',
    signal: controller.signal,
  });
  expect(promise.revalidation).toBeDefined();
  await promise;
  controller.abort();
  disk.release();
  await client.persistence!.ready;
  await expect(promise.revalidation).rejects.toMatchObject({ name: 'AbortError' });
  await flushAsync();
  expect(fetchById).not.toHaveBeenCalled();
});

test('cancelling a warm revalidation before transport dispatch skips the fetch', async () => {
  const { client, fetchById } = setup('ready');
  await client.persistence!.ready;
  client.write('Post', { content: 'Apple', id: 'post-1' }, new Set(['content', 'id']));
  const controller = new AbortController();
  const { promise } = client.prepareRequestForRender(request, {
    mode: 'stale-while-revalidate',
    signal: controller.signal,
  });
  controller.abort();
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  await expect(promise.revalidation).rejects.toMatchObject({ name: 'AbortError' });
  await flushAsync();
  expect(fetchById).not.toHaveBeenCalled();
});

test('a disk write before the first commit does not buffer a mounted read', async () => {
  const { client, container, render, respond } = setup('ready', 'mounted');
  await render('home');
  await respond('Apple');
  expect(container.textContent).toBe('Apple');
  await client.persistence!.flush();
  await render('other');
  client.gc();
  expect(client.store.read('Post:post-1')).toBeUndefined();
});
