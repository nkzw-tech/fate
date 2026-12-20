import { expect, test } from 'vite-plus/test';
import { z } from 'zod';
import { clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView } from '../data-view.ts';
import { createPersistence } from '../persistence.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Draft = { body: string; id: string };

const maxBytes = 20_000;

/** Fills the storage budget with drafts, and returns a function that opens the app again. */
const fillStore = async () => {
  const storage = memoryStorage();
  const sessions: Array<{ dispose(): void }> = [];
  const open = (options: { maxAge?: number; maxBytes?: number } = {}) => {
    const client = createClient({
      persistence: createPersistence({
        clientState: { maxBytes: options.maxBytes ?? maxBytes },
        key: 'account:1',
        storage,
      }),
    }).registerClientSchema(
      clientSchema({
        types: {
          Draft: {
            defaults: (id) => ({ body: '', id }),
            maxAge: options.maxAge,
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

test.fails('the app opens with a full store after adding maxAge', async () => {
  using store = await fillStore();
  const client = store.open({ maxAge: 7 * 24 * 60 * 60 * 1000 });
  await client.persistence!.ready;
  expect(client.store.read('Draft:0')).toMatchObject({ body: 'x'.repeat(100) });
});

test.fails('drafts can be deleted after lowering maxBytes', async () => {
  using store = await fillStore();
  const client = store.open({ maxBytes: maxBytes / 2 });
  await client.mutations.remove({ input: { id: '0' } });
  expect(client.store.read('Draft:0')).toBeUndefined();
});
