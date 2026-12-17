import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, type RequestMode } from '../client.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

// `mode` is per request today. With persistence, a read restored from disk
// after a page load satisfies the default `cache-first` for up to the
// persistence `maxAge`, so an app that wants restored reads revalidated has to
// pass `mode: { staleAfter }` to every request. These tests describe a
// client-wide `requestMode` that every request uses unless it passes its own.

type Note = { __typename: 'Note'; id: string; title: string };
const NoteView = view<Note>()({ id: true, title: true });
const request = { note: { id: '1', view: NoteView } } as const;
const HOUR = 3_600_000;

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

const setup = (storage: ReturnType<typeof memoryStorage>, requestMode?: RequestMode) => {
  const fetchById = vi.fn(async (_type: string, ids: Array<string | number>) =>
    ids.map((id) => ({ __typename: 'Note', id: String(id), title: 'Saved' })),
  );
  const roots = { note: clientRoot('Note') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: createPersistence({ key: 'request-mode', online: () => false, storage }),
    // @ts-expect-error `requestMode` does not exist yet. Remove this directive once fixed.
    requestMode,
    roots,
    transport: { fetchById },
    types: [{ fields: { title: 'scalar' }, type: 'Note' }],
  });
  sessions.push(client.persistence!);
  return { client, fetchById };
};

// Saves a read, then "reloads the page" two hours later: a new client restores
// the saved read from the same storage. The default persistence `maxAge` is one
// day, so the read is still restored.
const reload = async (requestMode?: RequestMode) => {
  const tick = clock();
  const storage = memoryStorage();
  const first = setup(storage, requestMode);
  await first.client.request(request);
  await first.client.persistence!.flush();
  first.client.persistence!.dispose();
  tick(2 * HOUR);
  const next = setup(storage, requestMode);
  // Hold the network response so the test can see what renders before it.
  const response = Promise.withResolvers<Array<Note>>();
  next.fetchById.mockImplementation(() => response.promise);
  const respond = () => response.resolve([{ __typename: 'Note', id: '1', title: 'Updated' }]);
  return { ...next, respond };
};

test.fails('a client-wide { staleAfter } revalidates a restored read that passes no mode', async () => {
  const { client, fetchById, respond } = await reload({ staleAfter: HOUR });

  const pending = client.request(request);
  await pending;
  // The restored copy renders immediately while the network catches up.
  expect(client.store.read('Note:1')).toMatchObject({ title: 'Saved' });
  respond();
  await pending.revalidation;

  // Today the request falls back to `cache-first`, so the two-hour-old
  // restored read counts as fresh and the transport is never called.
  expect(fetchById).toHaveBeenCalledOnce();
  expect(client.store.read('Note:1')).toMatchObject({ title: 'Updated' });
});

test('a request that passes its own mode overrides the client-wide requestMode', async () => {
  const { client, fetchById } = await reload({ staleAfter: HOUR });

  const pending = client.request(request, { mode: 'cache-first' });
  await pending;
  await pending.revalidation;

  expect(fetchById).not.toHaveBeenCalled();
  expect(client.store.read('Note:1')).toMatchObject({ title: 'Saved' });
});

test('control: a per-request { staleAfter } revalidates a restored read today', async () => {
  const { client, fetchById, respond } = await reload();

  const pending = client.request(request, { mode: { staleAfter: HOUR } });
  await pending;
  expect(client.store.read('Note:1')).toMatchObject({ title: 'Saved' });
  respond();
  await pending.revalidation;

  expect(fetchById).toHaveBeenCalledOnce();
  expect(client.store.read('Note:1')).toMatchObject({ title: 'Updated' });
});

test('control: without a mode, a restored read counts as fresh today', async () => {
  const { client, fetchById } = await reload();

  const pending = client.request(request);
  await pending;
  await pending.revalidation;

  expect(fetchById).not.toHaveBeenCalled();
});
