import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import type { SelectionOf } from '../types.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; id: string; name: string };

const UserView = view<User>()({ id: true, name: true });
const roots = { user: clientRoot<User, 'User'>('User') };
const request = { user: { id: 'unknown', view: UserView } };

const createUserClient = () => {
  // Like fate's server, `byId` omits IDs that have no record.
  const fetchById = vi.fn<Transport['fetchById']>(async () => []);
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  return { client, fetchById };
};

const jsonRoundTrip = <T>(value: T): T => {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Verify JSON transport compatibility.
  return JSON.parse(JSON.stringify(value)) as T;
};

// A server loader requests a record that doesn't exist. On the server client
// that's a settled miss: the ref reads as NOT_FOUND and isn't fetched again.
const prefetchMissingUser = async () => {
  const { client: server, fetchById } = createUserClient();
  const { user } = await server.request(request);
  expect(server.peekView(UserView, user)).toBeUndefined();
  expect(() => server.readView(UserView, user)).toThrow(
    expect.objectContaining({ code: 'NOT_FOUND' }),
  );
  await server.request(request);
  expect(fetchById).toHaveBeenCalledTimes(1);
  return jsonRoundTrip(server.dehydrate());
};

const readError = (read: () => unknown) => {
  try {
    read();
  } catch (error) {
    return error;
  }
  return undefined;
};

test.fails('a hydrated render reads a by-ID root the server found missing as missing', async () => {
  const snapshot = await prefetchMissingUser();
  const { client: browser, fetchById } = createUserClient();
  browser.hydrate(snapshot);
  const reader = browser.createHydrationReader(snapshot);

  // This is how `useRequest` reads a request while React hydrates. It should
  // return the same ref the server returned, not throw "hydration snapshot is
  // missing data" for a record the server already knows doesn't exist.
  const read = () => browser.observeRequestForRender(request, reader, false).getServerSnapshot();
  expect(readError(read)).toBeUndefined();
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

test.fails(`a hydrated client does not fetch a by-ID root the server found missing in 'cache-first'`, async () => {
  const snapshot = await prefetchMissingUser();
  const { client: browser, fetchById } = createUserClient();
  browser.hydrate(snapshot);

  // A full page load reads the snapshot in 'cache-first'. The server already
  // learned this record is missing, so the browser shouldn't ask again.
  const { user } = await browser.request(request, { mode: 'cache-first' });
  expect(browser.peekView(UserView, user)).toBeUndefined();
  expect(fetchById).not.toHaveBeenCalled();
});
