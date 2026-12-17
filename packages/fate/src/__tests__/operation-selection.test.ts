import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';

type Profile = { __typename: 'Profile'; id: string; name: string };
const ProfileView = view<Profile>()({ id: true, name: true });
const ada = { __typename: 'Profile', id: '1', name: 'Ada' };

const mutations = { edit: mutation<Profile, { id: string }, Profile>('Profile') };
const roots = {
  people: clientRoot<{ items: Array<{ node: Profile }> }, 'Profile'>('Profile'),
  person: clientRoot<Profile, 'Profile'>('Profile'),
  viewer: clientRoot<Profile, 'Profile'>('Profile'),
};

const setup = (fetchById: () => Promise<Array<unknown>> = async () => [ada]) => {
  const transport = {
    fetchById: vi.fn(fetchById),
    fetchList: vi.fn(async () => ({
      items: [{ cursor: 'a', node: ada }],
      pagination: { hasNext: false, hasPrevious: false },
    })),
    fetchQuery: vi.fn(async () => ada),
    mutate: vi.fn(async () => ada),
  };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    // @ts-expect-error The mock returns a concrete Profile for the generic mutate method.
    transport,
    types: [{ type: 'Profile' }],
  });
  return { client, transport };
};

test.fails('a by-ID read reports what it selects and which ids it fetches', async () => {
  const { client, transport } = setup();
  const reports: Array<unknown> = [];
  // @ts-expect-error The listener doesn't receive `select`, `args` or `ids` yet. Remove this directive once fixed.
  client.onOperation(({ args, ids, kind, name, select }) => {
    reports.push({ args, ids, kind, name, select });
  });
  await client.request({ person: { id: '1', view: ProfileView } });
  expect(transport.fetchById).toHaveBeenCalledTimes(1);
  // The same paths and ids the transport receives.
  expect(reports).toEqual([
    { args: undefined, ids: ['1'], kind: 'byId', name: 'Profile', select: ['id', 'name'] },
  ]);
});

test.fails('list and query reads report what they select and their args', async () => {
  const { client, transport } = setup();
  const reports: Array<unknown> = [];
  // @ts-expect-error The listener doesn't receive `select` or `args` yet. Remove this directive once fixed.
  client.onOperation(({ args, kind, name, select }) => {
    reports.push({ args, kind, name, select });
  });
  await client.request({
    people: { args: { first: 10 }, list: ProfileView },
    viewer: { args: { locale: 'en' }, view: ProfileView },
  });
  expect(transport.fetchList).toHaveBeenCalledTimes(1);
  expect(transport.fetchQuery).toHaveBeenCalledTimes(1);
  expect(reports).toHaveLength(2);
  expect(reports).toContainEqual({
    args: { first: 10 },
    kind: 'list',
    name: 'people',
    select: ['id', 'name'],
  });
  expect(reports).toContainEqual({
    args: { locale: 'en' },
    kind: 'query',
    name: 'viewer',
    select: ['id', 'name'],
  });
});

test.fails('a mutation reports what its returned view selects', async () => {
  const { client, transport } = setup();
  const reports: Array<unknown> = [];
  // @ts-expect-error The listener doesn't receive `select` yet. Remove this directive once fixed.
  client.onOperation(({ kind, name, select }) => {
    reports.push({ kind, name, select });
  });
  await client.mutations.edit({ input: { id: '1' }, view: ProfileView });
  expect(transport.mutate).toHaveBeenCalledTimes(1);
  expect(reports).toEqual([{ kind: 'mutation', name: 'edit', select: ['id', 'name'] }]);
});

test.fails('a read answered from the cache reports through onRead, not onOperation', async () => {
  const { client, transport } = setup();
  const operation = vi.fn();
  const read = vi.fn();
  client.onOperation(operation);
  // @ts-expect-error `onRead` doesn't exist yet. Remove this directive once fixed.
  client.onRead(read);
  const request = { person: { id: '1', view: ProfileView } };
  await client.request(request);
  await client.request(request);
  expect(transport.fetchById).toHaveBeenCalledTimes(1);
  // `onOperation` keeps meaning "transport operation": the cache hit isn't one.
  expect(operation).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(read.mock.calls).toEqual([
    [{ ids: ['1'], kind: 'byId', name: 'Profile', select: ['id', 'name'], source: 'network' }],
    [{ ids: ['1'], kind: 'byId', name: 'Profile', select: ['id', 'name'], source: 'cache' }],
  ]);
});

test('reports kind and name, and the finish callback receives the error', async () => {
  const error = new Error('offline');
  const { client } = setup(() => Promise.reject(error));
  const finish = vi.fn();
  const start = vi.fn(() => finish);
  client.onOperation(start);
  await expect(client.request({ person: { id: '1', view: ProfileView } })).rejects.toBe(error);
  expect(start).toHaveBeenCalledExactlyOnceWith({ kind: 'byId', name: 'Profile' });
  expect(finish).toHaveBeenCalledExactlyOnceWith({ error });
});
