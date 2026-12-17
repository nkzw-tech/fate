import { expect, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { clientRoot, clientValueRoot } from '../root.ts';
import { getSelectionPlan } from '../selection.ts';
import type { Transport } from '../transport.ts';
import { view } from '../view.ts';

type Profile = { __typename: 'Profile'; id: string; name: string };
const ProfileView = view<Profile>()({ id: true, name: true });
const ada = { id: '1', name: 'Ada' };
const request = { profile: { view: ProfileView } };
const setup = (fetchQuery: NonNullable<Transport['fetchQuery']>) =>
  createClient({
    roots: { profile: clientRoot<Profile, 'Profile'>('Profile') },
    transport: { fetchById: async () => [], fetchQuery },
    types: [{ type: 'Profile' }],
  });

test('reports shared work once, skips cached reads and observes background refreshes', async () => {
  const initial = Promise.withResolvers<unknown>();
  const refresh = Promise.withResolvers<unknown>();
  const fetchQuery = vi
    .fn()
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(refresh.promise);
  const client = setup(fetchQuery);
  const finish = vi.fn();
  const start = vi.fn(() => finish);
  const unsubscribe = client.onOperation(start);
  const first = client.request(request);
  const second = client.request(request);
  await vi.waitFor(() =>
    expect(start).toHaveBeenCalledExactlyOnceWith({
      kind: 'query',
      name: 'profile',
      select: ['id', 'name'],
    }),
  );
  expect(finish).not.toHaveBeenCalled();
  initial.resolve(ada);
  await Promise.all([first, second]);
  expect(finish).toHaveBeenCalledExactlyOnceWith({});
  await client.request(request);
  expect(start).toHaveBeenCalledTimes(1);
  await client.request(request, { mode: 'stale-while-revalidate' });
  expect(start).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledTimes(1);
  unsubscribe();
  refresh.resolve(ada);
  await vi.waitFor(() => expect(finish).toHaveBeenCalledTimes(2));
  await client.request(request, { mode: 'network-only' });
  expect(fetchQuery).toHaveBeenCalledTimes(3);
  expect(start).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledTimes(2);
});

test.each(['throw', 'reject'])(
  'reports a transport failure without replacing it (%s)',
  async (mode) => {
    const error = new Error('offline');
    const client = setup(() => {
      if (mode === 'throw') {
        throw error;
      }
      return Promise.reject(error);
    });
    const finish = vi.fn();
    client.onOperation(() => finish);
    await expect(client.request(request)).rejects.toBe(error);
    expect(finish).toHaveBeenCalledExactlyOnceWith({ error });
  },
);

test('uses the entity type for by-ID reads and the procedure name for roots', async () => {
  const client = createClient({
    roots: {
      people: clientRoot<{ items: Array<{ node: Profile }> }, 'Profile'>('Profile'),
      person: clientRoot<Profile, 'Profile'>('Profile'),
      status: clientValueRoot<string>(),
    },
    transport: {
      fetchById: async () => [ada],
      fetchList: async () => ({ items: [], pagination: { hasNext: false, hasPrevious: false } }),
      fetchQuery: async () => 'online',
    },
    types: [{ type: 'Profile' }],
  });
  const start = vi.fn();
  client.onOperation(start);
  await client.request({ person: { id: '1', view: ProfileView } });
  await client.request({ people: { list: ProfileView }, status: { value: true } });
  expect(start).toHaveBeenCalledTimes(3);
  expect(start).toHaveBeenCalledWith({ kind: 'byId', name: 'Profile', select: ['id', 'name'] });
  expect(start).toHaveBeenCalledWith({ kind: 'list', name: 'people', select: ['id', 'name'] });
  expect(start).toHaveBeenCalledWith({ kind: 'query', name: 'status', select: [] });
});

test('a mutation reports a single lifecycle even with optimistic updates', async () => {
  const mutations = { edit: mutation<Profile, typeof ada, Profile>('Profile') };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      fetchById: async () => [],
      // @ts-expect-error The mock returns a concrete Profile for the generic method.
      mutate: async () => ({ ...ada, __typename: 'Profile' }),
    },
    types: [{ type: 'Profile' }],
  });
  const finish = vi.fn();
  const start = vi.fn(() => finish);
  client.onOperation(start);
  await client.mutations.edit({ input: ada, optimistic: ada, view: ProfileView });
  expect(start).toHaveBeenCalledExactlyOnceWith({
    kind: 'mutation',
    name: 'edit',
    select: ['id', 'name'],
  });
  expect(finish).toHaveBeenCalledExactlyOnceWith({});
});

test('only the final reader leaving ends a shared operation, even if the transport ignores abort', async () => {
  const pending = Promise.withResolvers<unknown>();
  const client = setup(() => pending.promise);
  const finish = vi.fn();
  const start = vi.fn(() => finish);
  client.onOperation(start);
  const a = new AbortController();
  const b = new AbortController();
  const first = client.request(request, { signal: a.signal });
  const second = client.request(request, { signal: b.signal });
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  a.abort();
  await expect(first).rejects.toBe(a.signal.reason);
  expect(finish).not.toHaveBeenCalled();
  b.abort();
  await expect(second).rejects.toBe(b.signal.reason);
  await vi.waitFor(() =>
    expect(finish).toHaveBeenCalledExactlyOnceWith({ error: b.signal.reason }),
  );
  pending.resolve(ada);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(finish).toHaveBeenCalledTimes(1);
});

test('reports split alias reads separately and skips mutations rejected before dispatch', async () => {
  const names = view<Profile>()({
    english: alias('name', { args: { locale: 'en' } }),
    japanese: alias('name', { args: { locale: 'ja' } }),
  });
  const fetchById = vi.fn(async () => [ada]);
  const mutate = vi.fn();
  const client = createClient({
    roots: { profile: clientRoot<Profile, 'Profile'>('Profile') },
    transport: { fetchById, mutate },
    types: [{ type: 'Profile' }],
  });
  const finish = vi.fn();
  const start = vi.fn(() => finish);
  client.onOperation(start);
  await client.request({ profile: { id: '1', view: names } });
  expect(fetchById).toHaveBeenCalledTimes(2);
  const operation = { kind: 'byId', name: 'Profile', select: ['name'] };
  expect(start).toHaveBeenNthCalledWith(1, operation);
  expect(start).toHaveBeenNthCalledWith(2, operation);
  expect(start).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledTimes(2);
  await expect(
    client.executeMutation('edit', ada, getSelectionPlan(names, null).paths),
  ).rejects.toThrow(/native alias support/);
  expect(mutate).not.toHaveBeenCalled();
  expect(start).toHaveBeenCalledTimes(2);
});

test('listener failures cannot change the request or interrupt other observers', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const client = setup(async () => ada);
    const error = new Error('telemetry failed');
    const failed = () => {
      throw error;
    };
    client.onOperation(failed);
    const asyncListener: () => void = async () => failed();
    client.onOperation(asyncListener);
    client.onOperation(() => failed);
    const finish = vi.fn();
    client.onOperation(() => finish);
    await client.request(request);
    expect(finish).toHaveBeenCalledExactlyOnceWith({});
    expect(report).toHaveBeenCalledTimes(3);
  } finally {
    report.mockRestore();
  }
});

test('observing a lazy transport promise cannot deliver a mutation twice', async () => {
  const send = vi.fn(async () => ada);
  const lazy: Promise<typeof ada> = {
    catch: (fail) => send().catch(fail),
    finally: (done) => send().finally(done),
    [Symbol.toStringTag]: 'Promise',
    then: (ok, fail) => send().then(ok, fail),
  };
  const client = createClient({
    transport: { fetchById: vi.fn(), mutateDurably: vi.fn().mockReturnValue(lazy) },
  });
  const finish = vi.fn();
  const start = vi.fn(() => finish);
  client.onOperation(start);
  await client.executeMutation('edit', ada, new Set(['id', 'name']), {
    identity: { id: '1', scope: 'viewer' },
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledExactlyOnceWith({
    kind: 'mutation',
    name: 'edit',
    select: ['id', 'name'],
  });
  expect(finish).toHaveBeenCalledExactlyOnceWith({});
});

test('registrations remain independent when other listeners mutate their outcome or unsubscribe', async () => {
  const client = setup(async () => ada);
  client.onOperation(() => (outcome) => {
    Object.assign(outcome, { error: 'wrong' });
  });
  const finish = vi.fn();
  const start = () => finish;
  const stop = client.onOperation(start);
  client.onOperation(start);
  stop();
  stop();
  await client.request(request);
  expect(finish).toHaveBeenCalledExactlyOnceWith({});
});
