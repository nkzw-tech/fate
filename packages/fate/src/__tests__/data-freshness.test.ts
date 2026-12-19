import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, type RequestOptions } from '../client.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Note = { __typename: 'Note'; id: string; title: string };
const NoteView = view<Note>()({ id: true, title: true });
const request = { note: { id: '1', view: NoteView } } as const;
const SECOND = 1000;
const DAY = 86_400_000;

const sessions: Array<PersistenceSession> = [];
afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
  vi.restoreAllMocks();
});

const clock = () => {
  let now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  return (duration: number) => {
    now += duration;
  };
};

const setup = (
  storage?: ReturnType<typeof memoryStorage>,
  requestMode?: RequestOptions['mode'],
) => {
  let title = 'Saved';
  const fetchById = vi.fn(async (_type: string, ids: Array<string | number>) =>
    ids.map((id) => ({ __typename: 'Note', id: String(id), title })),
  );
  const roots = { note: clientRoot('Note') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: storage
      ? createPersistence({ key: 'freshness', maxAge: 7 * DAY, online: () => false, storage })
      : undefined,
    requestMode,
    roots,
    transport: { fetchById },
    types: [{ fields: { title: 'scalar' }, type: 'Note' }],
  });
  if (client.persistence) {
    sessions.push(client.persistence);
  }
  return {
    client,
    fetchById,
    serverTitle: (next: string) => {
      title = next;
    },
  };
};

test.each(['client', 'request'])('%s staleAfter refreshes old disk data', async (source) => {
  const tick = clock();
  const storage = memoryStorage();
  const first = setup(storage);
  await first.client.request(request);
  await first.client.persistence!.flush();
  first.client.persistence!.dispose();

  // The user comes back two days later. The saved copy is still within the
  // persistence `maxAge`, so fate restores it instead of discarding it.
  tick(2 * DAY);
  const next = setup(storage, source === 'client' ? { staleAfter: DAY } : undefined);
  const response = Promise.withResolvers<Array<Note>>();
  next.fetchById.mockImplementationOnce(() => response.promise);

  // The restored copy is served immediately, without waiting for the network.
  // If restore were broken, this read would wait on the held response instead.
  await next.client.request(request, source === 'request' ? staleAfter(DAY) : undefined);
  expect(next.client.store.read('Note:1')).toMatchObject({ title: 'Saved' });

  await vi.waitFor(() => expect(next.fetchById).toHaveBeenCalledOnce());
  response.resolve([{ __typename: 'Note', id: '1', title: 'Updated' }]);
  await vi.waitFor(() =>
    expect(next.client.store.read('Note:1')).toMatchObject({ title: 'Updated' }),
  );
  expect(next.fetchById).toHaveBeenCalledOnce();
});

const staleAfter = (ms: number): RequestOptions => ({ mode: { staleAfter: ms } });

test('staleAfter serves fresh data and revalidates old data', async () => {
  const tick = clock();
  const { client, fetchById, serverTitle } = setup();
  await client.request(request, staleAfter(60 * SECOND));
  expect(fetchById).toHaveBeenCalledOnce();

  // Still fresh: behaves like cache-first.
  tick(30 * SECOND);
  await client.request(request, staleAfter(60 * SECOND));
  expect(fetchById).toHaveBeenCalledOnce();

  // Older than staleAfter: revalidate.
  tick(60 * SECOND);
  serverTitle('Updated');
  await client.request(request, staleAfter(60 * SECOND));
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(client.store.read('Note:1')).toMatchObject({ title: 'Updated' }));
});

test('a fresh disk read keeps the original fetch time on subsequent reads', async () => {
  const tick = clock();
  const storage = memoryStorage();
  const first = setup(storage);
  await first.client.request(request);
  await first.client.persistence!.flush();
  first.client.persistence!.dispose();
  tick(100);
  const { client, fetchById } = setup(storage);
  await client.request(request, staleAfter(200));
  expect(fetchById).not.toHaveBeenCalled();
  tick(100);
  await client.request(request, staleAfter(200));
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledOnce());
});

test('a failed refresh can retry, and a fresh timestamp cannot hide invalidation', async () => {
  const tick = clock();
  const { client, fetchById } = setup();
  await client.request(request);
  const read = () => client.prepareRequestForRender(request, staleAfter(100));
  const refresh = async () => {
    const { mode, promise, requestKey } = read();
    await promise;
    client.releaseRequestKey(requestKey, mode, promise);
    await promise.revalidation;
  };
  await refresh();
  expect(fetchById).toHaveBeenCalledOnce();
  tick(100);
  fetchById.mockRejectedValueOnce(new Error('offline'));
  await expect(refresh()).rejects.toThrow('offline');
  await refresh();
  expect(fetchById).toHaveBeenCalledTimes(3);
  client.store.invalidateRecord('Note:1');
  await refresh();
  expect(fetchById).toHaveBeenCalledTimes(4);
});

test('an inline duration shares the render gate and concurrent refreshes', async () => {
  const tick = clock();
  const { client, fetchById } = setup();
  const read = () => client.prepareRequestForRender(request, staleAfter(100));
  const first = read();
  expect(read().promise).toBe(first.promise);
  await first.promise;
  client.releaseRequestKey(first.requestKey, { staleAfter: 100 }, first.promise);
  tick(100);
  const response = Promise.withResolvers<Array<Note>>();
  fetchById.mockImplementationOnce(() => response.promise);
  const again = read();
  expect(again.promise).not.toBe(first.promise);
  await again.promise;
  await client.request(request, staleAfter(50));
  expect(fetchById).toHaveBeenCalledTimes(2);
  response.resolve([{ __typename: 'Note', id: '1', title: 'Updated' }]);
  await again.promise.revalidation;
  await client.request(request, staleAfter(100));
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('staleAfter accepts zero and rejects invalid durations', async () => {
  const { client, fetchById } = setup();
  for (const ms of [-1, Number.NaN, Infinity]) {
    expect(() => client.request(request, staleAfter(ms))).toThrow(/staleAfter/);
  }
  await client.request(request);
  await client.request(request, staleAfter(0));
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('an explicit mode overrides the default, including when observing cached data', async () => {
  const { client, fetchById } = setup(undefined, 'network-only');
  await client.request(request);
  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledOnce();
  expect(client.observeRequest(request).getSnapshot().data).toBeUndefined();
  expect(client.observeRequest(request, { mode: 'cache-only' }).getSnapshot().data).toBeDefined();
});

test.each(['client', 'request'])('observers track %s refreshes', async (source) => {
  const { client, fetchById } = setup(
    undefined,
    source === 'client' ? { staleAfter: 0 } : undefined,
  );
  await client.request(request);
  const response = Promise.withResolvers<Array<Note>>();
  fetchById.mockImplementationOnce(() => response.promise);
  const observer = client.observeRequest(request, source === 'request' ? staleAfter(0) : undefined);
  const unsubscribe = observer.subscribe(() => {});
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  expect(observer.getSnapshot()).toMatchObject({ isFetching: true, status: 'ready' });
  response.reject(new Error('offline'));
  await vi.waitFor(() => expect(observer.getSnapshot().isFetching).toBe(false));
  expect(observer.getSnapshot().error).toEqual(new Error('offline'));
  unsubscribe();
});

test('a different selection cannot reset the age of a complete read', async () => {
  const tick = clock();
  const { client, fetchById } = setup();
  await client.request(request);
  tick(100);
  await client.request(
    { note: { id: '1', view: view<Note>()({ id: true }) } },
    { mode: 'network-only' },
  );
  await client.request(request, staleAfter(100));
  expect(fetchById).toHaveBeenCalledTimes(3);
});

test('an older overlapping disk claim does not age a newly fetched request', async () => {
  const tick = clock();
  const storage = memoryStorage();
  const first = setup(storage);
  await first.client.request({ note: { id: '1', view: view<Note>()({ id: true }) } });
  await first.client.persistence!.flush();
  tick(DAY);
  await first.client.request(request, { mode: 'network-only' });
  await first.client.persistence!.flush();
  first.client.persistence!.dispose();
  const next = setup(storage);
  const read = next.client.prepareRequestForRender(request, staleAfter(100));
  await read.promise;
  await read.promise.revalidation;
  expect(next.fetchById).not.toHaveBeenCalled();
});

test('an unaged hydration snapshot renders immediately and revalidates once', async () => {
  const first = setup();
  await first.client.request(request);
  const { client, fetchById } = setup();
  client.hydrate(first.client.dehydrate());
  const response = Promise.withResolvers<Array<Note>>();
  fetchById.mockImplementationOnce(() => response.promise);
  const read = client.prepareRequestForRender(request, staleAfter(DAY));
  await read.promise;
  expect(fetchById).toHaveBeenCalledOnce();
  response.resolve([{ __typename: 'Note', id: '1', title: 'New' }]);
  await read.promise.revalidation;
  await client.request(request, staleAfter(DAY));
  expect(fetchById).toHaveBeenCalledOnce();
});

test.each([false, true])(
  'combining disk selections cannot invent a fetch time (copied: %s)',
  async (copy) => {
    const storage = memoryStorage();
    const first = setup(storage);
    await first.client.request(request);
    await first.client.request({ note: { id: '2', view: NoteView } });
    const combined = { note: { ids: ['1', '2'], view: NoteView } };
    if (copy) {
      await first.client.persistence!.flush();
      await first.client.request(combined);
    }
    await first.client.persistence!.flush();
    first.client.persistence!.dispose();
    const next = setup(storage);
    const pending = next.client.request(combined, staleAfter(DAY));
    await pending;
    await pending.revalidation;
    expect(next.fetchById).toHaveBeenCalledOnce();
  },
);

test('timestamps in the future after clock adjustments cannot suppress a refresh', async () => {
  const tick = clock();
  const { client, fetchById } = setup();
  await client.request(request);
  tick(-100);
  await client.request(request, staleAfter(0));
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
  'a disk timestamp cannot date an SSR snapshot (hydrate first: %s)',
  async (hydrateFirst) => {
    const storage = memoryStorage();
    const disk = setup(storage);
    await disk.client.request(request);
    await disk.client.persistence!.flush();
    disk.client.persistence!.dispose();
    const server = setup();
    server.serverTitle('Server');
    await server.client.request(request);
    const { client, fetchById } = setup(storage);
    const hydrate = () => client.hydrate(server.client.dehydrate());
    if (hydrateFirst) {
      hydrate();
    }
    await client.request(request);
    if (!hydrateFirst) {
      hydrate();
    }
    expect(client.store.read('Note:1')?.title).toBe('Server');
    const pending = client.request(request, staleAfter(DAY));
    await pending;
    await pending.revalidation;
    expect(fetchById).toHaveBeenCalledOnce();
  },
);

test.each([false, true])(
  'GC retains completed roots until the whole request resolves (background: %s)',
  async (background) => {
    const response = Promise.withResolvers<Note>();
    const previous: Note = { __typename: 'Note', id: '2', title: 'Previous' };
    const fetchQuery = vi.fn(() => response.promise);
    const fetchById = vi.fn(async () => [{ id: '1', title: 'First' }]);
    const client = createClient({
      roots: { latest: clientRoot('Note'), note: clientRoot('Note') },
      transport: {
        fetchById,
        fetchQuery,
      },
      types: [{ type: 'Note' }],
    });
    const both = { ...request, latest: { view: NoteView } };
    if (background) {
      fetchQuery.mockResolvedValueOnce(previous);
      fetchById.mockResolvedValueOnce([{ id: '1', title: 'Previous' }]);
      await client.request(both);
    }
    const pending = client.request(both, staleAfter(0));
    await vi.waitFor(() => expect(client.store.read('Note:1')?.title).toBe('First'));
    client.gc();
    response.resolve({ __typename: 'Note', id: '2', title: 'Second' });
    await pending;
    await pending.revalidation;
    expect(client.store.read('Note:1')?.title).toBe('First');
  },
);

test('an abandoned render cannot keep an expired request fresh', async () => {
  const tick = clock();
  const { client, fetchById } = setup();
  const read = () => client.prepareRequestForRender(request, staleAfter(100)).promise;
  await client.request(request);
  const abandoned = read();
  await abandoned;
  await abandoned.revalidation;
  tick(200);
  const mounted = read();
  await mounted;
  await mounted.revalidation;
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('unrelated hydration preserves a saved request’s age', async () => {
  const storage = memoryStorage();
  const disk = setup(storage);
  await disk.client.request(request);
  await disk.client.persistence!.flush();
  disk.client.persistence!.dispose();
  const server = setup();
  await server.client.request({ note: { id: '2', view: NoteView } });
  const { client, fetchById } = setup(storage);
  await client.request(request);
  client.hydrate(server.client.dehydrate());
  const pending = client.request(request, staleAfter(DAY));
  await pending;
  await pending.revalidation;
  expect(fetchById).not.toHaveBeenCalled();
});

test.each([0, 1, DAY])(
  'a render retry reuses a settled miss for staleAfter %s',
  async (duration) => {
    const tick = clock();
    const { client, fetchById } = setup();
    fetchById.mockResolvedValue([]);
    const render = () => client.prepareRequestForRender(request, staleAfter(duration)).promise;
    await render();
    tick(DAY);
    await render();
    expect(fetchById).toHaveBeenCalledOnce();
  },
);

test('zero reuses a warm Suspense gate across retries until commit', async () => {
  const { client, fetchById } = setup();
  await client.request(request);
  const render = () => client.prepareRequestForRender(request, staleAfter(0)).promise;
  const first = render();
  await first;
  await first.revalidation;
  expect(render()).toBe(first);
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test.each([
  { kind: 'fresh', source: 'cache' },
  { kind: 'invalidated', source: 'network' },
  { kind: 'expired', source: 'network' },
] as const)(
  'reports fetchSource alongside a pending refresh ($kind selection)',
  async ({ kind, source }) => {
    const tick = clock();
    const { client, fetchById } = setup();
    await client.request(request);
    if (kind === 'invalidated') {
      client.store.invalidateRecord('Note:1');
    } else if (kind === 'expired') {
      tick(SECOND);
    }

    const gate = Promise.withResolvers<Array<Note>>();
    fetchById.mockReturnValueOnce(gate.promise);
    const refresh = client.request(request, { mode: 'network-only' });
    const observer = client.observeRequest(request, {
      mode: kind === 'invalidated' ? 'cache-first' : { staleAfter: SECOND },
    });
    const stop = observer.subscribe(() => {});
    // Join the automatic opening without starting another refresh.
    const opening = observer.getSnapshot().refetch();
    expect(observer.getSnapshot()).toMatchObject({ isFetching: true, status: 'ready' });
    await Promise.resolve();
    if (kind === 'fresh') {
      await opening;
      expect(observer.getSnapshot().fetchSource).toBe('cache');
    }
    gate.resolve([{ __typename: 'Note', id: '1', title: 'Saved' }]);
    await Promise.all([opening, refresh]);
    expect(fetchById).toHaveBeenCalledTimes(2);
    expect(observer.getSnapshot()).toMatchObject({
      fetchSource: source,
      isFetching: false,
      status: 'ready',
    });
    stop();
  },
);

test('reports the network for a partial read and cache for the next observer', async () => {
  const { client, fetchById } = setup();
  await client.request(request);
  const both = { note: { ids: ['1', '2'], view: NoteView } };
  for (const source of ['network', 'cache']) {
    const observer = client.observeRequest(both);
    const stop = observer.subscribe(() => {});
    await observer.getSnapshot().refetch();
    expect(observer.getSnapshot().fetchSource).toBe(source);
    stop();
  }
  expect(fetchById.mock.calls.map(([, ids]) => ids)).toEqual([['1'], ['2']]);
});

test('a fresh restored selection completes from cache', async () => {
  const storage = memoryStorage();
  const first = setup(storage);
  await first.client.request(request);
  await first.client.persistence!.flush();
  first.client.persistence!.dispose();
  const { client, fetchById } = setup(storage);
  const observer = client.observeRequest(request, { mode: { staleAfter: DAY } });
  const stop = observer.subscribe(() => {});
  await observer.getSnapshot().refetch();
  expect(observer.getSnapshot().fetchSource).toBe('cache');
  expect(fetchById).not.toHaveBeenCalled();
  stop();
});
