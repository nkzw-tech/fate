import { expect, test } from 'vite-plus/test';
import { z } from 'zod';
import { clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView } from '../data-view.ts';
import { createPersistence, type ClientStatePersistenceOptions } from '../persistence.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Draft = { body: string; id: string };

const maxBytes = 20_000;

/** Fills the storage budget with drafts, and returns a function that opens the app again. */
const fillStore = async () => {
  const storage = memoryStorage();
  const sessions: Array<{ dispose(): void }> = [];
  const open = ({
    maxAge,
    ...options
  }: ClientStatePersistenceOptions & { maxAge?: number } = {}) => {
    const client = createClient({
      persistence: createPersistence({
        clientState: { maxBytes, ...options },
        key: 'account:1',
        storage,
      }),
    }).registerClientSchema(
      clientSchema({
        types: {
          Draft: {
            defaults: (id) => ({ body: '', id }),
            maxAge,
            view: dataView<Draft>('Draft')({ body: true, id: true }),
          },
        },
      }),
      ({ mutation }) => ({
        remove: mutation('Draft', {
          input: z.object({ id: z.string() }),
          resolve: ({ input, store }) => {
            store.delete('Draft', input.id);
          },
        }),
        save: mutation('Draft', {
          input: z.object({ body: z.string(), id: z.string() }),
          resolve: ({ input, store }) => store.create('Draft', input),
        }),
      }),
    );
    sessions.push(client.persistence!);
    return client;
  };

  const client = open();
  const save = async () => {
    for (let id = 0; id < 1000; id++) {
      await client.mutations.save({ input: { body: 'x'.repeat(100), id: String(id) } });
    }
  };
  await expect(save()).rejects.toThrow('exceeds the storage size limit');
  client.persistence!.dispose();
  return {
    open,
    [Symbol.dispose]: () => {
      for (const session of sessions) {
        session.dispose();
      }
    },
  };
};

test('the app opens with a full store', async () => {
  using store = await fillStore();
  const client = store.open();
  await client.persistence!.ready;
  expect(client.store.read('Draft:0')).toMatchObject({ body: 'x'.repeat(100) });
});

test('the app opens with a full store after adding maxAge', async () => {
  using store = await fillStore();
  const client = store.open({ maxAge: 7 * 24 * 60 * 60 * 1000 });
  await client.persistence!.ready;
  expect(client.store.read('Draft:0')).toMatchObject({ body: 'x'.repeat(100) });
  client.persistence!.dispose();

  const reopened = store.open({ maxAge: 0 });
  await reopened.persistence!.ready;
  expect(reopened.store.read('Draft:0')).toBeUndefined();
});

test('drafts can be deleted after lowering maxBytes', async () => {
  using store = await fillStore();
  const client = store.open({ maxBytes: maxBytes / 2 });
  await client.mutations.remove({ input: { id: '0' } });
  expect(client.store.read('Draft:0')).toBeUndefined();
  await expect(client.mutations.save({ input: { body: 'new', id: 'new' } })).rejects.toThrow(
    'storage size limit',
  );
});

test('a migration that outgrows the budget leaves the original data intact', async () => {
  using store = await fillStore();
  const client = store.open({
    migrations: {
      2: (state) => state.mapRecords('Draft', (draft) => ({ ...draft, body: 'x'.repeat(200) })),
    },
    version: 2,
  });
  await expect(client.persistence!.ready).rejects.toThrow('storage size limit');
  client.persistence!.dispose();
  const reopened = store.open();
  await reopened.persistence!.ready;
  expect(reopened.store.read('Draft:0')).toMatchObject({ body: 'x'.repeat(100) });
});
