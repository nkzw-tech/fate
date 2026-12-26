import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { withOptimisticSnapshot } from '../optimistic-snapshot.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import type { SelectionOf } from '../types.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; id: string | number; name: string };

const UserView = view<User>()({ id: true, name: true });

const setup = (fetchList?: Transport['fetchList']) => {
  // Like fate's server, `byId` omits IDs that have no record.
  const fetchById = vi.fn<Transport['fetchById']>(async () => []);
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    gcReleaseBufferSize: 0,
    roots,
    transport: { fetchById, fetchList },
    types: [{ type: 'User' }],
  });
  return { client, fetchById };
};

const request = { user: { id: 'unknown', view: UserView } };

// A by-ID root that came back without a record should count as settled, so requesting it again reads that answer.
test(`re-requesting a missing by-ID root in 'cache-first' does not fetch it again`, async () => {
  const { client, fetchById } = setup();

  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);

  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);
});

// Releasing and preparing the request again (a remount) should also read the settled missing answer.
test(`a released missing by-ID root is not fetched again in 'cache-first'`, async () => {
  const { client, fetchById } = setup();

  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);

  client.releaseRequest(request, 'cache-first');
  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test('a missing ref stays unreadable until a refresh returns the record', async () => {
  const { client, fetchById } = setup();
  const { user } = await client.request(request);
  expect(client.peekView(UserView, user)).toBeUndefined();
  expect(() => client.readView(UserView, user)).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );
  expect(fetchById).toHaveBeenCalledTimes(1);

  fetchById.mockResolvedValueOnce([{ id: user.id, name: 'Ada' }]);
  await client.request(request, { mode: 'network-only' });
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
  'a cached miss waits for a pending refresh (released: %s)',
  async (release) => {
    const { client, fetchById } = setup();
    await client.request(request);
    if (release) {
      client.releaseRequest(request, 'cache-first');
    }

    const response = Promise.withResolvers<Array<unknown>>();
    fetchById.mockReturnValueOnce(response.promise);
    const refresh = client.request(request, { mode: 'network-only' });
    const name = client
      .request(request)
      .then(({ user }) => client.peekView(UserView, user)?.data.name);
    await new Promise((resolve) => setTimeout(resolve, 0));
    response.resolve([{ id: request.user.id, name: 'Ada' }]);
    await refresh;
    expect(await name).toBe('Ada');
    expect(fetchById).toHaveBeenCalledTimes(2);
  },
);

test('a network-only response clears cached records omitted from a wider lookup', async () => {
  const { client, fetchById } = setup();
  const narrow = view<User>()({ id: true });
  fetchById.mockResolvedValueOnce([{ id: '1' }, { id: '2' }]);
  const { user: refs } = await client.request({ user: { ids: ['1', '2'], view: narrow } });
  fetchById.mockResolvedValueOnce([{ id: '2', name: 'Grace' }]);
  const users = { user: { ids: ['1', '2'], view: UserView } };
  const { user } = await client.request(users, { mode: 'network-only' });
  expect(client.peekView(narrow, refs[0])).toBeUndefined();
  expect(() => client.readView(UserView, user[0])).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );
  expect(client.peekView(UserView, user[1])?.data.name).toBe('Grace');
  await client.request(users);
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('an invalidated cached record settles after one empty refresh', async () => {
  const { client, fetchById } = setup();
  fetchById.mockResolvedValueOnce([{ id: request.user.id, name: 'Ada' }]);
  const { user } = await client.request(request);
  client.invalidate([user]);
  await client.request(request);
  await client.request(request);
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(() => client.readView(UserView, user)).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );
});

test('a background miss clears the stale record once the response arrives', async () => {
  const { client, fetchById } = setup();
  fetchById.mockResolvedValueOnce([{ id: request.user.id, name: 'Ada' }]);
  const { user } = await client.request(request);
  const response = Promise.withResolvers<Array<User>>();
  fetchById.mockReturnValueOnce(response.promise);
  const { user: stale } = await client.request(request, { mode: 'stale-while-revalidate' });
  expect((await client.readView(UserView, stale)).data.name).toBe('Ada');

  response.resolve([]);
  await vi.waitFor(() =>
    expect(() => client.readView(UserView, user)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    ),
  );
});

test('a record can become visible again at the same revision after a miss', async () => {
  const { client, fetchById } = setup();
  const record = withOptimisticSnapshot({ id: request.user.id, name: 'Ada' }, { revision: 3 });
  fetchById.mockResolvedValueOnce([record]);
  const { user } = await client.request(request);
  await client.request(request, { mode: 'network-only' });
  expect(client.peekView(UserView, user)).toBeUndefined();
  fetchById.mockResolvedValueOnce([record]);
  await client.request(request, { mode: 'network-only' });
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');
});

test.each([true, false])(
  'a by-ID miss and list refresh respect request order (miss first: %s)',
  async (missFirst) => {
    const record = { id: request.user.id, name: 'Ada' };
    const page = {
      items: [{ cursor: '1', node: record }],
      pagination: { hasNext: false, hasPrevious: false },
    };
    const fetchList = vi.fn().mockResolvedValue(page);
    const { client, fetchById } = setup(fetchList);
    const list = { user: { list: { items: { node: UserView } } } } as const;
    await client.request(list);
    const result = Promise.withResolvers<typeof page>();
    fetchList.mockReturnValueOnce(result.promise);
    const miss = Promise.withResolvers<Array<User>>();
    fetchById.mockReturnValueOnce(miss.promise);
    const byId = () => client.request(request, { mode: 'network-only' });
    const refresh = () => client.request(list, { mode: 'network-only' });
    const earlier = missFirst ? undefined : refresh();
    const lookup = byId();
    const pending = earlier ?? refresh();
    await vi.waitFor(() => {
      expect(fetchList).toHaveBeenCalledTimes(2);
      expect(fetchById).toHaveBeenCalledOnce();
    });
    miss.resolve([]);
    await lookup;
    expect(client.getRequestResult(list).user.items).toHaveLength(0);
    result.resolve(page);
    await pending;
    expect(client.getRequestResult(list).user.items).toHaveLength(missFirst ? 1 : 0);
  },
);

test('a late response cannot restore a recreated record after a newer miss', async () => {
  const { client, fetchById } = setup();
  const id = request.user.id;
  client.deleteRecord('User', id, 3);
  const record = withOptimisticSnapshot({ id, name: 'Ada' }, { revision: 5 });
  fetchById.mockResolvedValueOnce([record]);
  const { user } = await client.request(request);
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');

  const response = Promise.withResolvers<Array<typeof record>>();
  fetchById.mockReturnValueOnce(response.promise);
  const narrow = view<User>()({ id: true });
  const pending = client.request({ user: { id, view: narrow } }, { mode: 'network-only' });
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  await client.request(request, { mode: 'network-only' });
  response.resolve([record]);
  const late = await pending;
  expect(client.peekView(narrow, late.user)).toBeUndefined();

  fetchById.mockResolvedValueOnce([record]);
  await client.request(request, { mode: 'network-only' });
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');
});

test('a missing numeric ID leaves a cached string ID alone', async () => {
  const { client, fetchById } = setup();
  fetchById.mockResolvedValueOnce([{ id: '1', name: 'Ada' }]);
  const { user } = await client.request({ user: { id: '1', view: UserView } });
  await client.request({ user: { id: 1, view: UserView } }, { mode: 'network-only' });
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');
});

test('an older miss cannot evict newer field writes', async () => {
  const { client, fetchById } = setup();
  fetchById.mockResolvedValueOnce([{ id: request.user.id, name: 'Ada' }]);
  const { user } = await client.request(request);
  const response = Promise.withResolvers<Array<User>>();
  fetchById.mockReturnValueOnce(response.promise);
  const pending = client.request(request, { mode: 'network-only' });
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  client.write('User', { id: user.id, name: 'Grace' }, new Set(['name']));
  response.resolve([]);
  await pending;
  expect(client.peekView(UserView, user)?.data.name).toBe('Grace');
});

test('a missing numeric ID does not suppress a string ID lookup', async () => {
  const { client, fetchById } = setup();
  await client.request({ user: { id: 1, view: UserView } });
  fetchById.mockResolvedValueOnce([{ id: '1', name: 'Ada' }]);
  const { user } = await client.request({ user: { id: '1', view: UserView } });
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');
  expect(fetchById.mock.calls.map(([, ids]) => ids)).toEqual([[1], ['1']]);
});

test('overlapping reads share omitted IDs and preserve the order of mixed results', async () => {
  const { client, fetchById } = setup();
  const users = { user: { ids: ['unknown', 'known'], view: UserView } };
  fetchById.mockResolvedValueOnce([{ id: 'known', name: 'Ada' }]);
  const [result] = await Promise.all([client.request(users), client.request(request)]);
  expect(result.user.map(({ id }) => id)).toEqual(['unknown', 'known']);
  expect(client.peekView(UserView, result.user[1])?.data.name).toBe('Ada');
  await client.request(users);
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test('a missing ID is collected with its last retained request', async () => {
  const { client, fetchById } = setup();
  const ref = client.ref('User', request.user.id, UserView);
  const retained = client.retain(request);
  await expect(client.readView(UserView, ref)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  client.gc();
  await client.request(request);
  expect(fetchById).toHaveBeenCalledTimes(1);

  retained.dispose();
  client.gc();
  fetchById.mockResolvedValueOnce([{ id: ref.id, name: 'Ada' }]);
  expect((await client.readView(UserView, ref)).data.name).toBe('Ada');
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('a partial write replaces a miss and still fetches the remaining fields', async () => {
  const { client, fetchById } = setup();
  const { user } = await client.request(request);
  client.write('User', { id: user.id }, new Set(['id']));
  fetchById.mockResolvedValueOnce([{ id: user.id, name: 'Ada' }]);
  await client.request(request);
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');
});

test('a failed lookup can be retried', async () => {
  const { client, fetchById } = setup();
  fetchById.mockRejectedValueOnce(new Error('Offline'));
  await expect(client.request(request)).rejects.toThrow('Offline');
  fetchById.mockResolvedValueOnce([{ id: 'unknown', name: 'Ada' }]);
  const { user } = await client.request(request);
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');
});

const jsonRoundTrip = <T>(value: T): T => {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Verify JSON transport compatibility.
  return JSON.parse(JSON.stringify(value)) as T;
};

// A server loader requests a record that doesn't exist. On the server client
// that's a settled miss: the ref reads as NOT_FOUND and isn't fetched again.
const prefetchMissingUser = async () => {
  const { client: server, fetchById } = setup();
  const { user } = await server.request(request);
  expect(server.peekView(UserView, user)).toBeUndefined();
  expect(() => server.readView(UserView, user)).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );
  await server.request(request);
  expect(fetchById).toHaveBeenCalledTimes(1);
  return jsonRoundTrip(server.dehydrate());
};

test('a hydrated render reads a by-ID root the server found missing as missing', async () => {
  const snapshot = await prefetchMissingUser();
  const { client: browser, fetchById } = setup();
  browser.hydrate(snapshot);
  const reader = browser.createHydrationReader(snapshot);

  // This is how `useRequest` reads a request while React hydrates. It should
  // return the same ref the server returned, not throw "hydration snapshot is
  // missing data" for a record the server already knows doesn't exist.
  const read = () => browser.observeRequestForRender(request, reader, false).getServerSnapshot();
  const { user } = browser.observeRequestResult(request).getSnapshot();
  expect(read()).toEqual({ user });
  expect(user.id).toBe('unknown');

  // Reading the ref then fails the way it does on the server, so a NOT_FOUND
  // boundary can render the missing state.
  expect(() =>
    reader.readViewForRender<User, SelectionOf<typeof UserView>, typeof UserView>(UserView, user),
  ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  expect(fetchById).not.toHaveBeenCalled();
});

test(`a hydrated client does not fetch a by-ID root the server found missing in 'cache-first'`, async () => {
  const snapshot = await prefetchMissingUser();
  const { client: browser, fetchById } = setup();
  browser.hydrate(snapshot);

  // A full page load reads the snapshot in 'cache-first'. The server already
  // learned this record is missing, so the browser shouldn't ask again.
  const { user } = await browser.request(request, { mode: 'cache-first' });
  expect(browser.peekView(UserView, user)).toBeUndefined();
  expect(fetchById).not.toHaveBeenCalled();
});

test('a snapshot preserves both raw ID types without treating one as the other', async () => {
  const { client: server } = setup();
  const numeric = { user: { id: 1, view: UserView } };
  const string = { user: { id: '1', view: UserView } };
  await server.request(numeric);
  const { client, fetchById } = setup();
  client.hydrate(jsonRoundTrip(server.dehydrate()));
  await client.request(numeric);
  await client.request(string);
  expect(fetchById.mock.calls.map(([, ids]) => ids)).toEqual([['1']]);

  const next = setup();
  next.client.hydrate(jsonRoundTrip(client.dehydrate()));
  await next.client.request(numeric);
  await next.client.request(string);
  expect(next.fetchById).not.toHaveBeenCalled();
});

test('a hydrated miss respects the merge policy and yields to a subsequent refresh', async () => {
  const snapshot = await prefetchMissingUser();
  const { client, fetchById } = setup();
  const empty = client.dehydrate();
  client.write('User', { id: request.user.id, name: 'Ada' }, new Set(['id', 'name']));
  client.hydrate(snapshot);
  const { user } = await client.request(request);
  expect(client.peekView(UserView, user)?.data.name).toBe('Ada');

  client.hydrate(snapshot, { merge: 'replace' });
  await client.request(request);
  expect(client.peekView(UserView, user)).toBeUndefined();
  expect(fetchById).not.toHaveBeenCalled();

  client.hydrate(empty, { merge: 'replace' });
  fetchById.mockResolvedValueOnce([{ id: user.id, name: 'Lin' }]);
  await client.request(request);
  expect(client.peekView(UserView, user)?.data.name).toBe('Lin');
  expect(fetchById).toHaveBeenCalledOnce();
});
