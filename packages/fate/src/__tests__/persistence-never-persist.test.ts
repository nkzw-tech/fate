import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import type { TypeConfig } from '../types.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

// An app built on fate shows data from another app that it may only hold in
// memory. The server marks that data with `persist: false` (on a data view type
// or on a field), and codegen carries the marker into the generated client
// type config. These tests pass the generated config directly and check that
// a marked value never reaches persistence storage, on every path data arrives.

type Person = { __typename: 'Person'; id: string; name: string; ssn: string };
type Secret = { __typename: 'Secret'; id: string; value: string };

const NAME = 'Visible Name';
const SSN = 'memory-only-ssn';
const SECRET = 'memory-only-secret';

const person: Person = { __typename: 'Person', id: 'p1', name: NAME, ssn: SSN };
const secret: Secret = { __typename: 'Secret', id: 's1', value: SECRET };

const NameView = view<Person>()({ id: true, name: true });
const PersonView = view<Person>()({ id: true, name: true, ssn: true });
const SecretView = view<Secret>()({ id: true, value: true });

const sessions: Array<PersistenceSession> = [];
afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

// The per-type config codegen emits for `createClient`.
type GeneratedTypeConfig = Omit<TypeConfig, 'getId'>;

const roots = { person: clientRoot('Person'), secret: clientRoot('Secret') };
const mutations = {
  rename: mutation<Person, { id: string; name: string; ssn: string }, Person>('Person'),
};

// Like a server, return only the selected fields.
const pick = <T extends object>(record: T, select: Iterable<string>) => {
  const fields = new Set(['__typename', 'id', ...select]);
  return Object.fromEntries(Object.entries(record).filter(([field]) => fields.has(field))) as T;
};

const setup = (types: Array<GeneratedTypeConfig>) => {
  const storage = memoryStorage();
  let live: ((record: unknown) => void) | undefined;
  const fetchById = vi.fn(async (type: string, _ids: unknown, select: Iterable<string>) => [
    pick(type === 'Secret' ? secret : person, select),
  ]);
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({ key: 'never-persist', online: () => true, storage }),
    roots,
    transport: {
      fetchById,
      mutate: vi.fn(async (_name: string, input: any, select: ReadonlySet<string>) =>
        pick({ ...person, ...input }, select),
      ),
      subscribeById: (_type, _id, _select, _args, handlers) => {
        live = handlers.onData;
        return () => {};
      },
    },
    types,
  });
  sessions.push(client.persistence!);
  const saved = async () => {
    await client.persistence!.flush();
    return JSON.stringify(await storage.scan('', undefined, 10_000));
  };
  return { client, emit: (record: unknown) => live!(record), fetchById, saved };
};

const unmarked: Array<GeneratedTypeConfig> = [{ type: 'Person' }, { type: 'Secret' }];
// Generated from `dataView<Secret>('Secret', { persist: false })`.
const markedType: Array<GeneratedTypeConfig> = [
  { type: 'Person' },
  // @ts-expect-error Remove this directive once fixed.
  { persist: false, type: 'Secret' },
];
// Generated from `ssn: { persist: false }` in the `Person` data view.
const markedField: Array<GeneratedTypeConfig> = [
  // @ts-expect-error Remove this directive once fixed.
  { persist: { exclude: ['ssn'] }, type: 'Person' },
  { type: 'Secret' },
];

test('control: unmarked reads are saved', async () => {
  const { client, saved } = setup(unmarked);
  await client.request({ person: { id: 'p1', view: PersonView } });
  await client.request({ secret: { id: 's1', view: SecretView } });
  const storage = await saved();
  expect(storage).toContain(NAME);
  expect(storage).toContain(SSN);
  expect(storage).toContain(SECRET);
});

test.fails('a type marked never-persist is kept in memory but not saved', async () => {
  const { client, saved } = setup(markedType);
  await client.request({ person: { id: 'p1', view: NameView } });
  const { secret: ref } = await client.request({ secret: { id: 's1', view: SecretView } });
  expect((await client.readView(SecretView, ref)).data.value).toBe(SECRET);
  const storage = await saved();
  expect(storage).toContain(NAME);
  expect(storage).not.toContain(SECRET);
});

test.fails('a marked field is not saved while the rest of its record is', async () => {
  const { client, saved } = setup(markedField);
  const { person: ref } = await client.request({ person: { id: 'p1', view: PersonView } });
  expect((await client.readView(PersonView, ref)).data.ssn).toBe(SSN);
  const storage = await saved();
  expect(storage).toContain(NAME);
  expect(storage).not.toContain(SSN);
});

test.fails('a marked field fetched for a view missing it is not saved', async () => {
  const { client, fetchById, saved } = setup(markedField);
  await client.request({ person: { id: 'p1', view: NameView } });
  const ref = client.ref<Person>('Person', 'p1', PersonView);
  expect((await client.readView(PersonView, ref)).data.ssn).toBe(SSN);
  expect(fetchById).toHaveBeenLastCalledWith('Person', ['p1'], new Set(['ssn']), undefined);
  const storage = await saved();
  expect(storage).toContain(NAME);
  expect(storage).not.toContain(SSN);
});

test.fails('a marked field delivered by a live event is not saved', async () => {
  const { client, emit, saved } = setup(markedField);
  await client.request({ person: { id: 'p1', view: PersonView } });
  const dispose = client.subscribeLiveView(
    PersonView,
    client.ref<Person>('Person', 'p1', PersonView),
  );
  emit({ ...person, ssn: `${SSN}-live` });
  expect(client.store.read('Person:p1')?.ssn).toBe(`${SSN}-live`);
  const storage = await saved();
  dispose();
  expect(storage).toContain(NAME);
  expect(storage).not.toContain(`${SSN}-live`);
});

test.fails('a marked field returned by a mutation is not saved', async () => {
  const { client, saved } = setup(markedField);
  await client.request({ person: { id: 'p1', view: PersonView } });
  await client.mutations.rename({
    input: { id: 'p1', name: 'Renamed', ssn: `${SSN}-mutation` },
    persist: false,
    view: PersonView,
  });
  expect(client.store.read('Person:p1')).toMatchObject({ name: 'Renamed', ssn: `${SSN}-mutation` });
  const storage = await saved();
  expect(storage).toContain('Renamed');
  expect(storage).not.toContain(`${SSN}-mutation`);
});
