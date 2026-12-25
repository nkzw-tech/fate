import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; id: string; name: string };

const UserView = view<User>()({ id: true, name: true });
const request = { user: { id: '1', view: UserView } };

const setup = () => {
  let users: Array<{ __typename: 'User'; id: string; name: string }> = [
    { __typename: 'User', id: '1', name: 'Ada' },
  ];
  const fetchById = vi.fn<Transport['fetchById']>(async (_type, ids) =>
    users.filter((user) => ids.includes(user.id)),
  );
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    gcReleaseBufferSize: 0,
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  return {
    client,
    fetchById,
    removeUsers: () => {
      users = [];
    },
  };
};

test('a network-only response clears a cached by-ID record the server omits', async () => {
  const { client, fetchById, removeUsers } = setup();
  const { user } = await client.request(request);
  expect((await client.readView(UserView, user)).data.name).toBe('Ada');

  removeUsers();
  const { user: missing } = await client.request(request, { mode: 'network-only' });
  expect(fetchById).toHaveBeenCalledTimes(2);
  expect(client.peekView(UserView, missing)).toBeUndefined();
  expect(() => client.readView(UserView, missing)).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );
});

test('an invalidated cached miss settles after one refresh instead of refetching', async () => {
  const { client, fetchById, removeUsers } = setup();
  await client.request(request);

  removeUsers();
  const { user: missing } = await client.request(request, { mode: 'network-only' });
  expect(() => client.readView(UserView, missing)).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );

  await client.request(request, { mode: 'network-only' });
  expect(fetchById).toHaveBeenCalledTimes(3);

  client.invalidate([client.ref('User', '1', UserView)]);
  const { user: afterInvalidation } = await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(4);
  expect(() => client.readView(UserView, afterInvalidation)).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );

  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(4);
});

test('a stale-while-revalidate response clears a cached record the server omits', async () => {
  const { client, fetchById, removeUsers } = setup();
  const { user } = await client.request(request);

  const response = Promise.withResolvers<Array<User>>();
  fetchById.mockImplementationOnce(() => response.promise);
  removeUsers();
  const { user: stale } = await client.request(request, { mode: 'stale-while-revalidate' });
  expect((await client.readView(UserView, stale)).data.name).toBe('Ada');

  response.resolve([]);
  await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  await vi.waitFor(() =>
    expect(() => client.readView(UserView, user)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    ),
  );
});
