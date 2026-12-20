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
const createApp = (length: number) => {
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
        persistence: createPersistence({ key: 'account:1', storage }),
        roots,
        transport: {
          fetchById: async (_type, ids) => {
            if (offline) {
              throw new TypeError('Offline');
            }
            return ids.map((id) => ({
              __typename: 'Note',
              body: id === 'long' ? 'x'.repeat(length) : 'Short',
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

// The passing tests have the longest body that can be saved, the failing ones one character more.
for (const [length, run] of [
  [1_000_000, test],
  [1_000_001, test.fails],
] as const) {
  run(`saves other notes after reading a ${length} character note`, async () => {
    using app = createApp(length);
    const client = app.open();
    await client.request(request('long'));
    await client.request(request('short'));
    await client.persistence!.flush().catch(() => {});
    client.persistence!.dispose();

    app.goOffline();
    await expect(app.open().request(request('short'))).resolves.toBeDefined();
  });

  run(`restores saved notes after reading a ${length} character note`, async () => {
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

  run(`renames a ${length} character note with a durable mutation`, async () => {
    using app = createApp(length);
    const client = app.open();
    await client.request(request('long'));
    await client.mutations.rename({ input: { id: 'long', title: 'Renamed' } });
    expect(app.mutateDurably).toHaveBeenCalledOnce();
  });
}
