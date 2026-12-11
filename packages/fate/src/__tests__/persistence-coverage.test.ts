import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Team = { __typename: 'Team'; id: string; name: string };
type Person = {
  __typename: 'Person';
  chain: Array<Person>;
  email: string;
  hasPhoto: boolean;
  id: string;
  name: string;
  team: Team;
};
type Viewer = {
  __typename: 'Viewer';
  homeLayout: { columns: number } | null;
  id: string;
  person: Person;
  recentTools: Array<string>;
  sidebar: { pinned: Array<string> } | null;
  team: Team;
};

const TeamName = view<Team>()({ id: true, name: true });
const HomeView = view<Viewer>()({
  homeLayout: true,
  id: true,
  person: view<Person>()({ email: true, hasPhoto: true, id: true, name: true, team: TeamName }),
  team: TeamName,
});
const SidebarView = view<Viewer>()({ id: true, sidebar: true });
const RecentToolsView = view<Viewer>()({ id: true, recentTools: true });
const WarmIdsView = view<Viewer>()({
  id: true,
  person: { chain: { items: { node: { id: true } } }, id: true },
  team: { id: true },
});

const team: Team = { __typename: 'Team', id: 't1', name: 'Team' };
const manager: Person = {
  __typename: 'Person',
  chain: [],
  email: 'manager@example.com',
  hasPhoto: false,
  id: 'p2',
  name: 'Manager',
  team,
};
const viewer: Viewer = {
  __typename: 'Viewer',
  homeLayout: null,
  id: 'v1',
  person: {
    __typename: 'Person',
    chain: [manager],
    email: 'person@example.com',
    hasPhoto: true,
    id: 'p1',
    name: 'Person',
    team,
  },
  recentTools: ['/a'],
  sidebar: { pinned: ['/b'] },
  team,
};

const sessions: Array<PersistenceSession> = [];
afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const setup = (storage = memoryStorage(), offline = false, persist = true) => {
  const fetchQuery = vi.fn(async (_name: string, select: Iterable<string>) => {
    if (offline) {
      throw new TypeError('Offline');
    }
    // Like a server, return only the selected fields.
    const fields = new Set(['__typename', ...[...select].map((path) => path.split('.')[0])]);
    const result = {
      ...viewer,
      person: {
        ...viewer.person,
        chain: {
          items: viewer.person.chain.map((node) => ({ cursor: node.id, node })),
          pagination: { hasNext: false, hasPrevious: false },
        },
      },
    };
    return Object.fromEntries(Object.entries(result).filter(([field]) => fields.has(field)));
  });
  const roots = { viewer: clientRoot('Viewer') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: persist
      ? createPersistence({ key: 'coverage', online: () => false, storage })
      : undefined,
    roots,
    transport: { fetchById: async () => [], fetchQuery },
    types: [
      { fields: { person: { type: 'Person' }, team: { type: 'Team' } }, type: 'Viewer' },
      { fields: { chain: { listOf: 'Person' }, team: { type: 'Team' } }, type: 'Person' },
      { type: 'Team' },
    ],
  });
  if (client.persistence) {
    sessions.push(client.persistence);
  }
  return { client, fetchQuery, session: client.persistence, storage };
};

const request = (
  view: typeof HomeView | typeof RecentToolsView | typeof SidebarView | typeof WarmIdsView,
) => ({ viewer: { view } });

test.each([false, true])(
  'saving narrower views after a reload keeps a wider saved view complete (hydrated: %s)',
  async (hydrated) => {
    const first = setup();
    await first.client.request(request(HomeView));
    await first.client.request(request(SidebarView));
    await first.client.request(request(RecentToolsView));
    await first.client.request(request(WarmIdsView));
    await first.session!.flush();
    first.session!.dispose();

    const second = setup(first.storage);
    if (hydrated) {
      const server = setup(undefined, false, false);
      await server.client.request(request(SidebarView));
      await server.client.request(request(RecentToolsView));
      second.client.hydrate(server.client.dehydrate());
    }
    await second.client.request(request(SidebarView));
    await second.client.request(request(RecentToolsView), { mode: 'network-only' });
    await second.client.request(request(WarmIdsView), { mode: 'network-only' });
    await second.session!.flush();
    second.session!.dispose();

    const third = setup(first.storage, true);
    await expect(third.client.request(request(HomeView))).resolves.toBeDefined();
    await expect(third.client.request(request(SidebarView))).resolves.toBeDefined();
    expect(third.fetchQuery).not.toHaveBeenCalled();
  },
);
