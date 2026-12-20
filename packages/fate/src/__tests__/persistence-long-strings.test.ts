import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Note = { __typename: 'Note'; body: string; id: string; title: string };

const roots = { note: clientRoot('Note') };
const mutations = { rename: mutation<Note, { id: string; title: string }, Note>('Note') };
const NoteView = view<Note>()({ body: true, id: true, title: true });
const request = (id: string) => ({ note: { id, view: NoteView } });

/** Opens an app where the note `long` has a body of the given length, such as an inline image. */
const createApp = (length: number, maxBytes?: number) => {
  const storage = memoryStorage();
  const sessions: Array<{ dispose(): void }> = [];
  let offline = false;
  const mutateDurably = vi.fn(async (_name: string, input: any): Promise<any> => ({
    ...input,
    __typename: 'Note',
  }));
  return {
    goOffline: () => {
      offline = true;
    },
    mutateDurably,
    open: () => {
      const client = createClient<[typeof roots, typeof mutations]>({
        mutations,
        persistence: createPersistence({
          key: 'account:1',
          maxBytes,
          online: () => !offline,
          storage,
        }),
        roots,
        transport: {
          fetchById: async (_type, ids) => {
            if (offline) {
              throw new TypeError('Offline');
            }
            return ids.map((id) => ({
              __typename: 'Note',
              body:
                id === 'unsupported'
                  ? new URL('https://example.com')
                  : id === 'long'
                    ? 'x'.repeat(length)
                    : 'Short',
              id: String(id),
              title: 'Title',
            }));
          },
          mutateDurably,
        },
        types: [{ fields: { body: 'scalar', title: 'scalar' }, type: 'Note' }],
      });
      sessions.push(client.persistence!);
      return client;
    },
    [Symbol.dispose]: () => {
      for (const session of sessions) {
        session.dispose();
      }
    },
  };
};

for (const length of [1_000_000, 1_000_001]) {
  test(`saves other notes after reading a ${length} character note`, async () => {
    using app = createApp(length);
    const client = app.open();
    await client.request(request('long'));
    await client.request(request('short'));
    await client.persistence!.flush();
    client.persistence!.dispose();

    app.goOffline();
    const restored = app.open();
    await restored.request(request('short'));
    await restored.request(request('long'));
    expect(restored.store.read('Note:long')?.body).toHaveLength(length);
  });

  test(`restores saved notes after reading a ${length} character note`, async () => {
    using app = createApp(length);
    const before = app.open();
    await before.request(request('short'));
    await before.persistence!.flush();
    before.persistence!.dispose();

    const client = app.open();
    await client.request(request('long'));
    app.goOffline();
    await expect(client.request(request('short'))).resolves.toBeDefined();
  });

  test(`renames a ${length} character note with a durable mutation`, async () => {
    using app = createApp(length);
    const client = app.open();
    await client.request(request('long'));
    await client.mutations.rename({ input: { id: 'long', title: 'Renamed' } });
    expect(app.mutateDurably).toHaveBeenCalledOnce();
  });
}

test('a value that cannot be encoded does not block unrelated requests', async () => {
  using app = createApp(5);
  const client = app.open();
  await client.request(request('unsupported'));
  await client.request(request('short'));
  await client.persistence!.flush();
  client.persistence!.dispose();
  app.goOffline();
  const restored = app.open();
  await restored.request(request('short'));
  await expect(restored.request(request('unsupported'))).rejects.toThrow('Offline');
});

test.each([new URL('https://example.com'), 'x'.repeat(13_000), 'x'.repeat(30_000)])(
  'an uncacheable update drops the old value and preserves unrelated requests %#',
  async (body) => {
    using app = createApp(5, 15_000);
    const client = app.open();
    await client.request(request('short'));
    await client.request(request('long'));
    await client.persistence!.flush();
    const title = { note: { id: 'long', view: view<Note>()({ id: true, title: true }) } };
    await client.request(title);
    await client.persistence!.flush();
    client.write('Note', { body, id: 'long' }, new Set(['id', 'body']));
    await client.persistence!.flush();
    client.persistence!.dispose();
    app.goOffline();
    const restored = app.open();
    await restored.request(request('short'));
    await restored.request(title);
    await expect(restored.request(request('long'))).rejects.toThrow('Offline');
  },
);

test('long strings survive a durable write without changing hydration limits', async () => {
  using app = createApp(1_000_001);
  const client = app.open();
  const title = 'x'.repeat(1_000_001);
  await client.request(request('long'));
  expect(() => client.dehydrate()).toThrow('Maximum string length');
  await client.mutations.rename({ input: { id: 'long', title } });
  await client.persistence!.flush();
  client.persistence!.dispose();
  app.goOffline();
  const restored = app.open();
  await restored.request(request('long'));
  expect(restored.store.read('Note:long')?.title).toBe(title);
});

test('an unsupported update under a queued edit keeps its previous rollback data', async () => {
  using app = createApp(5);
  const client = app.open();
  await client.request(request('long'));
  await client.request(request('short'));
  await client.persistence!.flush();
  app.goOffline();
  const pending = client.mutations.rename({
    input: { id: 'long', title: 'Edited' },
    optimistic: { title: 'Edited' },
  });
  void pending.catch(() => {});
  await pending.locallyPersisted;
  client.write('Note', { body: new URL('https://example.com'), id: 'long' }, new Set(['body']));
  client.write('Note', { id: 'short', title: 'Updated' }, new Set(['title']));
  await client.persistence!.flush();
  client.persistence!.dispose();
  const restored = app.open();
  await restored.request(request('short'));
  expect(restored.store.read('Note:short')?.title).toBe('Updated');
  expect(restored.store.read('Note:long')?.title).toBe('Edited');
  const [edit] = restored.persistence!.getSnapshot().mutations;
  await restored.persistence!.discard(edit.id);
  expect(restored.store.read('Note:long')).toMatchObject({ body: 'xxxxx', title: 'Title' });
});
