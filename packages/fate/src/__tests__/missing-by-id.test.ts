import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; id: string; name: string };

const UserView = view<User>()({ id: true, name: true });

const setup = () => {
  // Like fate's server, `byId` omits IDs that have no record.
  const fetchById = vi.fn<Transport['fetchById']>(async () => []);
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  return { client, fetchById };
};

const request = { user: { id: 'unknown', view: UserView } };

// A by-ID root that came back without a record should count as settled, so requesting it again reads that answer.
test.fails(`re-requesting a missing by-ID root in 'cache-first' does not fetch it again`, async () => {
  const { client, fetchById } = setup();

  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);

  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);
});

// Releasing and preparing the request again (a remount) should also read the settled missing answer.
test.fails(`a released missing by-ID root is not fetched again in 'cache-first'`, async () => {
  const { client, fetchById } = setup();

  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);

  client.releaseRequest(request, 'cache-first');
  await client.request(request, { mode: 'cache-first' });
  expect(fetchById).toHaveBeenCalledTimes(1);
});
