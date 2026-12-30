import { expect, test, vi } from 'vite-plus/test';
import type { AnyRecord } from '../../types.ts';
import { dataView, list, memo, reference, resolver, type DataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer, FateFieldError } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { partialRow } from '../partial-row.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

const unavailable = { code: 'UNREACHABLE', message: 'Could not load this.' };
const failure = () => new FateFieldError(unavailable.code, unavailable.message);
const team = { id: 't1', name: 'Core' };
const person = { id: 'p1', name: 'Ada', primaryTeam: team, recentTeams: [team], status: 'online' };

const ada = { id: 'p1', name: 'Ada' };
const missingStatus = partialRow(ada, { status: failure() });
const missingName = { ...person, recentTeams: [partialRow({ id: team.id }, { name: failure() })] };

const setup = (row: AnyRecord, fieldErrors = true) => {
  const check = vi.fn(() => true);
  const loadTeams = vi.fn(async () => []);
  const summarize = vi.fn(() => 'online');
  const teamView = dataView<typeof team>('Team')({
    id: true,
    items: true,
    name: true,
    size: resolver({ resolve: () => 5 }),
  });
  const personView = dataView<typeof person & { teamId?: string }>('Person')({
    allowed: resolver({ authorize: { check, select: { status: true } }, resolve: summarize }),
    badge: resolver({ resolve: (row: typeof person) => row.name.toUpperCase() }),
    complete: resolver({ resolve: summarize, select: { primaryTeam: true, status: true } }),
    declared: resolver({ resolve: summarize, select: { status: true } }),
    id: true,
    label: resolver({ resolve: (row: typeof person) => (row.status === 'online' ? 'On' : 'Off') }),
    legacy: resolver({ authorize: check, resolve: summarize }),
    name: true,
    nested: resolver({ resolve: (row: typeof person) => row.recentTeams[0].name }),
    original: resolver({ resolve: (input: typeof person) => input === row }),
    primaryTeam: teamView,
    recentTeams: list(teamView),
    remote: reference(teamView, { from: 'teamId' }),
    status: true,
    summary: memo({ resolve: summarize, select: { status: true } }),
    teamSummary: memo({ resolve: summarize, select: { recentTeams: { name: true } } }),
  });
  const teamSource: SourceDefinition<AnyRecord> = { id: 'id', view: teamView };
  const personSource: SourceDefinition<AnyRecord> = { id: 'id', view: personView };
  let recovered = false;
  const registry = createSourceRegistry([
    [
      personSource,
      {
        batchByIds: true,
        byIds: async ({ ids }) =>
          ids.map((id) =>
            id === 'p1' ? (recovered ? person : row) : { ...person, id, name: 'Grace' },
          ),
      },
    ],
    [teamSource, { byIds: loadTeams }],
  ]);
  const bus = createLiveEventBus();
  const server = createFateServer({
    fieldErrors,
    live: { authorize: () => true, bus },
    roots: { people: list(personView) },
    sources: {
      getSource: (view: DataView<AnyRecord>) =>
        view.typeName === 'Team' ? teamSource : personSource,
      registry,
    },
  });
  const read = async (field: string, ids = ['p1']) => {
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: [{ id: '1', ids, kind: 'byId', select: ['name', field], type: 'Person' }],
          version: 4,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    return ((await response.json()) as { results: Array<unknown> }).results[0];
  };
  return {
    bus,
    check,
    loadTeams,
    read,
    recover: () => {
      recovered = true;
    },
    server,
    summarize,
  };
};

test('a successful loader keeps selected columns and skips unselected failures', async () => {
  expect(
    await setup(partialRow({ ...ada, status: 'online' }, { primaryTeam: failure() })).read(
      'status',
    ),
  ).toEqual({
    data: [{ id: 'p1', name: 'Ada', status: 'online' }],
    id: '1',
    ok: true,
    readAt: expect.any(Number),
  });
});

test.each(['status', 'primaryTeam.name', 'recentTeams.name', 'recentTeams.size'])(
  'a failed loader field retains its siblings for %s',
  async (path) => {
    const field = path.split('.')[0];
    expect(await setup(partialRow(ada, { [field]: failure() })).read(path)).toMatchObject({
      data: [{ [field]: null, id: 'p1', name: 'Ada' }],
      fieldErrors: [{ ...unavailable, path: [0, field] }],
      ok: false,
    });
  },
);

test('a failure within an embedded list points to its node', async () => {
  const { read } = setup(missingName);
  expect(await read('recentTeams.name')).toMatchObject({
    data: [{ recentTeams: { items: [{ node: { id: 't1', name: null } }] } }],
    fieldErrors: [{ ...unavailable, path: [0, 'recentTeams', 'items', 0, 'node', 'name'] }],
    ok: false,
  });
});

test('adding a second failure preserves the original row and leaves unrelated getters lazy', async () => {
  const readExtra = vi.fn(() => 1);
  const row = Object.freeze(
    partialRow(
      {
        ...ada,
        get extra() {
          return readExtra();
        },
      },
      { status: failure() },
    ),
  );
  const { read } = setup(partialRow(row, { recentTeams: failure() }));
  expect(await read('status')).toMatchObject({
    fieldErrors: [{ ...unavailable, path: [0, 'status'] }],
  });
  expect(await read('recentTeams.name')).toMatchObject({
    fieldErrors: [{ ...unavailable, path: [0, 'recentTeams'] }],
  });
  expect(row).not.toHaveProperty('recentTeams');
  expect(readExtra).not.toHaveBeenCalled();
});

test('a failed list leaves a second owner intact', async () => {
  const { read } = setup(partialRow(ada, { recentTeams: failure() }));
  expect(await read('recentTeams.name', ['p1', 'p2'])).toMatchObject({
    data: [
      { id: 'p1', name: 'Ada', recentTeams: null },
      { id: 'p2', name: 'Grace', recentTeams: { items: [{ node: team }] } },
    ],
    fieldErrors: [{ ...unavailable, path: [0, 'recentTeams'] }],
    ok: false,
  });
});

test.each([
  ['summary', missingStatus],
  ['declared', missingStatus],
  ['label', missingStatus],
  ['nested', missingName],
  ['teamSummary', missingName],
] as const)(
  'a hidden failed dependency reports only the output path for %s',
  async (key, override) => {
    const { read, summarize } = setup(override);
    expect(await read(key)).toMatchObject({
      data: [{ id: 'p1', [key]: null, name: 'Ada' }],
      fieldErrors: [{ code: 'INTERNAL_ERROR', path: [0, key] }],
      ok: false,
    });
    expect(summarize).not.toHaveBeenCalled();
  },
);

test('missing required inputs still abort when another input failed', async () => {
  const { read } = setup(missingStatus);
  expect(await read('complete')).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, ok: false });
});

test('embedded rows with a failed items column remain regular records', async () => {
  const { read } = setup({ ...ada, primaryTeam: partialRow(team, { items: failure() }) });
  expect(await read('primaryTeam.name')).toMatchObject({ data: [{ primaryTeam: team }], ok: true });
  expect(await read('primaryTeam.items')).toMatchObject({
    data: [{ primaryTeam: { id: team.id, items: null } }],
    fieldErrors: [{ ...unavailable, path: [0, 'primaryTeam', 'items'] }],
  });
});

test('without field errors a failed column aborts the read', async () => {
  const result = await setup(missingStatus, false).read('status');
  expect(result).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, ok: false });
  expect(result).not.toHaveProperty('data');
});

test('a failed id aborts the read', async () => {
  const result = await setup({ ...person, id: failure() }).read('status');
  expect(result).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, ok: false });
  expect(result).not.toHaveProperty('data');
});

test('only direct field failures are public and healthy callbacks keep row identity', async () => {
  expect(await setup(person).read('original')).toMatchObject({ data: [{ original: true }] });
  expect(await setup(missingStatus).read('badge')).toMatchObject({ data: [{ badge: 'ADA' }] });
  expect(await setup({ ...person, status: new Error('secret') }).read('status')).toMatchObject({
    fieldErrors: [{ code: 'INTERNAL_ERROR', message: 'Internal server error.' }],
  });
  expect(await setup({ ...person, recentTeams: failure() }).read('recentTeams.name')).toMatchObject(
    {
      fieldErrors: [{ ...unavailable, path: [0, 'recentTeams'] }],
    },
  );
});

test.each(['allowed', 'legacy'])('failed authorization inputs abort %s', async (field) => {
  const { check, read, summarize } = setup(missingStatus);
  expect(await read(field)).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, ok: false });
  expect(check).not.toHaveBeenCalled();
  expect(summarize).not.toHaveBeenCalled();
});

test('legacy authorization requires complete children, declared policies use only their inputs', async () => {
  const { check, read } = setup(missingName);
  expect(await read('legacy')).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
  expect(check).not.toHaveBeenCalled();
  const frozen = Object.freeze(
    partialRow({ ...ada, status: 'online' }, { recentTeams: failure() }),
  );
  expect(await setup(frozen).read('allowed')).toMatchObject({ data: [{ allowed: 'online' }] });
  expect(await setup(partialRow(person, {})).read('legacy')).toMatchObject({ ok: true });
});

test('a failed foreign key skips the target lookup and reports the reference path', async () => {
  const { loadTeams, read } = setup(partialRow(ada, { teamId: failure() }));
  expect(await read('remote.name')).toMatchObject({
    data: [{ ...ada, remote: null }],
    fieldErrors: [{ ...unavailable, path: [0, 'remote'] }],
  });
  expect(loadTeams).not.toHaveBeenCalled();
});

test('partial rows keep the successful fields and reject conflicting keys', () => {
  const row: typeof person = partialRow(
    { ...ada, status: 'online' },
    {
      primaryTeam: failure(),
      recentTeams: failure(),
    },
  );
  expect(row.status).toBe('online');
  expect(() => row.recentTeams).toThrow('dependency failed');
  expect(partialRow({ id: 0 }, { status: failure() }).id).toBe(0);
  // @ts-expect-error Identity is required.
  expect(() => partialRow({ name: 'Ada' }, { status: failure() })).toThrow('requires an ID');
  // @ts-expect-error Identity cannot fail.
  expect(() => partialRow(ada, { id: failure() })).toThrow('Invalid partial row');
  // @ts-expect-error Duplicate field.
  expect(() => partialRow(ada, { name: failure() })).toThrow('Invalid partial row');
  // @ts-expect-error Only explicit public errors can be supplied.
  expect(() => partialRow(ada, { status: new Error('secret') })).toThrow('Invalid partial row');
  // @ts-expect-error Unknown field.
  const typo: typeof person = partialRow(person, { statuz: failure() });
  // @ts-expect-error Missing required successful fields.
  const incomplete: typeof person = partialRow(ada, { status: failure() });
  // @ts-expect-error An empty error map still requires all fields.
  const empty: typeof person = partialRow(ada, {});
  void empty;
  void typo;
  void incomplete;
});

test('a live update retains the owner with a failed list', async () => {
  const { bus, recover, server } = setup(partialRow(ada, { recentTeams: failure() }));
  const { control, reader } = await openLiveStream(server);
  try {
    await control([
      {
        entityId: 'p1',
        fieldErrors: true,
        id: 'person',
        kind: 'subscribe',
        select: ['name', 'recentTeams.name'],
        type: 'Person',
      },
    ]);
    bus.update('Person', 'p1');
    const message = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(/^data: (.+)$/m.exec(message)![1])).toMatchObject({
      event: {
        data: { id: 'p1', name: 'Ada', recentTeams: null },
        fieldErrors: [{ ...unavailable, path: ['recentTeams'] }],
      },
      id: 'person',
      kind: 'next',
    });
    recover();
    bus.update('Person', 'p1');
    const next = new TextDecoder().decode((await reader.read()).value);
    const { event } = JSON.parse(/^data: (.+)$/m.exec(next)![1]);
    expect(event.data.recentTeams.items).toMatchObject([{ node: team }]);
    expect(event).not.toHaveProperty('fieldErrors');
  } finally {
    await reader.cancel();
  }
});
