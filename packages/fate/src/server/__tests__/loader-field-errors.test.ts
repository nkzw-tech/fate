import { expect, test, vi } from 'vite-plus/test';
import type { AnyRecord } from '../../types.ts';
import { dataView, list, resolver, type DataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer, FateFieldError } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

type Team = { id: string; name: string };
type Person = {
  id: string;
  name: string;
  primaryTeam: Team;
  recentTeams: Array<Team>;
  role: string;
  status: string;
};

const core = { id: 't1', name: 'Core' };
const ada = {
  id: 'p1',
  name: 'Ada',
  primaryTeam: core,
  recentTeams: [core],
  role: 'admin',
  status: 'Away',
};
const grace = { ...ada, id: 'p2', name: 'Grace' };

const unreachable = { code: 'UNREACHABLE', message: 'Could not reach the service.' };
const unreachableError = () => new FateFieldError(unreachable.code, unreachable.message);
const failedRead = {
  error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' },
  id: 'read',
  ok: false,
};

const teamView = dataView<Team>('Team')({ id: true, name: true });
const teamSource: SourceDefinition<Team> = { id: 'id', view: teamView };

const reveal = vi.fn(() => 'private');
const isStaff = ({ role }: { role: string }) => role !== 'guest';

const personView = dataView<Person>('Person')({
  id: true,
  name: true,
  primaryTeam: teamView,
  recentTeams: list(teamView),
  role: true,
  salary: resolver({
    authorize: { check: isStaff, select: { role: true } },
    resolve: reveal,
  }),
  salaryByRecord: resolver({ authorize: isStaff, resolve: reveal }),
  status: true,
  weather: resolver({
    resolve: () => {
      throw unreachableError();
    },
  }),
});
const personSource: SourceDefinition<Person> = { id: 'id', view: personView };

// The loader builds the whole record, including parts it got from other services.
const createServer = (rows: Array<AnyRecord>, fieldErrors = true) => {
  const bus = createLiveEventBus();
  const sources = [personSource, teamSource] as Array<SourceDefinition<AnyRecord>>;
  const server = createFateServer({
    fieldErrors,
    live: { authorize: () => true, bus },
    roots: { people: list(personView) },
    sources: {
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) =>
        ('view' in target
          ? target
          : sources.find(
              ({ view }) => view.typeName === target.typeName,
            )!) as SourceDefinition<Item>,
      registry: createSourceRegistry([
        [
          personSource as SourceDefinition<AnyRecord>,
          { byIds: async ({ ids }) => rows.filter(({ id }) => ids.includes(id as string)) },
        ],
      ]),
    },
  });
  return { bus, server };
};

const read = async (
  { server }: ReturnType<typeof createServer>,
  select: Array<string>,
  ids = ['p1'],
) => {
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: [{ id: 'read', ids, kind: 'byId', select, type: 'Person' }],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const { results } = (await response.json()) as { results: Array<unknown> };
  return results[0];
};

const readLiveUpdate = async (
  { bus, server }: ReturnType<typeof createServer>,
  select: Array<string>,
) => {
  const { control, reader } = await openLiveStream(server);
  try {
    await control([
      { entityId: 'p1', fieldErrors: true, id: 'live', kind: 'subscribe', select, type: 'Person' },
    ]);
    bus.update('Person', 'p1');
    const message = new TextDecoder().decode((await reader.read()).value);
    return JSON.parse(/^data: (.+)$/m.exec(message)![1]);
  } finally {
    await reader.cancel();
  }
};

test('a resolver can already report one failed field, in reads and live updates', async () => {
  const server = createServer([ada, grace]);

  expect(await read(server, ['name', 'recentTeams.name', 'weather'], ['p1', 'p2'])).toMatchObject({
    data: [
      { name: 'Ada', recentTeams: { items: [{ node: core }] }, weather: null },
      { name: 'Grace', recentTeams: { items: [{ node: core }] }, weather: null },
    ],
    fieldErrors: [
      { ...unreachable, path: [0, 'weather'] },
      { ...unreachable, path: [1, 'weather'] },
    ],
  });
  expect(await readLiveUpdate(server, ['name', 'weather'])).toMatchObject({
    event: {
      data: { name: 'Ada', weather: null },
      fieldErrors: [{ ...unreachable, path: ['weather'] }],
    },
  });
});

test.fails.each([
  ['an embedded list', 'recentTeams', 'recentTeams.name'],
  ['an embedded record', 'primaryTeam', 'primaryTeam.name'],
  ['a column', 'status', 'status'],
])('a loader reports %s as failed for one record only', async (_, field, path) => {
  const server = createServer([ada, { ...grace, [field]: unreachableError() }]);

  const { data: healthy } = (await read(server, ['name', path])) as { data: Array<AnyRecord> };
  expect(await read(server, ['name', path], ['p1', 'p2'])).toMatchObject({
    data: [healthy[0], { [field]: null, id: 'p2', name: 'Grace' }],
    fieldErrors: [{ ...unreachable, path: [1, field] }],
  });
});

test.fails('a failed field inside an embedded list keeps its full path', async () => {
  const server = createServer([
    { ...ada, recentTeams: [core, { id: 't2', name: unreachableError() }] },
  ]);

  expect(await read(server, ['recentTeams.name'])).toMatchObject({
    data: [{ recentTeams: { items: [{ node: core }, { node: { id: 't2', name: null } }] } }],
    fieldErrors: [{ ...unreachable, path: [0, 'recentTeams', 'items', 1, 'node', 'name'] }],
  });
});

test.fails('a live update reports the field its loader could not fill', async () => {
  const server = createServer([{ ...ada, recentTeams: unreachableError() }]);

  expect(await readLiveUpdate(server, ['name', 'recentTeams.name'])).toMatchObject({
    event: {
      data: { name: 'Ada', recentTeams: null },
      fieldErrors: [{ ...unreachable, path: ['recentTeams'] }],
    },
  });
});

test.fails('the read fails when the server does not enable field errors', async () => {
  const server = createServer([{ ...ada, recentTeams: unreachableError() }], false);

  expect(await read(server, ['weather'])).toEqual(failedRead);
  expect(await read(server, ['name', 'recentTeams.name'])).toEqual(failedRead);
});

test('any other error in a row is not reported as a field error', async () => {
  const server = createServer([{ ...ada, status: new Error('Refused by db.internal.') }]);

  const result = await read(server, ['name', 'status']);
  expect(result).not.toHaveProperty('fieldErrors');
  expect(JSON.stringify(result)).not.toContain('db.internal');
});

// Both checks accept `null` too, so replacing the error before they run would grant access.
test('a failed column fails the read when a declared access check needs it', async () => {
  const server = createServer([{ ...ada, role: unreachableError() }]);

  expect(await read(server, ['role', 'salary'])).toEqual(failedRead);
  expect(reveal).not.toHaveBeenCalled();
});

test.fails('a failed column fails the read when an access check gets the whole record', async () => {
  const server = createServer([{ ...ada, role: unreachableError() }]);

  expect(await read(server, ['role', 'salaryByRecord'])).toEqual(failedRead);
  expect(reveal).not.toHaveBeenCalled();
});
