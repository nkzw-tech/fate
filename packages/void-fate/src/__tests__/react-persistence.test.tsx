/**
 * @vitest-environment happy-dom
 */
import { clientRoot, createClient, type Persistence, view } from '@nkzw/fate';
import { createPersistence } from '@nkzw/fate/persistence';
import { Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { useRequest, useView } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { VoidFateClient } from '../react.tsx';
import { memoryStorage } from './memoryStorage.ts';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

const Post = view<{ __typename: 'Post'; id: string; title: string }>()({ id: true, title: true });
const request = { post: { id: '1', view: Post } };
const fetchById = vi.fn(async () => [{ id: '1', title: 'Saved' }]);
const makeClient = (persistence?: Persistence) =>
  createClient({
    persistence,
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });
vi.mock('react-fate/client', () => ({
  createFateClient: ({ persistence }: { persistence?: Persistence }) => makeClient(persistence),
}));

test('an initial suspended read restores from disk with Suspense outside the provider', async () => {
  const storage = memoryStorage();
  const key = 'test-scope';
  const writer = makeClient(createPersistence({ key, storage }));
  await writer.request(request);
  await writer.persistence!.flush();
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
  const Read = () => {
    const { post } = useRequest(request);
    return <span>{useView(Post, post).title}</span>;
  };
  try {
    await act(async () => {
      root.render(
        <Suspense fallback="Loading">
          <VoidFateClient persistence={{ key, storage }} userId="1">
            <Read />
          </VoidFateClient>
        </Suspense>,
      );
    });
    expect(container.textContent).toBe('Loading');
    await act(async () => {
      disk.resolve();
    });
    expect(container.textContent).toBe('Saved');
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});
