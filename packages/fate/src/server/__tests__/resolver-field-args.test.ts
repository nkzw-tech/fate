import { expect, test } from 'vite-plus/test';
import type { AnyRecord } from '../../types.ts';
import { dataView, list, memo, resolver, type DataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import type { SourceDefinition } from '../source.ts';

type Profile = { id: string; settings: { id: string } };

// A client selecting `notifications: { args: { unread: true } }` and
// `badges: { args: { limit: 3 } }` sends one args tree for the operation, keyed by field path.
const requestProfile = async (view: DataView<Profile>, select: Array<string>, args?: AnyRecord) => {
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
        operations: [{ args, id: 'op', ids: ['1'], kind: 'byId', select, type: 'Profile' }],
        version: 1,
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

test('today: every resolver on a record receives the args for the whole operation', async () => {
  const received: Record<string, unknown> = {};
  await requestProfile(createProfileView(received), ['badges', 'notifications'], args);

  // Each resolver has to pick its own args out by field name, e.g. `args?.notifications`,
  // and can read its sibling's args.
  expect(received).toEqual({ badges: args, notifications: args });
});

test.fails('each resolver receives only its own field args', async () => {
  const received: Record<string, unknown> = {};
  await requestProfile(createProfileView(received), ['badges', 'notifications'], args);

  expect(received).toEqual({
    badges: { limit: 3 },
    notifications: { unread: true },
  });
});

test.fails('a resolver whose field received no args receives undefined', async () => {
  const received: Record<string, unknown> = {};
  await requestProfile(createProfileView(received), ['badges', 'notifications'], {
    notifications: { unread: true },
  });

  expect(received).toEqual({
    badges: undefined,
    notifications: { unread: true },
  });
});

test.fails('authorize receives only its own field args', async () => {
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

test.fails('a memo receives only its own field args', async () => {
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

test.fails('a resolver on a nested record receives only its own field args', async () => {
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

  // Today the nested resolver receives the operation's whole args tree, so it has to
  // know every path it can be selected under (`args?.settings?.theme`).
  await requestProfile(view, ['settings.theme'], { settings: { theme: { contrast: 'high' } } });

  expect(received).toEqual({ theme: { contrast: 'high' } });
});
