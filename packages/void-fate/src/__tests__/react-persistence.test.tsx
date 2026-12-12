/**
 * @vitest-environment happy-dom
 */
import { clientRoot, createClient, mutation, type Persistence, view } from '@nkzw/fate';
import { createPersistence } from '@nkzw/fate/persistence';
import { Suspense, act } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { useRequest, useView } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { type FatePageMode, FatePage, type VoidFateSnapshot, VoidFateClient } from '../react.tsx';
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

const Title = ({ mode }: { mode: FatePageMode }) => {
  const { post } = useRequest(request, { mode });
  return <span>{useView(Post, post).title}</span>;
};

type Gate = { open: boolean; promise: Promise<void> };

const Wait = ({ gate }: { gate: Gate }) => {
  if (!gate.open) {
    throw gate.promise;
  }
  return null;
};

// Like the example app: a header outside the page reads a record the page
// also shows, and the page sits in its own Suspense boundary.
const layout = (snapshot: VoidFateSnapshot, header: Gate, page: Gate) => (
  <>
    <Suspense fallback="Loading">
      <Wait gate={header} />
      <Title mode="cache-first" />
    </Suspense>
    <FatePage
      missing="Missing"
      preview="Preview"
      record="1"
      snapshot={snapshot}
      status="found"
      unavailable="Unavailable"
    >
      {(mode) => (
        <>
          <Wait gate={page} />
          <Title mode={mode} />
        </>
      )}
    </FatePage>
  </>
);

const serverSnapshot = (): VoidFateSnapshot => {
  const server = makeClient();
  server.write('Post', { id: '1', title: 'Server' }, new Set(['id', 'title']));
  return { ...server.dehydrate(), id: 'snapshot' };
};

// Saves `Post:1` as "Saved", renders the layout on the server, and hydrates
// it in the browser. `VoidFateClient` restores saved data before the page's
// boundary hydrates. Returns the browser client and a function that lets the
// page hydrate.
const loadPage = async (
  container: HTMLElement,
  save: (writer: ReturnType<typeof makeClient>) => Promise<void>,
) => {
  const storage = memoryStorage();
  const key = 'test-scope';
  const writer = makeClient(createPersistence({ key, online, storage }));
  await save(writer);
  writer.persistence!.dispose();

  const snapshot = serverSnapshot();
  const open: Gate = { open: true, promise: Promise.resolve() };
  container.innerHTML = renderToString(
    <VoidFateClient persistence={{ key, online, storage }} userId="1">
      {layout(snapshot, open, open)}
    </VoidFateClient>,
  );
  // The header's server render started a request.
  fetchById.mockClear();

  const header = Promise.withResolvers<void>();
  const page = Promise.withResolvers<void>();
  const headerGate: Gate = { open: false, promise: header.promise };
  const pageGate: Gate = { open: false, promise: page.promise };
  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(
      container,
      <VoidFateClient persistence={{ key, online, storage }} userId="1">
        {layout(snapshot, headerGate, pageGate)}
      </VoidFateClient>,
      { onRecoverableError },
    );
  });
  const browser = created.at(-1)!;
  await act(() => browser.persistence!.ready);
  headerGate.open = true;
  await act(async () => header.resolve());
  // The header suspended during renderToString. Only that boundary should
  // recover on the client. The page must hydrate its server HTML cleanly.
  expect(onRecoverableError).toHaveBeenCalledTimes(1);
  expect(onRecoverableError.mock.calls[0][0].message).toContain('renderToString');
  return {
    browser,
    hydratePage: async () => {
      pageGate.open = true;
      await act(async () => page.resolve());
      expect(onRecoverableError).toHaveBeenCalledTimes(1);
    },
    unmount: () => act(async () => root?.unmount()),
  };
};

test('a full page load shows the server snapshot over older saved data', async () => {
  const container = document.createElement('div');
  const { browser, hydratePage, unmount } = await loadPage(container, async (writer) => {
    await writer.request(request);
    await writer.persistence!.flush();
  });
  try {
    // The header read saved data, and the page still shows server HTML.
    expect(container.textContent).toBe('SavedServer');

    await hydratePage();
    expect(container.textContent).toBe('ServerServer');
    expect(browser.store.read('Post:1')).toMatchObject({ title: 'Server' });
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    await unmount();
  }
});

test('a full page load keeps a queued mutation over the server snapshot', async () => {
  const container = document.createElement('div');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { hydratePage, unmount } = await loadPage(container, async (writer) => {
    const pending = writer.mutations.edit({ input: { id: '1' }, optimistic: { title: 'Draft' } });
    void pending.catch(() => {});
    await pending.locallyPersisted;
  });
  try {
    await hydratePage();
    expect(container.textContent).toBe('DraftDraft');
    expect(error).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
    await unmount();
  }
});
