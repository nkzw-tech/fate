import { expect, test } from 'vite-plus/test';
import { FateRequestError } from '../../protocol.ts';
import type { AnyRecord } from '../../types.ts';
import { dataView, list, type DataView } from '../dataView.ts';
import { createSourceRegistry, resolveSourceByIds } from '../executor.ts';
import { defineGraph } from '../graph.ts';
import { createFateServer, FateFieldError } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

const people = [
  { id: 'p1', name: 'Ada' },
  { id: 'p2', name: 'Grace' },
];

// fate reports field errors on a mutation result only if the server uses a graph.
// Nothing here reads from this one.
const officeGraph = {
  byId: ['Office' as const],
  fetch: async (): Promise<Response> => {
    throw new Error('Unexpected graph read.');
  },
  graph: defineGraph<{ Office: { __typename: 'Office'; id: string } }>('offices', 1, {
    Office: { fields: { id: true } },
  }),
};

// People load from one service. The teams each person belongs to come from
// another one, which fails with `failure`.
const setup = (failure: Error, { fieldErrors = true, withGraph = false } = {}) => {
  const teamView = dataView<{ id: string; name: string }>('Team')({ id: true, name: true });
  const personView = dataView<{ id: string; name: string }>('Person')({
    id: true,
    name: true,
    teams: list(
      { Team: teamView },
      {
        queryByOwner: async () => {
          throw failure;
        },
        typeName: 'TeamItem',
      },
    ),
  });
  const teamSource: SourceDefinition<AnyRecord> = { id: 'id', view: teamView };
  const personSource: SourceDefinition<AnyRecord> = { id: 'id', view: personView };
  const registry = createSourceRegistry([
    [
      personSource,
      {
        byIds: async ({ ids }) => people.filter(({ id }) => ids.includes(id)),
        connection: async ({ take }) => people.slice(0, take),
      },
    ],
    [teamSource, { byIds: async () => [] }],
  ]);
  const bus = createLiveEventBus();
  const server = createFateServer({
    fieldErrors,
    ...(withGraph && { graphs: [officeGraph] }),
    live: { authorize: () => true, bus },
    mutations: {
      rename: {
        resolve: async ({ ctx, selection }) => {
          const [person] = await resolveSourceByIds({
            ctx,
            ids: ['p1'],
            input: selection,
            registry,
            source: personSource,
          });
          return person;
        },
        type: 'Person',
      },
    },
    roots: { people: list(personView) },
    sources: {
      getSource: (view: DataView<AnyRecord>) =>
        view.typeName === 'Team' ? teamSource : personSource,
      registry,
    },
  });
  const send = async (operation: AnyRecord) => {
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: [{ id: '1', select: ['name', 'teams.name'], ...operation }],
          version: 4,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    return ((await response.json()) as { results: Array<unknown> }).results[0];
  };
  return { bus, send, server };
};

const unreachable = { code: 'UNREACHABLE', message: 'Teams are unavailable.' };
const createFailure = () => new FateFieldError(unreachable.code, unreachable.message);
const readPerson = { ids: ['p1'], kind: 'byId', type: 'Person' };

test('a by-ID read keeps the record when its queryByOwner list fails', async () => {
  const { send } = setup(createFailure());
  expect(await send(readPerson)).toMatchObject({
    data: [{ id: 'p1', name: 'Ada', teams: null }],
    fieldErrors: [{ ...unreachable, path: [0, 'teams'] }],
  });
});

test('a list page keeps its records and reports the failed list on each of them', async () => {
  const { send } = setup(createFailure());
  expect(await send({ args: { first: 2 }, kind: 'list', name: 'people' })).toMatchObject({
    data: {
      items: [
        { node: { id: 'p1', name: 'Ada', teams: null } },
        { node: { id: 'p2', name: 'Grace', teams: null } },
      ],
    },
    fieldErrors: [0, 1].map((index) => ({
      ...unreachable,
      path: ['items', index, 'node', 'teams'],
    })),
  });
});

test('a live update still delivers the record when its queryByOwner list fails', async () => {
  const { bus, server } = setup(createFailure());
  const { control, reader } = await openLiveStream(server);
  try {
    await control([
      {
        entityId: 'p1',
        fieldErrors: true,
        id: 'person',
        kind: 'subscribe',
        select: ['name', 'teams.name'],
        type: 'Person',
      },
    ]);
    bus.update('Person', 'p1');
    const message = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(/^data: (.+)$/m.exec(message)![1])).toMatchObject({
      event: {
        data: { id: 'p1', name: 'Ada', teams: null },
        fieldErrors: [{ ...unreachable, path: ['teams'] }],
      },
      id: 'person',
      kind: 'next',
    });
  } finally {
    await reader.cancel();
  }
});

// These pass today. The first shows the same failure handled per field, the
// second shows what has to stay fatal.
test('a mutation result keeps the record when its queryByOwner list fails', async () => {
  const { send } = setup(createFailure(), { withGraph: true });
  expect(await send({ input: {}, kind: 'mutation', name: 'rename' })).toMatchObject({
    committed: true,
    data: { id: 'p1', name: 'Ada', teams: null },
    fieldErrors: [{ ...unreachable, path: ['teams'] }],
  });
});

test('a FateRequestError from queryByOwner fails the whole read', async () => {
  const { send } = setup(new FateRequestError('FORBIDDEN', 'Denied'));
  const result = await send(readPerson);
  expect(result).toMatchObject({ error: { code: 'FORBIDDEN', message: 'Denied' }, ok: false });
  expect(result).not.toHaveProperty('data');
});

test('a private owner query error is reported without exposing its message', async () => {
  const { send } = setup(new Error('Private details'));
  expect(await send(readPerson)).toMatchObject({
    data: [{ id: 'p1', name: 'Ada', teams: null }],
    fieldErrors: [
      { code: 'INTERNAL_ERROR', message: 'Internal server error.', path: [0, 'teams'] },
    ],
  });
});

test('a failed owner query still aborts reads without field errors', async () => {
  const { send } = setup(createFailure(), { fieldErrors: false });
  expect(await send(readPerson)).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, ok: false });
});
