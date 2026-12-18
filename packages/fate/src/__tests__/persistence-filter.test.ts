import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Person = { __typename: 'Person'; id: string; name: string; secret: Secret; ssn: string };
type Secret = { __typename: 'Secret'; id: string; value: string };

const NAME = 'Visible Name';
const SSN = 'memory-only-ssn';
const SECRET = 'memory-only-secret';

const secret: Secret = { __typename: 'Secret', id: 's1', value: SECRET };

const person: Person = { __typename: 'Person', id: 'p1', name: NAME, secret, ssn: SSN };
const NameView = view<Person>()({ id: true, name: true });
const PersonView = view<Person>()({ id: true, name: true, ssn: true });
const LinkedView = view<Person>()({ id: true, name: true, secret: { value: true } });
const SecretView = view<Secret>()({ id: true, value: true });

const sessions: Array<PersistenceSession> = [];
afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const roots = { person: clientRoot('Person'), secret: clientRoot('Secret') };
const onlyPerson = (type: string) => type === 'Person';
const mutations = {
  rename: mutation<Person, { id: string; name: string; ssn: string }, Person>('Person'),
};

// Like a server, return only the selected fields.
const pick = <T extends object>(record: T, select: Iterable<string>) => {
  const fields = new Set(['__typename', 'id', ...[...select].map((path) => path.split('.')[0])]);
  return Object.fromEntries(Object.entries(record).filter(([field]) => fields.has(field))) as T;
};

const mutate = async (_name: string, input: any, select: ReadonlySet<string>) =>
  pick({ ...person, ...input }, select);

const setup = (
  filter?: (type: string) => boolean,
  storage = memoryStorage(),
  maxBytes?: number,
) => {
  let live: ((record: unknown) => void) | undefined;
  const fetchById = vi.fn(async (type: string, _ids: unknown, select: Iterable<string>) => [
    pick(type === 'Secret' ? secret : person, select),
  ]);
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      filter,
      key: 'filter',
      maxBytes,
      online: () => true,
      storage,
    }),
    roots,
    transport: {
      fetchById,
      fetchQuery: async (name) => (name === 'secret' ? null : person),
      mutate,
      mutateDurably: mutate,
      subscribeById: (_type, _id, _select, _args, handlers) => {
        live = handlers.onData;
        return () => {};
      },
    },
    types: [{ fields: { secret: { type: 'Secret' } }, type: 'Person' }, { type: 'Secret' }],
  });
  sessions.push(client.persistence!);
  const saved = async () => {
    await client.persistence!.flush();
    return JSON.stringify(await storage.scan('', undefined, 10_000));
  };
  return { client, emit: (record: unknown) => live!(record), fetchById, saved };
};

test('control: all types are saved by default', async () => {
  const { client, saved } = setup();
  await client.request({ person: { id: 'p1', view: PersonView } });
  await client.request({ secret: { id: 's1', view: SecretView } });
  const storage = await saved();
  expect(storage).toContain(NAME);
  expect(storage).toContain(SSN);
  expect(storage).toContain(SECRET);
});

test('an excluded type is kept in memory but not saved', async () => {
  const { client, saved } = setup((type) => type !== 'Secret');
  const { secret: ref } = await client.request({
    person: { id: 'p1', view: NameView },
    secret: { id: 's1', view: SecretView },
  });
  expect((await client.readView(SecretView, ref)).data.value).toBe(SECRET);
  const storage = await saved();
  expect(storage).toContain(NAME);
  expect(storage).not.toContain(SECRET);
});

test('an excluded record fetched for a view missing it is not saved', async () => {
  const { client, fetchById, saved } = setup((type) => type === 'Secret');
  await client.request({ person: { id: 'p1', view: NameView } });
  const ref = client.ref<Person>('Person', 'p1', PersonView);
  expect((await client.readView(PersonView, ref)).data.ssn).toBe(SSN);
  expect(fetchById).toHaveBeenLastCalledWith('Person', ['p1'], new Set(['ssn']), undefined);
  const storage = await saved();
  expect(storage).not.toContain(NAME);
  expect(storage).not.toContain(SSN);
});

test('an excluded record delivered by a live event is not saved', async () => {
  const { client, emit, saved } = setup((type) => type === 'Secret');
  await client.request({ person: { id: 'p1', view: PersonView } });
  const dispose = client.subscribeLiveView(
    PersonView,
    client.ref<Person>('Person', 'p1', PersonView),
  );
  emit({ ...person, ssn: `${SSN}-live` });
  expect(client.store.read('Person:p1')?.ssn).toBe(`${SSN}-live`);
  const storage = await saved();
  dispose();
  expect(storage).not.toContain(NAME);
  expect(storage).not.toContain(`${SSN}-live`);
});

test('an excluded record returned by a mutation is not saved', async () => {
  const { client, saved } = setup((type) => type === 'Secret');
  await client.request({ person: { id: 'p1', view: PersonView } });
  await client.mutations.rename({
    input: { id: 'p1', name: 'Renamed', ssn: `${SSN}-mutation` },
    persist: false,
    view: PersonView,
  });
  expect(client.store.read('Person:p1')).toMatchObject({ name: 'Renamed', ssn: `${SSN}-mutation` });
  const storage = await saved();
  expect(storage).not.toContain('Renamed');
  expect(storage).not.toContain(`${SSN}-mutation`);
});

test('an allowed parent is saved but reading an excluded child after reload is a miss', async () => {
  const storage = memoryStorage();
  const filter = vi.fn(onlyPerson);
  const first = setup(filter, storage);
  const request = { person: { id: 'p1', view: LinkedView } };
  await first.client.request(request);
  const saved = await first.saved();
  expect(saved).toContain(NAME);
  expect(saved).not.toContain(SECRET);
  expect(filter).toHaveBeenCalledTimes(2);
  first.client.persistence!.dispose();
  const next = setup(filter, storage);
  await next.client.request({ person: { id: 'p1', view: NameView } }, { mode: 'cache-first' });
  expect(next.fetchById).not.toHaveBeenCalled();
  await next.client.request(request, { mode: 'cache-first' });
  expect(next.fetchById).toHaveBeenCalledOnce();
});

test('rewriting a mixed request skips removed memory-only types', async () => {
  const storage = memoryStorage();
  const first = setup(onlyPerson, storage);
  await first.client.request({
    person: { id: 'p1', view: NameView },
    secret: { id: 's1', view: SecretView },
  });
  expect(await first.saved()).toContain(NAME);

  const next = createClient({
    hydrationScope: first.client.dehydrate().scope,
    persistence: createPersistence({ filter: onlyPerson, key: 'filter', storage }),
    roots: { person: clientRoot('Person') },
    types: [{ type: 'Person' }, { type: 'Preview' }],
  });
  sessions.push(next.persistence!);
  await next.request({ person: { id: 'p1', view: NameView } }, { mode: 'cache-first' });
  expect(next.store.read('Person:p1')?.name).toBe(NAME);
  next.deleteRecord('Person', 'p1');
  await next.persistence!.flush();
  expect(await first.saved()).not.toContain(NAME);
});

test.each([
  [undefined, undefined],
  [undefined, 1],
  [(type: string) => type === 'Secret', undefined],
] as const)(
  'changing the filter removes old data and prevents stale writes (filter %s, budget %s)',
  async (filter, maxBytes) => {
    const storage = memoryStorage();
    const old = setup(filter, storage);
    const request = { secret: { id: 's1', view: SecretView } };
    await old.client.request(request);
    expect(await old.saved()).toContain(SECRET);
    const next = setup(filter ? () => false : (type) => type !== 'Secret', storage, maxBytes);
    await next.client.persistence!.ready;
    expect(await next.saved()).not.toContain(SECRET);
    await old.client.persistence!.clearCache();
    await old.client.request(request, { mode: 'network-only' });
    expect(await old.saved()).not.toContain(SECRET);
  },
);

test('durable mutations keep excluded children out of recovery data and confirmation writes', async () => {
  const storage = memoryStorage();
  const writes = vi.spyOn(storage, 'writeBatch');
  const { client, saved } = setup((type) => type !== 'Secret', storage);
  await client.request({ person: { id: 'p1', view: LinkedView } });
  await saved();
  writes.mockClear();
  const { result } = await client.mutations.rename({
    input: { id: 'p1', name: 'Updated', ssn: SSN },
    view: LinkedView,
  });
  expect(result?.secret.value).toBe(SECRET);
  expect(await saved()).toContain('Updated');
  expect(JSON.stringify(writes.mock.calls)).not.toContain(SECRET);
});

test('a mixed request can shorten the lifetime of its saved parent', async () => {
  const storage = memoryStorage();
  const { client, saved } = setup((type) => type === 'Person', storage);
  const request = { person: { id: 'p1', view: LinkedView } };
  await client.request(request, { persist: { maxAge: 60_000 } });
  await saved();
  await client.request(request, { mode: 'cache-first', persist: { maxAge: 1000 } });
  expect(await saved()).toContain('"maxAge":1000');
});

test('raw entity selections cannot save nested excluded data', async () => {
  const { client, saved } = setup((type) => type !== 'Secret');
  await client.request({ person: { value: { secret: { value: true } } } });
  expect(await saved()).not.toContain(SECRET);
});

test('a null query for an excluded type leaves no saved root', async () => {
  const { client, saved } = setup((type) => type !== 'Secret');
  await client.request({ secret: { view: SecretView } });
  expect(await saved()).not.toContain('node:q:');
});
