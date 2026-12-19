import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Note = { __typename: 'Note'; body: string; id: string; title: string };
type NoteInput = { id: string; title: string };

const NoteView = view<Note>()({ id: true, title: true });
const NoteBodyView = view<Note>()({ body: true, id: true });
const serverNote: Note = { __typename: 'Note', body: 'Body', id: '1', title: 'Server' };
const openError = 'Internal error opening backing store for indexedDB.open.';
const sessions: Array<PersistenceSession> = [];

afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const failToOpen = async () => {
  throw new Error(openError);
};

/** What IndexedDB does when the browser cannot open the database: every operation rejects. */
const unavailableStorage = (): PersistenceStorage => ({
  ...memoryStorage(),
  read: failToOpen,
  scan: failToOpen,
  writeBatch: failToOpen,
});

const setup = () => {
  const fetchById = vi.fn(async () => [serverNote]);
  const save = async (_name: string, input: NoteInput): Promise<any> => ({
    ...serverNote,
    ...input,
  });
  const mutate = vi.fn(save);
  const mutateDurably = vi.fn(save);
  const mutations = { edit: mutation<Note, NoteInput, Note>('Note') };
  const roots = { note: clientRoot('Note') };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: 'account:1',
      online: () => true,
      storage: unavailableStorage(),
    }),
    roots,
    transport: { fetchById, mutate, mutateDurably },
    types: [{ fields: { body: 'scalar', title: 'scalar' }, type: 'Note' }],
  });
  const session = client.persistence!;
  sessions.push(session);
  return { client, fetchById, mutate, mutateDurably, session };
};

/** Fail instead of hanging if the client keeps waiting for the storage. */
const bounded = <T>(work: PromiseLike<T>): Promise<T> =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Still pending after a second.')), 1000);
    }),
  ]);

test.fails('a request reads from the network when the storage cannot open', async () => {
  const { client, fetchById } = setup();
  const { note } = await bounded(client.request({ note: { id: '1', view: NoteView } }));

  expect(fetchById).toHaveBeenCalledOnce();
  expect((await bounded(client.readView(NoteView, note))).data.title).toBe('Server');
});

test.fails('a view fetches its missing fields when the storage cannot open', async () => {
  const { client, fetchById, session } = setup();
  await expect(bounded(session.ready)).rejects.toThrow(openError);
  client.write('Note', { id: '1', title: 'In memory' }, new Set(['id', 'title']));
  const ref = client.ref('Note', '1', NoteBodyView);

  expect((await bounded(client.readView(NoteBodyView, ref))).data.body).toBe('Body');
  expect(fetchById).toHaveBeenCalledOnce();
});

test.fails('a view reads data already in memory when the storage cannot open', async () => {
  const { client, fetchById, session } = setup();
  await expect(bounded(session.ready)).rejects.toThrow(openError);
  client.write('Note', { id: '1', title: 'In memory' }, new Set(['id', 'title']));
  const ref = client.ref('Note', '1', NoteView);

  expect((await bounded(client.readView(NoteView, ref))).data.title).toBe('In memory');
  expect(fetchById).not.toHaveBeenCalled();
});

test.fails('an immediate mutation is sent when the storage cannot open', async () => {
  const { client, mutate, mutateDurably } = setup();
  const { result } = await bounded(
    client.mutations.edit({ input: { id: '1', title: 'Edited' }, persist: false }),
  );

  expect(result?.title).toBe('Edited');
  expect(mutate).toHaveBeenCalledOnce();
  expect(mutateDurably).not.toHaveBeenCalled();
});

test('a queued mutation rejects without being sent when the storage cannot open', async () => {
  const { client, mutate, mutateDurably } = setup();
  const edit = client.mutations.edit({ input: { id: '1', title: 'Edited' } });

  await expect(bounded(edit)).rejects.toThrow(openError);
  await expect(bounded(edit.locallyPersisted)).rejects.toThrow(openError);
  expect(mutate).not.toHaveBeenCalled();
  expect(mutateDurably).not.toHaveBeenCalled();
});

test('the session reports that the storage cannot open', async () => {
  const { session } = setup();

  await expect(bounded(session.ready)).rejects.toThrow(openError);
  expect(session.getSnapshot()).toMatchObject({
    error: { message: openError },
    mutations: [],
    status: 'error',
  });
});
