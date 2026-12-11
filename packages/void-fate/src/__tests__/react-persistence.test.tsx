/**
 * @vitest-environment happy-dom
 */
import { clientRoot, createClient, mutation, type Persistence, view } from '@nkzw/fate';
import { createPersistence } from '@nkzw/fate/persistence';
import { Suspense, act } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { useRequest, useView } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { FateHydrate, VoidFateClient } from '../react.tsx';
import { memoryStorage } from './memoryStorage.ts';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; id: string; title: string };
const Post = view<Post>()({ id: true, title: true });
const request = { post: { id: '1', view: Post } };
const fetchById = vi.fn(async () => [{ id: '1', title: 'Saved' }]);
const mutations = { edit: mutation<Post, { id: string }, Post>('Post') };
const roots = { post: clientRoot('Post') };
const mutateDurably = vi.fn(async () => {
  throw new Error('Offline');
});
const makeClient = (persistence?: Persistence) =>
  createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence,
    roots,
    transport: { fetchById, mutateDurably },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });
const created: Array<ReturnType<typeof makeClient>> = [];
vi.mock('react-fate/client', () => ({
  createFateClient: ({ persistence }: { persistence?: Persistence }) => {
    const client = makeClient(persistence);
    created.push(client);
    return client;
  },
}));

const Read = () => {
  const { post } = useRequest(request);
  return <span>{useView(Post, post).title}</span>;
};

const online = () => false;

test.each(['cached', 'optimistic', 'partial'] as const)(
  'Suspense outside the provider resolves the initial read (%s)',
  async (source) => {
    const storage = memoryStorage();
    const key = 'test-scope';
    const writer = makeClient(createPersistence({ key, online, storage }));
    if (source === 'cached') {
      await writer.request(request);
      await writer.persistence!.flush();
    } else {
      const pending = writer.mutations.edit({
        input: { id: '1' },
        optimistic: source === 'optimistic' ? { title: 'Draft' } : { id: '1' },
      });
      void pending.catch(() => {});
      await pending.locallyPersisted;
    }
    writer.persistence!.dispose();
    fetchById.mockClear();
    const disk = Promise.withResolvers<void>();
    const originalRead = storage.read.bind(storage);
    vi.spyOn(storage, 'read').mockImplementation(async (key) => {
      await disk.promise;
      return originalRead(key);
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <Suspense fallback="Loading">
            <VoidFateClient persistence={{ key, online, storage }} userId="1">
              <Read />
            </VoidFateClient>
          </Suspense>,
        );
      });
      expect(container.textContent).toBe('Loading');
      await act(async () => {
        disk.resolve();
      });
      expect(container.textContent).toBe(source === 'optimistic' ? 'Draft' : 'Saved');
      if (source === 'partial') {
        expect(fetchById).toHaveBeenCalled();
      } else {
        expect(fetchById).not.toHaveBeenCalled();
      }
      expect(mutateDurably).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  },
);

test('a full page load shows the server snapshot over older saved data', async () => {
  const storage = memoryStorage();
  const key = 'test-scope';
  const writer = makeClient(createPersistence({ key, online, storage }));
  await writer.request(request);
  await writer.persistence!.flush();
  writer.persistence!.dispose();

  const server = makeClient();
  server.write('Post', { id: '1', title: 'Server' }, new Set(['id', 'title']));
  const snapshot = server.dehydrate();
  fetchById.mockClear();
  const read = vi.spyOn(storage, 'read');

  const container = document.createElement('div');
  container.innerHTML = '<span>Server</span>';
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    await act(async () => {
      root = hydrateRoot(
        container,
        <VoidFateClient persistence={{ key, online, storage }} userId="1">
          <FateHydrate snapshot={snapshot}>
            <Read />
          </FateHydrate>
        </VoidFateClient>,
      );
    });
    const browser = created.at(-1)!;
    await act(() => browser.persistence!.flush());
    expect(container.textContent).toBe('Server');
    expect(read).toHaveBeenCalled();
    expect(browser.store.read('Post:1')).toMatchObject({ title: 'Server' });
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    act(() => root?.unmount());
  }
});
