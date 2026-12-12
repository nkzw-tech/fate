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
  costCenter: string;
  email: string;
  id: string;
  name: string;
  pronouns: string;
  reportCount: number;
  reports: Array<Person>;
  team: Team;
  title: string;
};
type Viewer = { __typename: 'Viewer'; id: string; person: Person };

const team: Team = { __typename: 'Team', id: 't1', name: 'Team' };
const person = (id: string, fields: Partial<Person> = {}): Person => ({
  __typename: 'Person',
  chain: [],
  costCenter: 'CC',
  email: `${id}@example.com`,
  id,
  name: id,
  pronouns: 'they/them',
  reportCount: 0,
  reports: [],
  team,
  title: 'Engineer',
  ...fields,
});
const people = new Map<string, Person>();
for (const entry of [
  person('p1', {
    chain: [person('p9')],
    reportCount: 2,
    reports: [person('p2'), person('p3')],
  }),
  person('p2'),
  person('p3'),
  person('p9'),
]) {
  people.set(entry.id, entry);
}
const viewer: Viewer = { __typename: 'Viewer', id: 'v1', person: people.get('p1')! };

const HomeView = view<Viewer>()({
  id: true,
  person: view<Person>()({
    email: true,
    id: true,
    name: true,
    reportCount: true,
    reports: { items: { node: { email: true, id: true, name: true, title: true } } },
    team: { id: true, name: true },
    title: true,
  }),
});
const PersonCardView = view<Person>()({
  costCenter: true,
  email: true,
  id: true,
  name: true,
  pronouns: true,
  team: { id: true, name: true },
  title: true,
});
const WarmView = view<Viewer>()({
  id: true,
  person: { chain: { items: { node: { id: true } } }, id: true },
});

const lists = new Set(['chain', 'reports']);

/** A response from the fake server: what it returns for a selection. */
type ServerResult = Readonly<{ [field: string]: unknown }>;

// Like a server, return only the selected fields.
const project = (record: ServerResult, paths: ReadonlyArray<string>): ServerResult => {
  const fields = new Map<string, Array<string>>();
  for (const path of paths) {
    const [field, ...rest] = path.split('.');
    fields.set(field, [...(fields.get(field) ?? []), ...(rest.length ? [rest.join('.')] : [])]);
  }
  return Object.fromEntries([
    ['__typename', record.__typename],
    ...[...fields].map(([field, nested]) => {
      const value = record[field];
      if (lists.has(field) && Array.isArray(value)) {
        return [
          field,
          {
            items: value.map((node: Person) => ({ cursor: node.id, node: project(node, nested) })),
            pagination: { hasNext: false, hasPrevious: false },
          },
        ];
      }
      return [field, nested.length ? project(value as ServerResult, nested) : value];
    }),
  ]);
};

const sessions: Array<PersistenceSession> = [];
afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const roots = { person: clientRoot('Person'), viewer: clientRoot('Viewer') };

const setup = (storage = memoryStorage(), offline = false, persist = true) => {
  const assertOnline = () => {
    if (offline) {
      throw new TypeError('Offline');
    }
  };
  const fetchQuery = vi.fn(async (_name: string, select: Iterable<string>) => {
    assertOnline();
    return project(viewer, [...select]);
  });
  const fetchById = vi.fn(
    async (_type: string, ids: Array<string | number>, select: Iterable<string>) => {
      assertOnline();
      return ids.map((id) => project(people.get(String(id))!, [...select]));
    },
  );
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: persist
      ? createPersistence({ key: 'person-coverage', online: () => false, storage })
      : undefined,
    roots,
    transport: { fetchById, fetchQuery } as never,
    types: [
      { fields: { person: { type: 'Person' } }, type: 'Viewer' },
      {
        fields: {
          chain: { listOf: 'Person' },
          reports: { listOf: 'Person' },
          team: { type: 'Team' },
        },
        type: 'Person',
      },
      { type: 'Team' },
    ],
  });
  if (client.persistence) {
    sessions.push(client.persistence);
  }
  return { client, fetchById, fetchQuery, session: client.persistence, storage };
};

const home = { viewer: { view: HomeView } };
const card = { person: { id: 'p1', view: PersonCardView } };
const warm = { viewer: { view: WarmView } };

const serverSnapshot = async () => {
  const server = setup(undefined, false, false);
  await server.client.request(card);
  return server.client.dehydrate();
};

const loadHomeOffline = async (storage: ReturnType<typeof memoryStorage>) => {
  const offline = setup(storage, true);
  await expect(offline.client.request(home)).resolves.toBeDefined();
  expect(offline.fetchQuery).not.toHaveBeenCalled();
  offline.session!.dispose();
};

// Load the teams page, then client-navigate home and back.
const loadTeamsAndHome = async () => {
  const first = setup();
  first.client.hydrate(await serverSnapshot());
  await first.client.request(card);
  await first.client.request(warm);
  await first.client.request(home);
  await first.client.request(card);
  await first.session!.flush();
  first.session!.dispose();
  return first.storage;
};

test('saving a network result keeps fields that server-rendered data already held', async () => {
  // The home request returns name, email and team unchanged from the server-rendered
  // page data, which was never saved.
  await loadHomeOffline(await loadTeamsAndHome());
});

test('a reload that saves narrower views of a record keeps the fields a wider saved view needs', async () => {
  const storage = await loadTeamsAndHome();

  // Reload the teams page. Its narrower views of the person must keep reportCount
  // and the reports list that the saved home request needs.
  const second = setup(storage);
  second.client.hydrate(await serverSnapshot());
  await second.client.request(card);
  await second.client.request(warm);
  await second.session!.flush();
  second.session!.dispose();

  await loadHomeOffline(storage);
});

test('a request restores both selections of a person reached through different roots', async () => {
  const first = setup();
  first.client.hydrate(await serverSnapshot());
  await first.client.request(warm);
  await first.session!.flush();

  const request = { ...card, ...home };
  await first.client.request(request, { mode: 'network-only' });
  await first.session!.flush();
  first.session!.dispose();

  const offline = setup(first.storage, true);
  await offline.client.request(request);
  expect(offline.fetchById).not.toHaveBeenCalled();
  expect(offline.fetchQuery).not.toHaveBeenCalled();
});
