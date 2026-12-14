import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, type RequestOptions } from '../client.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

// These tests describe a proposal: fate records when data arrived from the
// network and revalidates cached data once it is too old. Nothing here exists
// yet, so every test is expected to fail today.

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

const setup = (storage?: ReturnType<typeof memoryStorage>) => {
  let title = 'Saved';
  const fetchById = vi.fn(async (_type: string, ids: Array<string | number>) =>
    ids.map((id) => ({ __typename: 'Note', id: String(id), title })),
  );
  const roots = { note: clientRoot('Note') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: storage
      ? createPersistence({ key: 'freshness', maxAge: 7 * DAY, online: () => false, storage })
      : undefined,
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

test.fails('cache-first revalidates data restored from disk that was saved days ago', async () => {
  const tick = clock();
  const storage = memoryStorage();
  const first = setup(storage);
  await first.client.request(request);
  await first.client.persistence!.flush();
  first.client.persistence!.dispose();

  // The user comes back two days later. The saved copy is still within the
  // persistence `maxAge`, so fate restores it instead of discarding it.
  tick(2 * DAY);
  const next = setup(storage);
  const response = Promise.withResolvers<Array<Note>>();
  next.fetchById.mockImplementationOnce(() => response.promise);

  // The restored copy is served immediately, without waiting for the network.
  // If restore were broken, this read would wait on the held response instead.
  await next.client.request(request);
  expect(next.client.store.read('Note:1')).toMatchObject({ title: 'Saved' });

  // Restored data has no network age in memory. Treat it as stale and
  // revalidate it once. Today `cache-first` serves it as fresh and never fetches.
  await vi.waitFor(() => expect(next.fetchById).toHaveBeenCalledOnce());
  response.resolve([{ __typename: 'Note', id: '1', title: 'Updated' }]);
  await vi.waitFor(() =>
    expect(next.client.store.read('Note:1')).toMatchObject({ title: 'Updated' }),
  );
  expect(next.fetchById).toHaveBeenCalledOnce();
});

// Proposed read option. `RequestOptions` has no such field yet, so it is cast in.
const staleAfter = (ms: number) => ({ mode: 'cache-first', staleAfter: ms }) as RequestOptions;

test.fails('cache-first with staleAfter serves fresh data and revalidates old data', async () => {
  const tick = clock();
  const { client, fetchById, serverTitle } = setup();
  await client.request(request, staleAfter(60 * SECOND));
  expect(fetchById).toHaveBeenCalledOnce();

  // Still fresh: behaves like cache-first. This part already holds today.
  tick(30 * SECOND);
  await client.request(request, staleAfter(60 * SECOND));
  expect(fetchById).toHaveBeenCalledOnce();

  // Older than staleAfter: revalidate. Today nothing is fetched, ever.
  tick(60 * SECOND);
  serverTitle('Updated');
  await client.request(request, staleAfter(60 * SECOND));
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(client.store.read('Note:1')).toMatchObject({ title: 'Updated' }));
});
