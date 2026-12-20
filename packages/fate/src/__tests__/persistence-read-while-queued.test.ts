import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { defer } from '../defer.ts';
import { mutation } from '../mutation.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { FateRequestError } from '../protocol.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Note = { __typename: 'Note'; body: string; id: string; title: string };
type NoteInput = { id: string; title: string };

const TitleView = view<Note>()({ id: true, title: true });
const BodyView = view<Note>()({ body: true, id: true });
const DeferredBodyView = view<Note>()({ body: defer(true), id: true });

const editedId = '1';
const otherId = '2';
const sessions: Array<PersistenceSession> = [];

afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const setup = async ({
  mutate = async () => {
    throw new FateRequestError('INTERNAL_ERROR', 'Cannot save right now.');
  },
  offline = false,
  storage = memoryStorage(),
}: {
  /** The server refuses to save anything for now by default, but still answers reads. */
  mutate?: () => Promise<any>;
  offline?: boolean;
  storage?: PersistenceStorage;
} = {}) => {
  const fetchById = vi.fn(async (_type: string, ids: Array<string | number>) => {
    if (offline) {
      throw new TypeError('Failed to fetch');
    }
    return ids.map((id) => ({ __typename: 'Note', body: `Body ${id}`, id, title: `Title ${id}` }));
  });
  const mutateDurably = vi.fn(mutate);
  const mutations = { save: mutation<Note, NoteInput, Note>('Note') };
  const roots = { note: clientRoot<Note, 'Note'>('Note') };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: 'account:1',
      online: () => !offline,
      retryDelay: 5,
      storage,
    }),
    roots,
    transport: { fetchById, mutateDurably },
    types: [{ fields: { body: 'scalar', title: 'scalar' }, type: 'Note' }],
  });
  const session = client.persistence!;
  sessions.push(session);
  await session.ready;

  return {
    client,
    /** Load only the title, then queue an edit of it that can't be delivered. */
    editTitle: async () => {
      for (const id of [editedId, otherId]) {
        await client.request({ note: { id, view: TitleView } });
      }
      const pending = client.mutations.save({
        input: { id: editedId, title: 'Edited' },
        optimistic: { title: 'Edited' },
      });
      void pending.catch(() => {});
      await pending.locallyPersisted;
      if (!offline) {
        await vi.waitFor(() => expect(mutateDurably.mock.calls.length).toBeGreaterThan(1));
      }
    },
    fetchById,
    session,
  };
};

type NoteClient = Awaited<ReturnType<typeof setup>>['client'];

const waiting = 'still waiting';
const orWaiting = <T>(read: PromiseLike<T>) =>
  Promise.race([read, new Promise<typeof waiting>((resolve) => setTimeout(resolve, 500, waiting))]);

/** The read behind `useView`. */
const readBody = async (client: NoteClient, id: string) =>
  (await client.readView(BodyView, client.ref<Note>('Note', id, BodyView))).data.body;

/** The read behind `useView` with a deferred ref. */
const readDeferredBody = async (client: NoteClient, id: string) => {
  const ref = client.ref<Note>('Note', id, DeferredBodyView);
  const { data } = await client.readView(DeferredBodyView, ref);
  return (await client.readDeferred(data.body)).data;
};

const reads = [
  ['a view', readBody],
  ['a deferred field', readDeferredBody],
] as const;

test.each(reads)(
  '%s loads another field of a record whose edit is still queued',
  async (_name, read) => {
    const { client, editTitle } = await setup();
    await editTitle();
    expect(await orWaiting(read(client, editedId))).toBe('Body 1');
    expect(client.store.read('Note:1')).toMatchObject({ body: 'Body 1', title: 'Edited' });
  },
);

test.each(reads)(
  '%s loads fields of other records while an edit is queued',
  async (_name, read) => {
    const { client, editTitle } = await setup();
    await editTitle();
    expect(await orWaiting(read(client, otherId))).toBe('Body 2');
  },
);

test('a request loads another field of a record whose edit is still queued', async () => {
  const { client, editTitle } = await setup();
  await editTitle();
  const request = client.request({ note: { id: editedId, view: BodyView } });
  expect(await orWaiting(request)).not.toBe(waiting);
  expect(client.store.read('Note:1')).toMatchObject({ body: 'Body 1', title: 'Edited' });
});

const reopenOffline = async () => {
  const storage = memoryStorage();
  const { client, session } = await setup({ storage });
  for (const id of [editedId, otherId]) {
    await client.request({ note: { id, view: TitleView } });
    await client.request({ note: { id, view: BodyView } });
  }
  await session.flush();
  session.dispose();
  return setup({ offline: true, storage });
};

test('a view reads a saved field offline after the record was edited', async () => {
  const { client, editTitle } = await reopenOffline();
  await editTitle();
  expect(await orWaiting(readBody(client, editedId))).toBe('Body 1');
});

test('a view reads a saved field offline from a record that was not edited', async () => {
  const { client, editTitle } = await reopenOffline();
  await editTitle();
  expect(await orWaiting(readBody(client, otherId))).toBe('Body 2');
});

// The server doesn't know this record yet, so there is nothing to fetch until it is saved.
test.each([
  ['a view', readBody, 'optimistic:3'],
  ['a deferred field', readDeferredBody, '3'],
] as const)('%s waits for a new record to be confirmed', async (_name, read, id) => {
  const saved = Promise.withResolvers<unknown>();
  const { client, fetchById } = await setup({ mutate: () => saved.promise });
  const pending = client.mutations.save({
    input: { id: '3', title: 'New' },
    optimistic: { id, title: 'New' },
    view: TitleView,
  });
  await pending.locallyPersisted;

  const body = read(client, id);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(fetchById).not.toHaveBeenCalled();

  saved.resolve({ __typename: 'Note', id: '3', title: 'New' });
  expect(await orWaiting(body)).toBe('Body 3');
  expect(fetchById.mock.calls.map(([, ids]) => ids)).toEqual([['3']]);
});

test.each(reads)(
  '%s resumes after creation even when the next edit is still queued',
  async (_name, read) => {
    const created = Promise.withResolvers<unknown>();
    const edited = Promise.withResolvers<unknown>();
    const mutate = vi.fn().mockReturnValueOnce(created.promise).mockReturnValue(edited.promise);
    const { client, fetchById } = await setup({ mutate });
    const save = (title: string) =>
      client.mutations.save({
        input: { id: '3', title },
        optimistic: { id: '3', title },
        view: TitleView,
      });
    const first = save('New');
    await first.locallyPersisted;
    const second = save('Edit');
    await second.locallyPersisted;
    const body = read(client, '3');
    expect(fetchById).not.toHaveBeenCalled();
    created.resolve({ __typename: 'Note', id: '3', title: 'New' });
    await first;
    try {
      expect(await orWaiting(body)).toBe('Body 3');
      expect(client.store.read('Note:3')).toMatchObject({ body: 'Body 3', title: 'Edit' });
    } finally {
      edited.resolve({ __typename: 'Note', id: '3', title: 'Edit' });
      await second;
    }
  },
);
