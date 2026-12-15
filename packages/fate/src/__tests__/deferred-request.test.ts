import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { defer, isDeferred } from '../defer.ts';
import { errorBoundary } from '../error-boundary.ts';
import { mutation } from '../mutation.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; friends: Array<User>; id: string; name: string };
const Name = view<User>()({ id: true, name: true });
const Friends = view<User>()({
  friends: defer({ args: { first: 2, group: 'a' }, items: { node: Name } }),
  id: true,
});
const eager = { deferred: 'include' } as const;
const ada = { id: '1', name: 'Ada' };
const entry = { cursor: '1', node: ada };
const page = { items: [entry], pagination: { hasNext: false, hasPrevious: false } };
const record = { friends: page, id: '2' };
const setup = () => {
  const fetchById = vi.fn(
    async (_type: string, _ids: Array<string | number>, select: Iterable<string>) => [
      new Set(select).has('friends.name') ? record : { id: '2' },
    ],
  );
  const fetchQuery = vi.fn(async () => record);
  const fetchList = vi.fn(async () => ({ ...page, items: [{ cursor: '2', node: record }] }));
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    gcReleaseBufferSize: 0,
    roots,
    transport: { fetchById, fetchList, fetchQuery, supportsFieldErrors: true },
    types: [{ fields: { friends: { listOf: 'User' } }, type: 'User' }],
  });
  return { client, fetchById, fetchList, fetchQuery };
};

test('eager requests include deferred connections without changing the default plan', async () => {
  const { client, fetchById } = setup();
  const request = { user: { id: '2', view: Friends } };
  expect(client.getRequestKey(request)).not.toBe(client.getRequestKey(request, eager));
  await client.request(request);
  expect([...fetchById.mock.calls[0][2]]).toEqual(['id']);
  const { user } = await client.request(request, eager);
  expect([...fetchById.mock.calls[1][2]]).toContain('friends.name');
  const handle = client.retain(request, eager);
  client.gc();
  const {
    data: { friends },
  } = await client.readView(Friends, user);
  expect(isDeferred(friends)).toBe(true);
  const { data } = await client.readDeferred(friends);
  expect(data.items[0].node.id).toBe('1');
  expect((await client.readView(Name, data.items[0].node)).data.name).toBe('Ada');
  expect(fetchById).toHaveBeenCalledTimes(2);
  handle.dispose();
});

test('eager query and list requests share their roots with ordinary reads after hydration', async () => {
  const { client } = setup();
  const request = { user: { view: Friends } };
  const list = { user: { list: { items: { node: Friends } } } };
  await client.request(request, eager);
  await client.request(list, eager);
  const browser = setup();
  browser.client.hydrate(client.dehydrate());
  expect((await browser.client.request(request)).user?.id).toBe('2');
  expect((await browser.client.request(list)).user.items[0].node.id).toBe('2');
  expect(browser.fetchQuery).not.toHaveBeenCalled();
  expect(browser.fetchList).not.toHaveBeenCalled();
});

test('deferred boundaries and nested deferrals are included in one request', async () => {
  const { client, fetchById } = setup();
  const Person = view<User>()({ id: true, name: defer(errorBoundary(true)) });
  const Nested = view<User>()({
    friends: defer({
      items: { node: Person },
    }),
    id: true,
  });
  const { user } = await client.request({ user: { id: '2', view: Nested } }, eager);
  const {
    data: { friends },
  } = await client.readView(Nested, user);
  const { data } = await client.readDeferred(friends);
  expect(data.items[0].node.id).toBe('1');
  const {
    data: { name },
  } = await client.readView(Person, data.items[0].node);
  expect((await client.readDeferred(name)).data).toEqual({ ok: true, value: 'Ada' });
  expect([...fetchById.mock.calls[0][2]]).toContain('friends.name');
  expect(fetchById).toHaveBeenCalledOnce();
});

test.each([
  { after: '0', first: 1 },
  { before: '3', last: 1 },
])('opening a prefetched cursor page reuses its window (%j)', async (args) => {
  const { client, fetchById } = setup();
  const Next = view<User>()({ friends: defer({ args, items: { node: Name } }), id: true });
  const { user } = await client.request({ user: { id: '2', view: Next } }, eager);
  const { data } = await client.readView(Next, user);
  expect((await client.readDeferred(data.friends)).data.items[0].node.id).toBe('1');
  expect(fetchById).toHaveBeenCalledOnce();
});

test('including a deferred variant cannot overwrite a bare selection of the same field', () => {
  const { client, fetchById } = setup();
  const Localized = view<User>()({ name: defer({ args: { locale: 'fr' } }) });
  for (const selection of [
    { ...Name, ...Localized },
    { ...Localized, ...Name },
  ]) {
    const request = { user: { id: '1', view: view<User>()(selection) } };
    expect(() => client.getRequestKey(request)).not.toThrow();
    expect(() => client.request(request, eager)).toThrow(/Conflicting arguments/);
  }
  expect(fetchById).not.toHaveBeenCalled();
});

test.each([
  { args: { first: 10 }, list: { items: { node: Friends } } },
  { list: { args: { first: 10 }, items: { node: Friends } } },
])(
  'arguments on deferred children do not turn a root list into a filtered list (#%#)',
  async (users) => {
    const mutations = { createUser: mutation<User, { name: string }, User>('User') };
    const roots = { users: clientRoot<User, 'User'>('User') };
    const { fetchById, fetchList } = setup();
    const client = createClient<[typeof roots, typeof mutations]>({
      mutations,
      roots,
      transport: { fetchById, fetchList, mutate: vi.fn().mockResolvedValue(ada) },
      types: [{ fields: { friends: { listOf: 'User' } }, type: 'User' }],
    });
    const request = { users };
    await client.request(request, eager);
    await client.mutations.createUser({ input: { name: 'Ada' }, insert: 'after', view: Name });
    expect(client.getRequestResult(request).users.items.map(({ node }) => node.id)).toEqual([
      '2',
      '1',
    ]);
  },
);
