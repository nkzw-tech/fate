import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { dataView, list, type DataView } from '../data-view.ts';
import { createMutationIdempotency, type MutationReceipt } from '../idempotency.ts';
import { clientRoot, createClient, createHTTPTransport, mutation, view } from '../index.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { createFateServer } from '../server.ts';
import { createSourceRegistry } from '../server/executor.ts';
import type { SourceDefinition } from '../server/source.ts';
import type { AnyRecord } from '../types.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Team = { __typename: 'Team'; id: string; name: string };
type Person = { __typename: 'Person'; id: string; teams: Array<Team> };

const account = 'account:1';
const TeamView = view<Team>()({ id: true, name: true });
const PersonView = view<Person>()({ id: true, teams: { items: { node: TeamView } } });
const personRequest = { person: { id: 'p1', view: PersonView } };
const teamsRequest = { teams: { list: TeamView } };

/** An outside service that lists the first team twice. */
const listTeams = () => ['t1', 't2', 't1'].map((id) => ({ id, name: `Team ${id}` }));

const createServer = () => {
  const team = dataView<{ id: string; name: string }>('Team')({ id: true, name: true });
  const person = dataView<{ id: string; teams: Array<{ id: string; name: string }> }>('Person')({
    id: true,
    teams: list(team),
  });
  const teamSource: SourceDefinition<AnyRecord> = { id: 'id', view: team };
  const personSource: SourceDefinition<AnyRecord> = { id: 'id', view: person };
  const receipts = new Map<string, MutationReceipt>();
  const removeTeam = vi.fn(({ input }: { input: { id: string } }) => ({ id: input.id }));
  const server = createFateServer({
    idempotency: createMutationIdempotency({
      scope: () => account,
      store: {
        transaction: (context, scope, id, run) =>
          run({
            context,
            read: async () => receipts.get(`${scope}:${id}`),
            write: async (receipt) => {
              receipts.set(`${scope}:${id}`, receipt);
            },
          }),
      },
    }),
    mutations: { removeTeam: { resolve: removeTeam, type: 'Team' } },
    roots: { people: list(person), teams: list(team) },
    sources: {
      getSource: (target: DataView<AnyRecord>) =>
        target.typeName === 'Team' ? teamSource : personSource,
      registry: createSourceRegistry([
        [personSource, { byIds: async ({ ids }) => ids.map((id) => ({ id, teams: listTeams() })) }],
        [teamSource, { connection: async () => listTeams() }],
      ]),
    },
  });
  return { removeTeam, server };
};

const setup = ({
  server = createServer().server,
  storage,
}: {
  server?: ReturnType<typeof createServer>['server'];
  storage?: PersistenceStorage;
} = {}) => {
  const roots = {
    person: clientRoot<Person, 'Person'>('Person'),
    teams: clientRoot<Team, 'Team'>('Team'),
  };
  const mutations = { removeTeam: mutation<Team, { id: string }, { id: string }>('Team') };
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) =>
    server.handleRequest(new Request('http://localhost/fate', init)),
  );
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence:
      storage && createPersistence({ key: account, online: () => true, retryDelay: 5, storage }),
    roots,
    transport: createHTTPTransport<{
      mutations: { removeTeam: { input: { id: string }; output: { id: string } } };
    }>({ fetch, live: false, url: '/fate' }),
    types: [
      { fields: { teams: { listOf: 'Team' } }, type: 'Person' },
      { fields: { name: 'scalar' }, type: 'Team' },
    ],
  });
  onTestFinished(() => client.persistence?.dispose());

  const readTeams = {
    embedded: async () => {
      const { person } = await client.request(personRequest);
      const { data } = await client.readView(PersonView, person);
      return data.teams.items.map(({ node }) => node.id);
    },
    root: async () => {
      const { teams } = await client.request(teamsRequest);
      return teams.map(({ id }) => id);
    },
  };
  return { client, fetch, readTeams };
};

const setupSavedTeams = async () => {
  const storage = memoryStorage();
  const { removeTeam, server } = createServer();
  const { client, readTeams } = setup({ server, storage });
  onTestFinished(client.retain(personRequest).dispose);
  await readTeams.embedded();
  await client.persistence!.flush();
  return {
    remove: () => client.mutations.removeTeam({ delete: true, input: { id: 't2' } }),
    removeTeam,
    reopen: () => {
      client.persistence!.dispose();
      return setup({ server, storage });
    },
  };
};

test.fails.each(['embedded', 'root'] as const)(
  'a page hydrates when its %s list has a repeated ID',
  async (kind) => {
    const page = setup();
    const rendered = await page.readTeams[kind]();

    const browser = setup();
    browser.client.hydrate(page.client.dehydrate());
    expect(await browser.readTeams[kind]()).toEqual(rendered);
    expect(browser.fetch).not.toHaveBeenCalled();
  },
);

test.fails('removing an item from a list with a repeated ID reaches the server', async () => {
  const { remove, removeTeam } = await setupSavedTeams();
  await remove();
  expect(removeTeam).toHaveBeenCalledOnce();
});

test.fails('persistence starts after an edit to a list with a repeated ID', async () => {
  const { remove, reopen } = await setupSavedTeams();
  await remove().catch(() => {});
  await expect(reopen().client.persistence!.ready).resolves.toBeUndefined();
});

test('a saved list with a repeated ID is restored without an edit', async () => {
  const { reopen } = await setupSavedTeams();
  const { client, fetch, readTeams } = reopen();
  await client.persistence!.ready;
  expect(new Set(await readTeams.embedded())).toEqual(new Set(['t1', 't2']));
  expect(fetch).not.toHaveBeenCalled();
});
