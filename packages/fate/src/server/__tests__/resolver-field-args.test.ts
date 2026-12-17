import { expect, test } from 'vite-plus/test';
import { createClient } from '../../client.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { clientRoot } from '../../root.ts';
import type { AnyRecord, SelectionArgs } from '../../types.ts';
import { view } from '../../view.ts';
import { createResolver, dataView, list, memo, resolver, type DataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import type { SourceDefinition, SourceInput } from '../source.ts';

type Profile = { id: string; settings: { id: string } };

// A client selecting `notifications: { args: { unread: true } }` and
// `badges: { args: { limit: 3 } }` sends selectionArgs for the operation, keyed by field path.
const requestProfile = async (
  view: DataView<Profile>,
  select: Array<string>,
  selectionArgs?: SelectionArgs,
) => {
  const source = { id: 'id', view } as SourceDefinition<AnyRecord>;
  const server = createFateServer({
    roots: { profiles: list(view) },
    sources: {
      // Nested views, like `settings`, are embedded in the profile row.
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) =>
        ('view' in target
          ? target
          : target.fields === view.fields
            ? source
            : { id: 'id', view: target }) as SourceDefinition<Item>,
      registry: createSourceRegistry([
        [source, { byIds: async () => [{ id: '1', settings: { id: 's1' } }] }],
      ]),
    },
  });

  const response = await server.handleRequest(
    new Request('http://localhost/fate', {
      body: JSON.stringify({
        operations: [
          { id: 'op', ids: ['1'], kind: 'byId', select, selectionArgs, type: 'Profile' },
        ],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const body = await response.json();
  expect(body).toMatchObject({ results: [{ ok: true }] });
  return body;
};

const createProfileView = (received: Record<string, unknown>) =>
  dataView<Profile>('Profile')({
    badges: resolver({
      resolve: (_profile: Profile, _context, args) => {
        received.badges = args;
        return [];
      },
    }),
    id: true,
    notifications: resolver({
      resolve: (_profile: Profile, _context, args) => {
        received.notifications = args;
        return [];
      },
    }),
  });

const args = { badges: { limit: 3 }, notifications: { unread: true } };

test('each resolver receives only its own field args', async () => {
  const received: Record<string, unknown> = {};
  await requestProfile(createProfileView(received), ['badges', 'notifications'], args);

  expect(received).toEqual({
    badges: { limit: 3 },
    notifications: { unread: true },
  });
});

test('a resolver whose field received no args receives undefined', async () => {
  const received: Record<string, unknown> = {};
  await requestProfile(createProfileView(received), ['badges', 'notifications'], {
    notifications: { unread: true },
  });

  expect(received).toEqual({
    badges: undefined,
    notifications: { unread: true },
  });
});

test('authorize receives only its own field args', async () => {
  const authorized: Record<string, unknown> = {};
  const view = dataView<Profile>('Profile')({
    badges: resolver({
      authorize: (_profile: Profile, _context, args) => {
        authorized.badges = args;
        return true;
      },
      resolve: () => [],
    }),
    id: true,
    notifications: resolver({
      authorize: (_profile: Profile, _context, args) => {
        authorized.notifications = args;
        return true;
      },
      resolve: () => [],
    }),
  });

  await requestProfile(view, ['badges', 'notifications'], args);

  expect(authorized).toEqual({
    badges: { limit: 3 },
    notifications: { unread: true },
  });
});

test('a memo receives only its own field args', async () => {
  const received: Record<string, unknown> = {};
  const view = dataView<Profile>('Profile')({
    badgeCount: memo({
      resolve: (_profile: Profile, _deps, _context, args) => {
        received.badgeCount = args;
        return 0;
      },
    }),
    id: true,
    notifications: resolver({ resolve: () => [] }),
  });

  await requestProfile(view, ['badgeCount', 'notifications'], {
    badgeCount: { limit: 3 },
    notifications: { unread: true },
  });

  expect(received).toEqual({ badgeCount: { limit: 3 } });
});

test('a resolver on a nested record receives only its own field args', async () => {
  const received: Record<string, unknown> = {};
  const settingsView = dataView<{ id: string }>('Settings')({
    id: true,
    theme: resolver({
      resolve: (_settings: { id: string }, _context, args) => {
        received.theme = args;
        return 'dark';
      },
    }),
  });
  const view = dataView<Profile>('Profile')({
    id: true,
    settings: settingsView,
  });

  // The parent has its own argument named theme.
  await requestProfile(view, ['settings.theme'], {
    settings: { theme: 'parent' },
    'settings.theme': { contrast: 'high' },
  });

  expect(received).toEqual({ theme: { contrast: 'high' } });
});

test('the same argument name on a root and a field stays independent on the wire and in cache', async () => {
  type User = { __typename: 'User'; greeting: string; id: string; name: string };
  const selects: Array<unknown> = [];
  const calls: Array<unknown> = [];
  const user = dataView<{ id: string }>('User')({
    greeting: resolver({ resolve: (_user, _ctx, args) => String(args?.locale ?? 'hello') }),
    id: true,
    name: resolver({
      resolve: (_user, _ctx, args) => String(args?.locale ?? 'default'),
      select: ({ args }) => {
        selects.push(args);
        return { id: true };
      },
    }),
  });
  const server = createFateServer({
    queries: {
      viewer: {
        resolve: ({ input }: { input: SourceInput }) => {
          calls.push(input.args);
          const { resolve } = createResolver({ ...input, view: user });
          return resolve({ id: input.args ? 'filtered' : 'viewer' });
        },
        type: 'User',
      },
    },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('unused');
      },
      registry: createSourceRegistry([]),
    },
  });
  const client = createClient({
    roots: { viewer: clientRoot<User, 'User'>('User') },
    transport: createHTTPTransport({
      fetch: (url, init) => server.handleRequest(new Request(url, init)),
      live: false,
      url: 'http://localhost/fate',
    }),
    types: [{ type: 'User' }],
  });
  const plain = view<User>()({ greeting: true, name: true });
  const localized = (locale: string) =>
    view<User>()({ greeting: true, name: { args: { locale } } });
  const ja = localized('ja');
  const en = localized('en');
  const filter = { name: { locale: 'ja' } };
  const read = async (selection: typeof plain | typeof ja, args?: AnyRecord) => {
    const { viewer } = await client.request({ viewer: { args, view: selection } });
    return (await client.readView(selection, viewer!)).data;
  };
  const results = await Promise.all([read(plain, filter), read(ja), read(en, filter)]);
  expect(results).toMatchObject([
    { greeting: 'hello', name: 'default' },
    { greeting: 'hello', name: 'ja' },
    { greeting: 'hello', name: 'en' },
  ]);
  expect(await read(plain, filter)).toMatchObject({ greeting: 'hello', name: 'default' });
  expect(await read(ja)).toMatchObject({ greeting: 'hello', name: 'ja' });
  expect(calls).toEqual([filter, undefined, filter]);
  expect(selects).toEqual([undefined, { locale: 'ja' }, { locale: 'en' }]);
});
