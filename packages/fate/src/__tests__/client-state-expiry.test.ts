import { afterEach, expect, onTestFinished, test, vi } from 'vite-plus/test';
import { clientSchema, type ClientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView, list } from '../data-view.ts';
import { createPersistence, type ClientStatePersistenceOptions } from '../persistence.ts';
import { getListKey } from '../store.ts';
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
} satisfies ClientSchema);

const open = (
  storage: ReturnType<typeof memoryStorage>,
  clientState?: ClientStatePersistenceOptions,
  maxAge: number | null = schema.types.Draft.maxAge,
) =>
  createClient({
    persistence: createPersistence({ clientState, key: 'client-state-expiry', storage }),
  }).registerClientSchema(
    { types: { ...schema.types, Draft: { ...schema.types.Draft, maxAge: maxAge ?? undefined } } },
    ({ mutation }) => ({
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
    }),
  );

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

test('deletes client records older than their type’s maxAge on restore', async () => {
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

test('removes expired client records from storage when restoring', async () => {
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

test('existing entries get one lifetime on opt-in, including across migrations', async () => {
  const tick = clock();
  const storage = memoryStorage();
  const original = open(storage, undefined, null);
  await original.mutations.saveDraft({ input: { body: 'Old format', id: '1' } });
  original.persistence!.dispose();
  expect(await saved(storage)).not.toContain('savedAt');
  tick(100 * DAY);
  await session(storage, async (client) => {
    expect(client.store.read('Draft:1')?.body).toBe('Old format');
  });
  tick(6 * DAY);
  const options = { migrations: { 2: () => {} }, version: 2 };
  const migrated = open(storage, options);
  await migrated.persistence!.ready;
  expect(migrated.store.read('Draft:1')?.body).toBe('Old format');
  await migrated.mutations.saveDraft({ input: { body: 'Transient', id: '1' }, persist: false });
  migrated.persistence!.dispose();
  tick(DAY);
  const restored = open(storage, options);
  onTestFinished(() => restored.persistence!.dispose());
  await restored.persistence!.ready;
  expect(restored.store.read('Draft:1')).toBeUndefined();
});

test('prunes relationships in every tab without renewing their owner and resets fixed roots', async () => {
  const tick = clock();
  const storage = memoryStorage();
  const draft = schema.types.Draft;
  const board = dataView<{
    drafts: Array<DraftData>;
    id: string;
    pinned: DraftData | null;
    title: string;
  }>('Board')({
    drafts: list(draft.view),
    id: true,
    pinned: draft.view,
    title: true,
  });
  const make = () => {
    const client = createClient({
      persistence: createPersistence({ key: 'board', storage }),
    }).registerClientSchema(
      {
        roots: { board: { id: 'main', type: 'Board' } },
        types: {
          Board: {
            defaults: (id) => ({ drafts: [], id, pinned: null, title: 'Home' }),
            maxAge: 10 * DAY,
            view: board,
          },
          Draft: draft,
        },
      },
      ({ mutation }) => ({
        edit: mutation('Draft', {
          resolve: ({ store }) => store.update('Draft', 'new', { body: 'Edited' }),
        }),
        setup: mutation('Board', {
          resolve: ({ store }) => {
            const older = { body: 'Old', id: 'old' };
            return store.update('Board', 'main', {
              drafts: [older, { body: 'New', id: 'new' }],
              pinned: older,
              title: 'Saved',
            });
          },
        }),
      }),
    );
    onTestFinished(() => client.persistence!.dispose());
    return client;
  };
  const active = make();
  await active.mutations.setup();
  tick(5 * DAY);
  await active.mutations.edit();
  tick(2 * DAY);
  const second = make();
  await second.persistence!.ready;
  await vi.waitFor(() => expect(active.store.read('Draft:old')).toBeUndefined());
  const listKey = getListKey('Board:main', 'drafts');
  for (const client of [active, second]) {
    expect(client.store.read('Board:main')).toMatchObject({
      drafts: [{}],
      pinned: null,
      title: 'Saved',
    });
    expect(client.store.getList(listKey)).toEqual(['Draft:new']);
    expect(client.store.read('Draft:new')?.body).toBe('Edited');
  }
  tick(3 * DAY);
  const third = make();
  await third.persistence!.ready;
  await vi.waitFor(() => expect(active.store.read('Board:main')?.title).toBe('Home'));
  for (const client of [active, second, third]) {
    expect(client.store.read('Board:main')).toMatchObject({
      drafts: [],
      pinned: null,
      title: 'Home',
    });
    expect(client.store.read('Draft:new')?.body).toBe('Edited');
  }
  expect(await saved(storage)).not.toContain('Saved');
});

test('cleanup is atomic, reclaims the size budget and never evicts a fresh record', async () => {
  const storage = memoryStorage();
  const tick = clock();
  const options = { maxBytes: 1700 };
  const original = open(storage, options);
  const input = { body: 'x'.repeat(1000), id: 'old' };
  await original.mutations.saveDraft({ input });
  const next = { input: { ...input, id: 'new' } };
  await expect(original.mutations.saveDraft(next)).rejects.toThrow('storage size limit');
  original.persistence!.dispose();
  tick(7 * DAY);
  const write = storage.writeBatch;
  storage.writeBatch = async (entries) => {
    if (entries.some(([key]) => key.includes('client-state-v2'))) {
      throw new Error('Disk error');
    }
    await write(entries);
  };
  const failed = open(storage, options);
  await expect(failed.persistence!.ready).rejects.toThrow('Disk error');
  failed.persistence!.dispose();
  expect(await saved(storage)).toContain(input.body);
  storage.writeBatch = write;
  const restored = open(storage, options);
  onTestFinished(() => restored.persistence!.dispose());
  await restored.mutations.saveDraft(next);
  expect(restored.store.read('Draft:new')?.body).toBe(input.body);
  expect(restored.store.read('Draft:old')).toBeUndefined();
});

test('only client types accept non-negative integer lifetimes', () => {
  for (const maxAge of [-1, 0.5, Number.NaN, Infinity]) {
    expect(() =>
      createClient().registerClientSchema({ types: { Draft: { ...schema.types.Draft, maxAge } } }),
    ).toThrow(/maxAge/);
  }
  expect(() =>
    createClient({ types: [{ type: 'Draft' }] }).registerClientSchema({
      // @ts-expect-error Client fields on a server entity cannot expire independently.
      typeExtensions: { Draft: schema.types.Draft },
    }),
  ).toThrow(/client-owned/);
});

test('expiry drops orphaned server references and keeps shared ones', async () => {
  const tick = clock();
  const storage = memoryStorage();
  const person = dataView<{ id: string }>('Person')({ id: true });
  const selection = dataView<{ id: string; people: Array<{ id: string }> }>('Selection')({
    id: true,
    people: list(person),
  });
  const make = () => {
    const client = createClient({
      persistence: createPersistence({ key: 'selection', storage }),
      types: [{ type: 'Person' }],
    }).registerClientSchema(
      {
        types: {
          Selection: { defaults: (id) => ({ id, people: [] }), maxAge: DAY, view: selection },
        },
      },
      ({ mutation }) => ({
        choose: mutation('Selection', {
          input: { parse: String },
          resolve: ({ input, store }) =>
            store.create('Selection', {
              id: input,
              people: [{ id: input }, { id: 'shared' }],
            }),
        }),
      }),
    );
    onTestFinished(() => client.persistence!.dispose());
    return client;
  };
  const client = make();
  await client.mutations.choose({ input: 'old' });
  tick(DAY / 2);
  await client.mutations.choose({ input: 'fresh' });
  const reference = (id: string) =>
    storage.read(`["selection","client-state-v2"]:["references","Person:${id}"]`);
  expect(await reference('old')).toBeDefined();
  tick(DAY / 2);
  await make().persistence!.ready;
  expect(await reference('old')).toBeUndefined();
  expect(await reference('fresh')).toBeDefined();
  expect(await reference('shared')).toBeDefined();
});

test('a zero lifetime applies at startup, not on a write or a tab notification', async () => {
  const storage = memoryStorage();
  const make = () => {
    const client = open(storage, undefined, 0);
    onTestFinished(() => client.persistence!.dispose());
    return client;
  };
  const first = make();
  const second = make();
  await Promise.all([first.persistence!.ready, second.persistence!.ready]);
  await first.mutations.saveDraft({ input: { body: 'Temporary', id: '1' } });
  await second.mutations.saveNote({ input: { id: '2', text: 'Keep' } });
  expect(second.store.read('Draft:1')?.body).toBe('Temporary');
  const third = make();
  await third.persistence!.ready;
  expect(third.store.read('Draft:1')).toBeUndefined();
});
