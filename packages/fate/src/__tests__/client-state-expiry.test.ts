import { afterEach, expect, test, vi } from 'vite-plus/test';
import { type ClientSchema, clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView } from '../data-view.ts';
import { createPersistence } from '../persistence.ts';
import { memoryStorage } from './persistenceStorage.ts';

const DAY = 86_400_000;

afterEach(() => {
  vi.restoreAllMocks();
});

const clock = () => {
  let now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  return (duration: number) => {
    now += duration;
  };
};

type DraftData = { body: string; id: string };
type NoteData = { id: string; text: string };

// Drafts are private, so abandoned ones should go away after a week of not
// being saved. Notes have no `maxAge` and keep today's behavior.
const schema = clientSchema({
  types: {
    Draft: {
      defaults: (id) => ({ body: '', id }),
      maxAge: 7 * DAY,
      view: dataView<DraftData>('Draft')({ body: true, id: true }),
    },
    Note: {
      defaults: (id) => ({ id, text: '' }),
      view: dataView<NoteData>('Note')({ id: true, text: true }),
    },
  },
});

// `clientSchema` infers its argument, so it accepts and ignores the unknown
// `maxAge` key above. A plain `ClientSchema` shows that the key isn't part of a
// client type yet.
export const typedSchema: ClientSchema = {
  types: {
    Draft: {
      defaults: (id) => ({ body: '', id }),
      // @ts-expect-error Remove this directive once fixed: client types have no `maxAge`.
      maxAge: 7 * DAY,
      view: dataView<DraftData>('Draft')({ body: true, id: true }),
    },
  },
};

const open = (storage: ReturnType<typeof memoryStorage>) =>
  createClient({
    persistence: createPersistence({ key: 'client-state-expiry', storage }),
  }).registerClientSchema(schema, ({ mutation }) => ({
    saveDraft: mutation('Draft', {
      input: { parse: (value: unknown) => value as DraftData },
      resolve: ({ input, store }) =>
        store.has('Draft', input.id)
          ? store.update('Draft', input.id, { body: input.body })
          : store.create('Draft', input),
    }),
    saveNote: mutation('Note', {
      input: { parse: (value: unknown) => value as NoteData },
      resolve: ({ input, store }) => store.create('Note', input),
    }),
  }));

type ExpiryClient = ReturnType<typeof open>;

const session = async (
  storage: ReturnType<typeof memoryStorage>,
  run: (client: ExpiryClient) => Promise<void>,
) => {
  const client = open(storage);
  try {
    await client.persistence!.ready;
    await run(client);
  } finally {
    client.persistence!.dispose();
  }
};

const saved = async (storage: ReturnType<typeof memoryStorage>) =>
  JSON.stringify(await storage.scan('', undefined, Number.MAX_SAFE_INTEGER));

// Saved client state never expires today: it ignores persistence `maxAge` and
// survives `clearCache()`. With `maxAge` on a client type, records of that type
// that fate last saved longer ago than `maxAge` are deleted when a client
// restores saved state.
test.fails('deletes client records older than their type’s maxAge on restore', async () => {
  const tick = clock();
  const storage = memoryStorage();
  await session(storage, async (client) => {
    await client.mutations.saveDraft({ input: { body: 'Abandoned draft', id: 'old' } });
    await client.mutations.saveNote({ input: { id: 'note', text: 'Kept note' } });
  });

  tick(2 * DAY);
  await session(storage, async (client) => {
    await client.mutations.saveDraft({ input: { body: 'Recent draft', id: 'recent' } });
  });

  tick(5 * DAY + 1);
  await session(storage, async (client) => {
    expect(client.store.read('Draft:recent')?.body).toBe('Recent draft');
    expect(client.store.read('Note:note')?.text).toBe('Kept note');
    expect(client.store.read('Draft:old')).toBeUndefined();
  });
});

// Restoring deletes expired records from storage too, so every tab sharing
// the persistence key agrees, and the space counts against
// `clientState.maxBytes` again.
test.fails('removes expired client records from storage when restoring', async () => {
  const tick = clock();
  const storage = memoryStorage();
  await session(storage, async (client) => {
    await client.mutations.saveDraft({ input: { body: 'Abandoned draft', id: 'old' } });
  });
  expect(await saved(storage)).toContain('Abandoned draft');

  tick(7 * DAY + 1);
  await session(storage, async () => {});
  expect(await saved(storage)).not.toContain('Abandoned draft');
});

// Controls: these pass today and must keep passing.
test('keeps client records of a type without maxAge regardless of age', async () => {
  const tick = clock();
  const storage = memoryStorage();
  await session(storage, async (client) => {
    await client.mutations.saveNote({ input: { id: 'note', text: 'Kept note' } });
  });

  tick(365 * DAY);
  await session(storage, async (client) => {
    expect(client.store.read('Note:note')?.text).toBe('Kept note');
  });
});

test('measures maxAge from the last time a record was saved', async () => {
  const tick = clock();
  const storage = memoryStorage();
  await session(storage, async (client) => {
    await client.mutations.saveDraft({ input: { body: 'First', id: 'draft' } });
  });

  tick(6 * DAY);
  await session(storage, async (client) => {
    await client.mutations.saveDraft({ input: { body: 'Edited', id: 'draft' } });
  });

  tick(6 * DAY);
  await session(storage, async (client) => {
    expect(client.store.read('Draft:draft')?.body).toBe('Edited');
  });
});
